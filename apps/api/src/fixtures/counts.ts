import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { escapeIdentifier, type Client } from 'pg';

// FORCE RLS also applies to the migrator. Count each fixture tenant independently.
export async function counts(db: Client) {
  const tables = await db.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname='public' order by tablename",
  );
  const columns = tables.rows.map(
    ({ tablename }) =>
      `(select count(*) from public.${escapeIdentifier(tablename)}) as ${escapeIdentifier(tablename)}`,
  );
  columns.push('(select count(*) from graphile_worker.jobs) as queued_jobs');
  const rows = [];
  for (const orgId of [ORG_A, ORG_B]) {
    rows.push(
      await asTenant(
        db,
        orgId,
        async () =>
          (
            await db.query<Record<string, string>>(
              `select ${columns.join(',')}`,
            )
          ).rows[0],
      ),
    );
  }
  return rows;
}
