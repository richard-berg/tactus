import { and, desc, eq, sql } from 'drizzle-orm';
import type { DbExecutor } from '../facts.ts';
import { domainEvent as event } from '../schema/domain-event.ts';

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
