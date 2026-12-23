import { EVENT_SOURCES } from '@tactus/domain';
import type { ClientBase } from 'pg';
import { WORKER_SCHEMA } from './migrate.ts';
import { ROLES } from './roles.ts';
import { ACTOR_KINDS } from './session.ts';

const EVENT_TABLE = 'domain_event';
const NOW_FUNCTION = 'public.tactus_now()';
const ENQUEUE_FUNCTION =
  'public.tactus_enqueue_job(text, jsonb, timestamptz, text, text, text, int2, int2)';
/** Tables whose `actor_kind` must agree with `actor_purpose` (#114). */
const ACTOR_TABLES = ['audit_log', 'global_audit_log', EVENT_TABLE] as const;

/** What the app may do to `domain_event`: append and read, nothing else. */
const APP_FORBIDDEN = [
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
] as const;

export interface CommandLayerCheck {
  readonly name: string;
  run(client: ClientBase): Promise<string[]>;
}

async function appPrivileges(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ privilege: string }>(
    `select p.privilege from unnest($3::text[]) as p(privilege)
     where to_regclass($2) is not null
       and case when p.privilege in ('UPDATE', 'REFERENCES')
             then has_any_column_privilege($1, $2::regclass, p.privilege)
             else has_table_privilege($1, $2::regclass, p.privilege)
           end
     order by 1`,
    [ROLES.app, `public.${EVENT_TABLE}`, APP_FORBIDDEN],
  );
  return rows.map(
    ({ privilege }) => `${EVENT_TABLE}: ${ROLES.app} has ${privilege}`,
  );
}

async function nowFunction(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<{
    volatility: string;
    config: string[] | null;
    public_execute: boolean;
  }>(
    `select p.provolatile::text as volatility, p.proconfig as config,
       exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute
     from pg_proc p where p.oid = to_regprocedure($1)`,
    [NOW_FUNCTION],
  );
  const fn = rows[0];
  if (!fn) return [`${NOW_FUNCTION} is missing; run the migrations`];
  const problems: string[] = [];
  if (fn.volatility !== 's') problems.push(`${NOW_FUNCTION} must be STABLE`);
  if (!(fn.config ?? []).includes('search_path=""')) {
    problems.push(`${NOW_FUNCTION} must pin search_path = ''`);
  }
  if (fn.public_execute) problems.push(`${NOW_FUNCTION}: PUBLIC has EXECUTE`);
  return problems;
}

/** The quoted values a `CHECK (col = ANY (ARRAY['a'::text, …]))` allows. */
function allowedValues(definition: string): string[] {
  return [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );
}

async function valueLists(client: ClientBase): Promise<string[]> {
  const expected: (readonly [
    table: string,
    name: string,
    list: readonly string[],
  ])[] = [
    [EVENT_TABLE, 'domain_event_source_check', EVENT_SOURCES],
    ...ACTOR_TABLES.map(
      (table) => [table, `${table}_actor_kind_check`, ACTOR_KINDS] as const,
    ),
  ];
  const { rows } = await client.query<{
    table: string;
    name: string;
    definition: string;
  }>(
    `select c.relname as table, k.conname as name, pg_get_constraintdef(k.oid) as definition
     from pg_constraint k join pg_class c on c.oid = k.conrelid
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = any($1::text[]) and k.contype = 'c'
       and k.conname = any($2::text[])`,
    [[...ACTOR_TABLES], expected.map(([, name]) => name)],
  );
  const problems: string[] = [];
  for (const [table, name, list] of expected) {
    const found = rows.find((row) => row.table === table && row.name === name);
    const allowed = found ? allowedValues(found.definition) : undefined;
    if (!allowed) {
      problems.push(`${table}: constraint ${name} is missing`);
    } else if (
      allowed.length !== list.length ||
      !list.every((value) => allowed.includes(value))
    ) {
      problems.push(
        `${table}: constraint ${name} must allow exactly ${list.join(', ')}`,
      );
    }
  }
  return problems;
}

/** Each actor table's `<table>_actor_purpose_check` (#114): a purpose exactly for `system`. */
async function actorPurposeChecks(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ table: string }>(
    `select t.table from unnest($1::text[]) as t("table")
     where not exists (
       select from pg_constraint k
       where k.conrelid = to_regclass('public.' || quote_ident(t.table))
         and k.contype = 'c' and k.conname = t.table || '_actor_purpose_check'
         and pg_get_constraintdef(k.oid) like '%actor_purpose IS NOT NULL%')
     order by 1`,
    [[...ACTOR_TABLES]],
  );
  return rows.map(
    ({ table }) =>
      `${table}: constraint ${table}_actor_purpose_check is missing`,
  );
}

