import type { ClientBase } from 'pg';
import { ROLES } from './roles.ts';

/** The append-only audit tables (#27, ADR-022). The trigger writes tenant rows to `tenant`, others to `global`. */
export const AUDIT_TABLES = {
  tenant: 'audit_log',
  global: 'global_audit_log',
} as const;

const AUDIT_FUNCTION = 'public.tactus_audit';
const GUARD_FUNCTION = 'public.tactus_audit_immutable';

// pg_trigger.tgtype bits (src/include/catalog/pg_trigger.h).
const ROW = 1;
const BEFORE = 2;
const INSERT = 4;
const DELETE = 8;
const UPDATE = 16;
const TRUNCATE = 32;
const INSTEAD = 64;

interface TriggerShape {
  type: number;
  fn: string;
}

/** The triggers each kind of table must have, by name. */
const AUDITED: Record<string, TriggerShape> = {
  audit: { type: ROW | INSERT | UPDATE | DELETE, fn: AUDIT_FUNCTION },
  audit_no_truncate: { type: BEFORE | TRUNCATE, fn: GUARD_FUNCTION },
};
const GUARDED: Record<string, TriggerShape> = {
  audit_immutable: { type: ROW | BEFORE | UPDATE | DELETE, fn: GUARD_FUNCTION },
  audit_immutable_truncate: { type: BEFORE | TRUNCATE, fn: GUARD_FUNCTION },
};

interface TriggerRow {
  table: string;
  name: string;
  type: number;
  enabled: string;
  fn: string;
  nargs: number;
  has_when: boolean;
  update_of: string[];
}

function describe(t: TriggerShape & Partial<TriggerRow>): string {
  const timing =
    t.type & INSTEAD ? 'INSTEAD OF' : t.type & BEFORE ? 'BEFORE' : 'AFTER';
  const events = (
    [
      [INSERT, 'INSERT'],
      [
        UPDATE,
        t.update_of?.length ? `UPDATE OF ${t.update_of.join(', ')}` : 'UPDATE',
      ],
      [DELETE, 'DELETE'],
      [TRUNCATE, 'TRUNCATE'],
    ] as const
  )
    .filter(([bit]) => t.type & bit)
    .map(([, name]) => name);
  return [
    timing,
    events.join(' OR '),
    `FOR EACH ${t.type & ROW ? 'ROW' : 'STATEMENT'}`,
    ...(t.has_when ? ['WHEN (…)'] : []),
    `EXECUTE FUNCTION ${t.fn}(${t.nargs ? '…' : ''})`,
  ].join(' ');
}

const APP_FORBIDDEN = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
] as const;
const MIGRATOR_FORBIDDEN = ['UPDATE', 'DELETE', 'TRUNCATE'] as const;

/**
 * Checks the connected database's audit trail (#27, ADR-022), as either role. Every ordinary or
 * partitioned table in `public` other than the audit tables needs the enabled `audit` and
 * `audit_no_truncate` triggers; the audit tables need their enabled immutability guards;
 * `tactus_app` may only `SELECT` `audit_log`; `tactus_migrator` may only delete from the tenant audit log during purge and may not update or
 * `TRUNCATE` either audit table; and `tactus_audit()` must be a `SECURITY DEFINER` function owned
 * by `tactus_migrator` with `search_path` pinned to `''` that neither `PUBLIC` nor `tactus_app`
 * can execute. Returns one message per problem; an empty array means the database conforms.
 */
