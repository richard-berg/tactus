import { syntheticOrgsOnly, type DbExecutor } from '@tactus/db';
import { previewHasNoOperators } from '@tactus/db/preview';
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

/** The ordinary seed guard covers orgs. Public preview mail also excludes platform operators. */
export async function previewTargetIsSafe(db: DbExecutor): Promise<boolean> {
  return (
    (await databaseIsSyntheticOnly(db)) && (await previewHasNoOperators(db))
  );
}
