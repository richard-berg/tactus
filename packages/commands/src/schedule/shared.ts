// Shared lookups and timing resolution for the schedule commands (#32).
import { Temporal } from '@tactus/clock';
import { getOrg, schema, truncateInstant } from '@tactus/db';
import {
  allDayRange,
  IanaTimeZone,
  type EventTiming,
  type InvitationMode,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';

const { event, eventType, production, season } = schema;

/** The tenant's event type, or `CommandNotFound`. */
export async function findEventType(
  tx: CommandTx,
  orgId: string,
  eventTypeId: string,
): Promise<typeof eventType.$inferSelect> {
  const [row] = await tx
    .select()
    .from(eventType)
    .where(and(eq(eventType.orgId, orgId), eq(eventType.id, eventTypeId)));
  if (!row) throw new CommandNotFound();
  return row;
}

type LockMode = 'shared' | 'exclusive';

// Overrides share the lock on their target's parent. A move holds it exclusively through
// commit. Wait in a separate statement so the lookup sees the preceding commit. Advisory
// locks leave no-ops without a transaction ID (invariant 41). Limit single-transaction
// seeds to 256 locks per org and kind, as for the overrides themselves.
async function lockScheduleTarget(
  tx: CommandTx,
  scope: string,
  targetId: string,
  mode: LockMode,
): Promise<void> {
  const key = sql`hashtext(${scope.toLowerCase()}::text), hashtext(${targetId.toLowerCase()}::text) & 255`;
  await tx.execute(
    mode === 'shared'
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );
}

/** The tenant's production, or `CommandNotFound`. Section overrides share the ensemble lock. */
export async function findProduction(
  tx: CommandTx,
  orgId: string,
  productionId: string,
  ensembleLock?: LockMode,
): Promise<typeof production.$inferSelect> {
  if (ensembleLock !== undefined) {
    await lockScheduleTarget(
      tx,
      `tactus.production.ensemble:${orgId}`,
      productionId,
      ensembleLock,
    );
  }
  const [row] = await tx
    .select()
    .from(production)
    .where(and(eq(production.orgId, orgId), eq(production.id, productionId)));
  if (!row) throw new CommandNotFound();
  return row;
}

/** A manager's authority follows the event's production. Keep it stable from
 * authorization through the write, using the same lock as moves and overrides. */
export function lockEventProduction(
  tx: CommandTx,
  orgId: string,
  eventId: string,
  mode: LockMode,
) {
  return lockScheduleTarget(
    tx,
    `tactus.event.production:${orgId}`,
    eventId,
    mode,
  );
}

/**
 * Writers share this lock so independent edits can proceed together. A reminder
 * commit takes it exclusively before rechecking the occurrence. Key by production
 * (another event may become first) or by event for a standalone subject.
 * Take the event-parent lock first, then timing/status, then this lock, before
 * any row updates. A stale reminder must not take a row lock (invariant 41).
 */
export function lockReminderSchedule(
  tx: CommandTx,
  orgId: string,
  scheduleId: string,
  mode: LockMode,
) {
  return lockScheduleTarget(
    tx,
    `tactus.reminder.schedule:${orgId}`,
    scheduleId,
    mode,
  );
}

/** The tenant's event, or `CommandNotFound`. */
export async function findEvent(
  tx: CommandTx,
  orgId: string,
  eventId: string,
  lock?: 'share',
): Promise<typeof event.$inferSelect> {
  const query = tx
    .select()
    .from(event)
    .where(and(eq(event.orgId, orgId), eq(event.id, eventId)));
  const [row] = await (lock ? query.for(lock) : query);
  if (!row) throw new CommandNotFound();
  return row;
}

/** Throws `CommandNotFound` unless the tenant has the season. */
export async function requireSeason(
  tx: CommandTx,
  orgId: string,
  seasonId: string,
): Promise<void> {
  const [row] = await tx
    .select({ id: season.id })
    .from(season)
    .where(and(eq(season.orgId, orgId), eq(season.id, seasonId)));
  if (!row) throw new CommandNotFound();
}

/** A stored invitation-mode column, as the domain type. */
export const asMode = (value: string | null): InvitationMode | null =>
  value as InvitationMode | null;

/** An event's stored timing columns. */
export interface ResolvedTiming {
  allDay: boolean;
  startsAt: Temporal.Instant;
  endsAt: Temporal.Instant;
  timeZone: string;
  startDate: Temporal.PlainDate | null;
  endDate: Temporal.PlainDate | null;
  callAt: Temporal.Instant | null;
}

/**
 * `zone` as Temporal names it (`europe/london` → `Europe/London`), or `invalid_time_zone` (422) for
 * an offset, an unknown ID, or anything else `IanaTimeZone` refuses.
 */
function checkTimeZone(zone: string): string {
  if (!IanaTimeZone.safeParse(zone).success) {
    throw new CommandRejected('invalid_time_zone', { status: 422 });
  }
  return Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone)
    .timeZoneId;
}

/**
 * The columns for `timing`, in `timing.timeZone` or else `defaultZone()` (the org's on create, the
 * event's on update). All-day instants are derived from the dates in that zone; instants are truncated
 * to microseconds, as Postgres stores them. Rejects, in this order, with `invalid_time_zone`,
 * `invalid_range` (the end at or before the start, or the last day before the first), and
 * `invalid_call_time` (a call after the start), all 422. An omitted call can inherit a stored
 * call time only while it still fits the new schedule.
 */
export async function resolveTiming(
  timing: EventTiming,
  defaultZone: () => Promise<string>,
  defaultCallAt: Temporal.Instant | null = null,
): Promise<ResolvedTiming> {
  const timeZone = checkTimeZone(timing.timeZone ?? (await defaultZone()));
  const invalidRange = () =>
    new CommandRejected('invalid_range', { status: 422 });
  if (timing.allDay) {
    const startDate = Temporal.PlainDate.from(timing.startDate);
    const endDate = Temporal.PlainDate.from(timing.endDate);
    if (Temporal.PlainDate.compare(endDate, startDate) < 0) {
      throw invalidRange();
    }
    const range = allDayRange(startDate, endDate, timeZone);
    // A zone can skip an entire date, so both boundaries can resolve to the same instant.
    if (Temporal.Instant.compare(range.to, range.from) <= 0)
      throw invalidRange();
    return {
      allDay: true,
      startsAt: range.from,
      endsAt: range.to,
      timeZone,
      startDate,
      endDate,
      callAt: null,
    };
  }
  const startsAt = truncateInstant(Temporal.Instant.from(timing.startsAt));
  const endsAt = truncateInstant(Temporal.Instant.from(timing.endsAt));
  if (Temporal.Instant.compare(endsAt, startsAt) <= 0) throw invalidRange();
  const { callAt: call = defaultCallAt } = timing;
  let callAt =
    call === null ? null : truncateInstant(Temporal.Instant.from(call));
  if (callAt !== null && Temporal.Instant.compare(callAt, startsAt) > 0) {
    if (timing.callAt !== undefined)
      throw new CommandRejected('invalid_call_time', { status: 422 });
    callAt = null;
  }
  return {
    allDay: false,
    startsAt,
    endsAt,
    timeZone,
    startDate: null,
    endDate: null,
    callAt,
  };
}

/** The org's time zone, for a new event with none given. */
export const orgTimeZone = (tx: CommandTx) => async (): Promise<string> =>
  (await getOrg(tx)).timeZone;
