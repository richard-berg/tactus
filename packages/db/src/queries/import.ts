import { and, eq, exists, or, sql } from 'drizzle-orm';
import type { DbExecutor } from '../facts.ts';
import { domainEvent as event } from '../schema/domain-event.ts';
import { importRun as run } from '../schema/import.ts';

/** A failed run may have changed tenant data in a prior committed batch.
 * A wipe purges the old batch events along with that data. */
export function importRunRequiresWipe(db: Pick<DbExecutor, 'select'>) {
  const batch = db
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.orgId, run.orgId),
        eq(event.type, 'import.batch_committed'),
        eq(sql`lower(${event.payload}->>'runId')`, sql`${run.id}::text`),
      ),
    );
  return sql<boolean>`(${or(
    eq(run.status, 'committed'),
    and(eq(run.status, 'failed'), exists(batch)),
  )})`;
}
