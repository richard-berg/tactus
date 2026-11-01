import { EVENT_SOURCES } from '@tactus/domain';
import type { ClientBase } from 'pg';
import { ROLES } from './roles.ts';
import { ACTOR_KINDS } from './session.ts';

const EVENT_TABLE = 'domain_event';
const NOW_FUNCTION = 'public.tactus_now()';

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
  const expected: Record<string, readonly string[]> = {
    domain_event_source_check: EVENT_SOURCES,
    domain_event_actor_kind_check: ACTOR_KINDS,
  };
  const { rows } = await client.query<{ name: string; definition: string }>(
    `select conname as name, pg_get_constraintdef(oid) as definition
     from pg_constraint
     where conrelid = to_regclass($1) and contype = 'c' and conname = any($2::text[])`,
    [`public.${EVENT_TABLE}`, Object.keys(expected)],
  );
  const problems: string[] = [];
  for (const [name, list] of Object.entries(expected)) {
    const found = rows.find((row) => row.name === name);
    const allowed = found ? allowedValues(found.definition) : undefined;
    if (!allowed) {
      problems.push(`${EVENT_TABLE}: constraint ${name} is missing`);
    } else if (
      allowed.length !== list.length ||
      !list.every((value) => allowed.includes(value))
    ) {
      problems.push(
        `${EVENT_TABLE}: constraint ${name} must allow exactly ${list.join(', ')}`,
      );
    }
  }
  return problems;
}

/** The command layer's catalog checks. #114 and #156 append theirs. */
export const COMMAND_LAYER_CHECKS: readonly CommandLayerCheck[] = [
  { name: 'domain_event privileges', run: appPrivileges },
  { name: 'tactus_now()', run: nowFunction },
  { name: 'domain_event value lists', run: valueLists },
];

/**
 * Checks the connected database's command layer (#28), as either role: `tactus_app` may only
 * `SELECT` and `INSERT` `domain_event`; `tactus_now()` must be `STABLE`, pin `search_path`, and not
 * be executable by `PUBLIC`; and `domain_event`'s `source` and `actor_kind` checks must allow
 * exactly `EVENT_SOURCES` and `ACTOR_KINDS`. Returns one message per problem; an empty array means
 * the database conforms.
 */
export async function checkCommandLayer(client: ClientBase): Promise<string[]> {
  const problems: string[] = [];
  for (const check of COMMAND_LAYER_CHECKS) {
    problems.push(...(await check.run(client)));
  }
  return problems;
}
