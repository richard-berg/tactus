import type { DbExecutor } from '@tactus/db';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppConfig } from '../config.ts';
import { databaseIsSyntheticOnly } from './guard.ts';

export interface Preview {
  pool: Pool;
  config: Pick<AppConfig, 'env' | 'mail'>;
}

// Login identities are independent of org membership. Never display an address
// outside the reserved fixture domain, even in an otherwise synthetic database.
export const SyntheticAddress = z
  .email()
  .regex(/@(?:[a-z0-9-]+\.)*example\.test$/i);

export class PreviewRefused extends Error {
  constructor() {
    super('Preview mail refused');
  }
}

/** A name alone cannot establish that a pre-existing object is safe to read or write. */
export async function tableIsReady(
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

/** Prevent inserts and lifecycle changes between the check and the guarded operation. */
export async function lockSyntheticDatabase(db: DbExecutor): Promise<void> {
  await db.execute(sql`lock table public.org in share mode`);
  if (!(await databaseIsSyntheticOnly(db))) throw new PreviewRefused();
}

export async function withPreviewMail<T>(
  { pool, config }: Preview,
  mode: 'read' | 'send',
  work: (db: DbExecutor) => Promise<T>,
): Promise<T> {
  if (config.env !== 'preview' || config.mail.provider !== 'dev')
    throw new PreviewRefused();
  return drizzle(pool).transaction(
    async (db) => {
      await lockSyntheticDatabase(db);
      // Writers serialize retention across all API instances. Readers can overlap a send.
      await db.execute(
        mode === 'send'
          ? sql`lock table tactus_dev.dev_mail_message in share row exclusive mode`
          : sql`lock table tactus_dev.dev_mail_message in access share mode`,
      );
      if (!(await tableIsReady(db)))
        throw new Error('Invalid preview mail storage');
      return work(db);
    },
    { isolationLevel: 'read committed' },
  );
}
