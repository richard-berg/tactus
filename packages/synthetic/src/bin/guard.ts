import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { z } from 'zod';

export class SeedRefused extends Error {
  constructor() {
    super('Synthetic seed target refused');
  }
}
type Database = Pick<NodePgDatabase, 'execute'>;

export const unsafeOrg = sql`exists (
  select 1 from public.org
  where (left(slug::text,10) collate "C" = 'synthetic-' and status::text <> 'live') is not true
)`;

const safe = z.object({ allowed: z.literal(true) });

/** Check global org visibility and the actual login, not just the URL. */
export async function checkDatabase(
  db: Database,
  writing = false,
): Promise<void> {
  if (writing) {
    // Hold existing rows against changes to slug and status. Independent
    // seed transactions can share these locks and insert distinct orgs.
    await db.execute(sql`select id from public.org order by id for share`);
  }
  const result = await db.execute(sql`
    select current_user='tactus_app' and session_user=current_user
      and not r.rolsuper and not r.rolbypassrls
      and current_setting('transaction_isolation')='read committed'
      and not pg_catalog.row_security_active('public.org'::regclass)
      and not ${unsafeOrg} as allowed
    from pg_catalog.pg_roles r where r.rolname=current_user
  `);
  if (!safe.safeParse(result.rows[0]).success) throw new SeedRefused();
}
