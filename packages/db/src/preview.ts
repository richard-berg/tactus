// This entry point is loaded only by preview tools and the guarded API transport.
import type { Temporal } from '@tactus/clock';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { activeAt, type DbExecutor } from './facts.ts';
import { roleAssignment as role } from './schema/index.ts';

/** Preview credentials must never grant platform access, including when RLS hides an operator. */
export async function previewHasNoOperators(db: DbExecutor): Promise<boolean> {
  const { rows } = await db.execute(sql`
    select not pg_catalog.row_security_active('public.platform_operator'::regclass)
      and not exists (select 1 from public.platform_operator) as allowed`);
  return rows.length === 1 && rows[0]?.['allowed'] === true;
}

/** The same active, open, org-wide assignment is required for provisioning and for hints. */
export function previewAdminScope(orgId: string, at: Temporal.Instant) {
  return and(
    eq(role.orgId, orgId),
    eq(role.role, 'org_admin'),
    isNull(role.scopeGroupId),
    isNull(role.productionId),
    sql`upper_inf(${role.validDuring})`,
    activeAt(role.validDuring, at),
  );
}

/** A name alone cannot establish that a pre-existing object is safe to read or write. */
export async function previewMailTableIsReady(
  db: DbExecutor,
  setup = false,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    select n.nspowner = m.relowner
      and current_user = session_user
      and case when ${setup}::boolean then m.relowner = current_user::regrole
               else current_user = 'tactus_app' end
      and m.relowner not in ('tactus_app'::regrole, 'tactus_worker'::regrole, 'tactus_migrator'::regrole)
      and m.relkind = 'r' and m.relpersistence = 'p'
      and not (m.relrowsecurity or m.relhasrules or m.relhastriggers or m.relhassubclass or m.relispartition)
      and exists (select 1 from pg_catalog.pg_constraint where conrelid = m.oid
                  and contype = 'p' and conkey = array[1]::smallint[])
      and exists (select 1 from pg_catalog.pg_constraint where conrelid = m.oid
                  and contype = 'c' and convalidated and conkey = array[3]::smallint[]
                  and conname = 'dev_mail_message_origin_check')
      and (
        select bool_and(a.attnotnull and not a.atthasdef and a.attacl is null)
          and array_agg(a.attname::text order by a.attnum) =
            array['id','received_at','origin','to_addresses','subject','text_body']
          and array_agg(a.atttypid::regtype order by a.attnum) =
            array['uuid','timestamptz','text','text[]','text','text']::regtype[]
        from pg_catalog.pg_attribute a where a.attrelid = m.oid and a.attnum > 0
      )
      and has_schema_privilege('tactus_app', n.oid, 'USAGE')
      and not exists (
        select 1 from pg_catalog.aclexplode(n.nspacl)
        where grantee <> n.nspowner and
          (grantee <> 'tactus_app'::regrole or privilege_type <> 'USAGE' or is_grantable)
      )
      and has_table_privilege('tactus_app', m.oid, 'SELECT')
      and has_table_privilege('tactus_app', m.oid, 'INSERT')
      and has_table_privilege('tactus_app', m.oid, 'DELETE')
      and not exists (
        select 1 from pg_catalog.aclexplode(m.relacl)
        where grantee <> m.relowner and
          (grantee <> 'tactus_app'::regrole or privilege_type not in ('SELECT','INSERT','DELETE') or is_grantable)
      ) as ready
    from pg_catalog.pg_namespace n
    join pg_catalog.pg_class m on m.relnamespace = n.oid
    where n.nspname = 'tactus_dev' and m.relname = 'dev_mail_message'`);
  return rows.length === 1 && rows[0]?.['ready'] === true;
}