/** `tactus_enqueue_job()` (#114): the app's only door into the job queue. */
async function enqueueFunction(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<{
    security_definer: boolean;
    owner: string;
    config: string[] | null;
    executors: string[];
  }>(
    `select p.prosecdef as security_definer, p.proowner::regrole::text as owner,
       p.proconfig as config,
       array(select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
             from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
             order by 1) as executors
     from pg_proc p where p.oid = to_regprocedure($1)`,
    [ENQUEUE_FUNCTION],
  );
  const fn = rows[0];
  const name = 'public.tactus_enqueue_job()';
  if (!fn) return [`${name} is missing; run the migrations`];
  const problems: string[] = [];
  if (!fn.security_definer) problems.push(`${name} must be SECURITY DEFINER`);
  if (fn.owner !== ROLES.migrator) {
    problems.push(`${name} must be owned by ${ROLES.migrator}`);
  }
  if (!(fn.config ?? []).includes('search_path=""')) {
    problems.push(`${name} must pin search_path = ''`);
  }
  for (const executor of fn.executors) {
    if (executor !== ROLES.app)
      problems.push(`${name}: ${executor} has EXECUTE`);
  }
  return problems;
}

const TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
] as const;
const SEQUENCE_PRIVILEGES = ['USAGE', 'SELECT', 'UPDATE'] as const;

/**
 * graphile-worker's schema (#114): owned by the migrator, and `tactus_app` holds nothing in it,
 * directly or through `PUBLIC`.
 */
async function workerSchema(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<{ owner: string }>(
    `select nspowner::regrole::text as owner from pg_namespace where nspname = $1`,
    [WORKER_SCHEMA],
  );
  const schema = rows[0];
  if (!schema)
    return [`schema ${WORKER_SCHEMA} is missing; run the migrations`];
  const problems: string[] = [];
  if (schema.owner !== ROLES.migrator) {
    problems.push(`schema ${WORKER_SCHEMA} must be owned by ${ROLES.migrator}`);
  }
  const held = await client.query<{ target: string; privilege: string }>(
    `select 'schema ' || n.nspname as target, p.privilege
     from pg_namespace n cross join unnest(array['USAGE', 'CREATE']) as p(privilege)
     where n.nspname = $2 and has_schema_privilege($1, n.oid, p.privilege)
     union all
     select c.oid::regclass::text, p.privilege
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join unnest($3::text[]) as p(privilege)
     where n.nspname = $2 and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and case when p.privilege in ('UPDATE', 'REFERENCES', 'SELECT', 'INSERT')
             then has_any_column_privilege($1, c.oid, p.privilege)
             else has_table_privilege($1, c.oid, p.privilege)
           end
     union all
     select c.oid::regclass::text, p.privilege
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join unnest($4::text[]) as p(privilege)
     where n.nspname = $2 and c.relkind = 'S' and has_sequence_privilege($1, c.oid, p.privilege)
     union all
     select f.oid::regprocedure::text, 'EXECUTE'
     from pg_proc f join pg_namespace n on n.oid = f.pronamespace
     where n.nspname = $2 and has_function_privilege($1, f.oid, 'EXECUTE')
     order by 1, 2`,
    [ROLES.app, WORKER_SCHEMA, TABLE_PRIVILEGES, SEQUENCE_PRIVILEGES],
  );
  for (const { target, privilege } of held.rows) {
    problems.push(`${target}: ${ROLES.app} has ${privilege}`);
  }
  return problems;
}

/**
 * `tactus_worker` (#156) works graphile-worker's queue and nothing else: no privilege in `public`
 * (its own grants; what `PUBLIC` has counts only for data and `SECURITY DEFINER` functions),
 * no `CREATE` on the database or any schema, and `USAGE` on `graphile_worker`. graphile-worker turns row level
 * security on for its tables, so each needs a policy for the role, or it sees no jobs.
 */
