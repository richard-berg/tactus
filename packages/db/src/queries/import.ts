import { and, desc, eq, exists, or, sql } from 'drizzle-orm';
import type { DbExecutor } from '../facts.ts';
import { domainEvent as event } from '../schema/domain-event.ts';
import { importRun as run } from '../schema/import.ts';

/** Each pass enters review under the run lock and emits a fresh event in
 * that transaction. The next pass can only start after this one commits.
 * Timestamps can tie and UUIDv7s within the same millisecond are unordered. */
export async function importReviewRevision(
  db: DbExecutor,
  orgId: string,
  runId: string,
) {
  const [row] = await db
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.orgId, orgId),
        eq(event.type, 'import.run_status_changed'),
        eq(sql`${event.payload} ->> 'runId'`, runId),
        eq(sql`${event.payload} ->> 'to'`, 'awaiting_review'),
      ),
    )
    .orderBy(desc(event.xactId), desc(event.seq))
    .limit(1);
  // Runs already in review without a recorded transition get one initial
  // revision. Their next transition always has a distinct event ID.
  return row?.id ?? runId;
}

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