export async function checkAuditCoverage(
  client: ClientBase,
): Promise<string[]> {
  const problems: string[] = [];
  const auditTables: string[] = Object.values(AUDIT_TABLES);

  const tables = await client.query<{ table: string }>(
    `select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
  );
  const triggers = await client.query<TriggerRow>(
    `select c.relname as table, t.tgname as name, t.tgtype::int as type,
       t.tgenabled::text as enabled, p.pronamespace::regnamespace::text || '.' || p.proname as fn,
       t.tgnargs::int as nargs, t.tgqual is not null as has_when,
       array(select a.attname::text from unnest(t.tgattr::int2[]) as k(attnum)
             join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = k.attnum
             order by 1) as update_of
     from pg_trigger t
     join pg_class c on c.oid = t.tgrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_proc p on p.oid = t.tgfoid
     where n.nspname = 'public' and not t.tgisinternal`,
  );

  const checkTriggers = (
    table: string,
    expected: Record<string, TriggerShape>,
    hint: string,
  ) => {
    for (const [name, shape] of Object.entries(expected)) {
      const report = (message: string) =>
        problems.push(`${table}: trigger ${name} ${message}`);
      const found = triggers.rows.find(
        (t) => t.table === table && t.name === name,
      );
      if (!found) {
        report(`is missing; ${hint}`);
        continue;
      }
      // 'O' fires in normal sessions; 'A' always. 'D' is disabled; 'R' fires only on replicas.
      if (found.enabled !== 'O' && found.enabled !== 'A') report('is disabled');
      const wanted = describe(shape);
      const got = describe(found);
      if (got !== wanted) report(`must be ${wanted}; got ${got}`);
    }
  };

  const present = new Set(tables.rows.map((row) => row.table));
  for (const table of auditTables) {
    if (!present.has(table)) {
      problems.push(`${table} is missing; run the migrations`);
    } else {
      checkTriggers(table, GUARDED, 'migration 0003_audit_trail creates it');
      if (table === AUDIT_TABLES.global) {
        checkTriggers(
          table,
          {
            first_verification_audit: {
              type: ROW | BEFORE | INSERT,
              fn: 'public.tactus_first_verification_audit',
            },
          },
          'migration 0089_first_verification_audit creates it',
        );
      }
    }
  }
  for (const { table } of tables.rows) {
    if (auditTables.includes(table)) continue;
    checkTriggers(
      table,
      AUDITED,
      `add the audit recipe ("Audit trail" in packages/db/README.md)`,
    );
  }

  const privileges = await client.query<{
    table: string;
    role: string;
    privilege: string;
  }>(
    `select g.tbl as table, g.role, g.privilege
     from (
       select $1::text as tbl, $3::text as role, unnest($4::text[]) as privilege
       union all select $2::text, $3::text, unnest($5::text[])
       union all select $1::text, $6::text, unnest($7::text[])
       union all select $2::text, $6::text, unnest($7::text[])
     ) g
     where to_regclass('public.' || quote_ident(g.tbl)) is not null
       and case when g.privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(g.role, ('public.' || quote_ident(g.tbl))::regclass, g.privilege)
             else has_table_privilege(g.role, ('public.' || quote_ident(g.tbl))::regclass, g.privilege)
           end
     order by 1, 2, 3`,
    [
      AUDIT_TABLES.tenant,
      AUDIT_TABLES.global,
      ROLES.app,
      APP_FORBIDDEN,
      ['SELECT', ...APP_FORBIDDEN],
      ROLES.migrator,
      MIGRATOR_FORBIDDEN,
    ],
  );
  if (
    present.has(AUDIT_TABLES.tenant) &&
    !privileges.rows.some(
      (p) =>
        p.table === AUDIT_TABLES.tenant &&
        p.role === ROLES.migrator &&
        p.privilege === 'DELETE',
    )
  ) {
    problems.push(`audit_log: ${ROLES.migrator} needs DELETE`);
  }
  for (const { table, role, privilege } of privileges.rows) {
    if (
      table === AUDIT_TABLES.tenant &&
      role === ROLES.migrator &&
      privilege === 'DELETE'
    )
      continue;
    problems.push(`${table}: ${role} has ${privilege}`);
  }

  const fn = await client.query<{
    definer: boolean;
    owner: string;
    config: string[] | null;
    public_execute: boolean;
    app_execute: boolean;
  }>(
    `select p.prosecdef as definer, p.proowner::regrole::text as owner, p.proconfig as config,
       exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute,
       has_function_privilege($1, p.oid, 'EXECUTE') as app_execute
     from pg_proc p where p.oid = to_regprocedure($2)`,
    [ROLES.app, `${AUDIT_FUNCTION}()`],
  );
  const audit = fn.rows[0];
  const name = `${AUDIT_FUNCTION}()`;
  if (!audit) {
    problems.push(`${name} is missing; run the migrations`);
  } else {
    if (!audit.definer) problems.push(`${name} must be SECURITY DEFINER`);
    if (audit.owner !== ROLES.migrator) {
      problems.push(
        `${name} must be owned by ${ROLES.migrator}; owned by ${audit.owner}`,
      );
    }
    if (!(audit.config ?? []).includes('search_path=""')) {
      problems.push(`${name} must pin search_path = ''`);
    }
    if (audit.public_execute) problems.push(`${name}: PUBLIC has EXECUTE`);
    if (audit.app_execute) problems.push(`${name}: ${ROLES.app} has EXECUTE`);
  }
  const purgeName = 'public.tactus_purge_org_history(uuid,text[])';
  const {
    rows: [purge],
  } = await client.query<{
    definer: boolean;
    owner: string;
    config: string[] | null;
    app_execute: boolean;
    unexpected: string[];
  }>(
    `select p.prosecdef as definer, p.proowner::regrole::text as owner, p.proconfig as config,
      has_function_privilege($1,p.oid,'EXECUTE') as app_execute,
      array(select case when a.grantee=0 then 'PUBLIC' else a.grantee::regrole::text end
            from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            where a.privilege_type='EXECUTE' and a.grantee<>p.proowner
              and (a.grantee<>$1::regrole or a.is_grantable) order by 1) as unexpected
     from pg_proc p where p.oid=to_regprocedure($2)`,
    [ROLES.app, purgeName],
  );
  if (!purge) problems.push(`${purgeName} is missing; run the migrations`);
  else {
    if (!purge.definer) problems.push(`${purgeName} must be SECURITY DEFINER`);
    if (purge.owner !== ROLES.migrator)
      problems.push(`${purgeName} must be owned by ${ROLES.migrator}`);
    if (!purge.config?.includes('search_path=""'))
      problems.push(`${purgeName} must pin search_path = ''`);
    if (!purge.app_execute)
      problems.push(`${purgeName}: ${ROLES.app} needs EXECUTE`);
    for (const role of purge.unexpected)
      problems.push(`${purgeName}: unexpected EXECUTE grant to ${role}`);
  }
  return problems;
}
