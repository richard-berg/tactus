import { syntheticOrgsOnly, type DbExecutor } from '@tactus/db';
import { sql } from 'drizzle-orm';

/** True only with full visibility of public.org and exclusively synthetic evaluation orgs. */
export async function databaseIsSyntheticOnly(
  db: DbExecutor,
): Promise<boolean> {
  const { rows } = await db.execute(
    sql`select ${syntheticOrgsOnly()} as allowed`,
  );
  return rows.length === 1 && rows[0]?.['allowed'] === true;
}