async function workerRole(client: ClientBase): Promise<string[]> {
  const held = await client.query<{ problem: string }>(
    `select c.oid::regclass::text || ': ' || $1 || ' has ' || p.privilege as problem
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join unnest($2::text[]) as p(privilege)
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and case when p.privilege in ('UPDATE', 'REFERENCES', 'SELECT', 'INSERT')
             then has_any_column_privilege($1, c.oid, p.privilege)
             else has_table_privilege($1, c.oid, p.privilege)
           end
     union all
     select c.oid::regclass::text || ': ' || $1 || ' has ' || p.privilege
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join unnest($3::text[]) as p(privilege)
     where n.nspname = 'public' and c.relkind = 'S' and has_sequence_privilege($1, c.oid, p.privilege)
     union all
     select f.oid::regprocedure::text || ': ' || $1 || ' has EXECUTE'
     from pg_proc f join pg_namespace n on n.oid = f.pronamespace
     where n.nspname = 'public' and has_function_privilege($1, f.oid, 'EXECUTE')
       -- enqueueFunction() reports who else may run tactus_enqueue_job(), PUBLIC included.
       and ((f.prosecdef and f.oid is distinct from to_regprocedure($5)) or exists (
         select from aclexplode(f.proacl) a
         where a.grantee = $1::regrole and a.privilege_type = 'EXECUTE'))
     union all
     select $1 || ' has ' || a.privilege_type || ' on schema public'
     from pg_namespace n cross join lateral aclexplode(n.nspacl) a
     where n.nspname = 'public' and a.grantee = $1::regrole and a.privilege_type = 'USAGE'
     union all
     select $1 || ' has CREATE on schema ' || n.nspname
     from pg_namespace n
     where n.nspname !~ '^pg_temp|^pg_toast_temp' and has_schema_privilege($1, n.oid, 'CREATE')
     union all
     select $1 || ' has CREATE on database ' || current_database()
     where has_database_privilege($1, current_database(), 'CREATE')
     union all
     select $1 || ' lacks USAGE on schema ' || n.nspname
     from pg_namespace n
     where n.nspname = $4 and not has_schema_privilege($1, n.oid, 'USAGE')
     union all
     select c.oid::regclass::text || ': row level security has no policy for ' || $1
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $4 and c.relrowsecurity
       and not exists (select from pg_policy y
                       where y.polrelid = c.oid and $1::regrole = any(y.polroles))
     order by 1`,
    [
      ROLES.worker,
      TABLE_PRIVILEGES,
      SEQUENCE_PRIVILEGES,
      WORKER_SCHEMA,
      ENQUEUE_FUNCTION,
    ],
  );
  return held.rows.map(({ problem }) => problem);
}

/** The command layer's catalog checks. */
export const COMMAND_LAYER_CHECKS: readonly CommandLayerCheck[] = [
  { name: 'domain_event privileges', run: appPrivileges },
  { name: 'tactus_now()', run: nowFunction },
  { name: 'actor and source value lists', run: valueLists },
  { name: 'actor_purpose checks', run: actorPurposeChecks },
  { name: 'tactus_enqueue_job()', run: enqueueFunction },
  { name: 'graphile_worker privileges', run: workerSchema },
  { name: 'tactus_worker privileges', run: workerRole },
];

/**
 * Checks the connected database's command layer (#28, #114), as either role:
 * - `tactus_app` may only `SELECT` and `INSERT` `domain_event`.
 * - `tactus_now()` must be `STABLE`, pin `search_path`, and not be executable by `PUBLIC`.
 * - `domain_event`'s `source` check must allow exactly `EVENT_SOURCES`, and the `actor_kind` checks
 *   on `domain_event` and both audit tables exactly `ACTOR_KINDS`; each of the three must also
 *   have its `actor_purpose` check.
 * - `tactus_enqueue_job()` must be `SECURITY DEFINER`, owned by `tactus_migrator`, pin
 *   `search_path`, and be executable only by `tactus_app` (and its owner).
 * - The `graphile_worker` schema must exist, be owned by `tactus_migrator`, and give `tactus_app`
 *   no privilege on it or anything in it.
 * - `tactus_worker` must hold nothing in `public`, `CREATE` on no schema, and `USAGE` on
 *   `graphile_worker`, with a policy on each of its row-level-secured tables (#156).
 *
 * Returns one message per problem; an empty array means the database conforms.
 */
export async function checkCommandLayer(client: ClientBase): Promise<string[]> {
  const problems: string[] = [];
  for (const check of COMMAND_LAYER_CHECKS) {
    problems.push(...(await check.run(client)));
  }
  return problems;
}
