import type { ClientBase } from 'pg';
import { ORG_ID, TENANT_POLICY } from './conventions.ts';
import { ownedObjects, ROLES } from './roles.ts';

// TRUNCATE ignores RLS. MAINTAIN (PG17) allows LOCK TABLE. The app role gets none of them (ADR-021).
const FORBIDDEN_APP_PRIVILEGES = [
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
] as const;

const COMMANDS: Record<string, string> = {
  '*': 'ALL',
  r: 'SELECT',
  a: 'INSERT',
  w: 'UPDATE',
  d: 'DELETE',
};

interface TenantTableRow {
  table: string;
  enabled: boolean;
  forced: boolean;
}

interface PolicyRow {
  table: string;
  name: string;
  permissive: boolean;
  command: string;
  roles: string[];
  using: string | null;
  with_check: string | null;
}

function describePolicy(p: PolicyRow) {
  return [
    `AS ${p.permissive ? 'PERMISSIVE' : 'RESTRICTIVE'}`,
    `FOR ${COMMANDS[p.command] ?? p.command}`,
    `TO ${p.roles.join(', ')}`,
    `USING ${p.using ?? '(none)'}`,
    `WITH CHECK ${p.with_check ?? '(none)'}`,
  ].join(' ');
}

const EXPECTED_POLICY = describePolicy({
  table: '',
  name: TENANT_POLICY.name,
  permissive: true,
  command: '*',
  roles: ['public'],
  using: TENANT_POLICY.expression,
  with_check: TENANT_POLICY.expression,
});

/**
 * Checks the connected database's row-level security (ADR-021), as either role. Every table in
 * `public` with an `org_id` column must have RLS enabled and forced and the exact
 * `tenant_isolation` policy, and no other permissive policy. `tactus_app` must hold no `TRUNCATE`,
 * `REFERENCES`, `TRIGGER`, or `MAINTAIN` privilege, no `CREATE` on a schema or the database, and
 * own nothing. Returns one message per problem; an empty array means the database conforms.
 */
export async function checkRlsCoverage(client: ClientBase): Promise<string[]> {
  const problems: string[] = [];

  const tenantTables = `
    select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and exists (select from pg_attribute a where a.attrelid = c.oid
                  and a.attname = $1 and a.attnum > 0 and not a.attisdropped)`;
  const tables = await client.query<TenantTableRow>(
    `select c.oid::regclass::text as table, c.relrowsecurity as enabled,
       c.relforcerowsecurity as forced
     from pg_class c where c.oid in (${tenantTables}) order by 1`,
    [ORG_ID],
  );
  const policies = await client.query<PolicyRow>(
    `select p.polrelid::regclass::text as table, p.polname as name,
       p.polpermissive as permissive, p.polcmd as command,
       array(select case when r = 0 then 'public' else r::regrole::text end
             from unnest(p.polroles) r order by 1) as roles,
       pg_get_expr(p.polqual, p.polrelid) as using,
       pg_get_expr(p.polwithcheck, p.polrelid) as with_check
     from pg_policy p where p.polrelid in (${tenantTables}) order by 1, 2`,
    [ORG_ID],
  );

  for (const { table, enabled, forced } of tables.rows) {
    const report = (message: string) => problems.push(`${table}: ${message}`);
    if (!enabled) report('row-level security is not enabled');
    if (!forced) {
      report(
        `row-level security is not forced; add a migration with ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
      );
    }
    const own = policies.rows.filter((p) => p.table === table);
    const tenant = own.find((p) => p.name === TENANT_POLICY.name);
    if (!tenant) {
      report(`policy ${TENANT_POLICY.name} is missing`);
    } else if (describePolicy(tenant) !== EXPECTED_POLICY) {
      report(
        `policy ${TENANT_POLICY.name} must be ${EXPECTED_POLICY}; got ${describePolicy(tenant)}`,
      );
    }
    for (const policy of own) {
      if (policy.name !== TENANT_POLICY.name && policy.permissive) {
        report(
          `permissive policy ${policy.name} widens ${TENANT_POLICY.name}; make it restrictive`,
        );
      }
    }
  }

  const privileges = await client.query<{ table: string; privilege: string }>(
    `select c.oid::regclass::text as table, p.privilege
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     cross join unnest($2::text[]) as p(privilege)
     where c.relkind in ('r', 'p', 'v', 'm', 'f')
       and n.nspname not in ('pg_catalog', 'information_schema')
       and n.nspname not like 'pg\\_toast%' and n.nspname not like 'pg\\_temp%'
       and case p.privilege
             when 'REFERENCES' then has_any_column_privilege($1, c.oid, p.privilege)
             else has_table_privilege($1, c.oid, p.privilege)
           end
     order by 1, 2`,
    [ROLES.app, FORBIDDEN_APP_PRIVILEGES],
  );
  for (const { table, privilege } of privileges.rows) {
    problems.push(`${table}: ${ROLES.app} has ${privilege}`);
  }

  // CREATE on a schema or the database would let the app role own objects, which RLS doesn't bind.
  const creatable = await client.query<{ target: string }>(
    `select 'schema ' || quote_ident(n.nspname) as target from pg_namespace n
     where n.nspname not in ('pg_catalog', 'information_schema')
       and n.nspname not like 'pg\\_toast%' and n.nspname not like 'pg\\_temp%'
       and has_schema_privilege($1, n.oid, 'CREATE')
     union all
     select 'database ' || quote_ident(current_database())
     where has_database_privilege($1, current_database(), 'CREATE')
     order by 1`,
    [ROLES.app],
  );
  for (const { target } of creatable.rows) {
    problems.push(`${ROLES.app} has CREATE on ${target}`);
  }

  for (const object of await ownedObjects(client, ROLES.app)) {
    problems.push(`${ROLES.app} owns ${object}`);
  }
  return problems;
}
