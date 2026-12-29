// `event.create`, `event.update`, and `event.set_status` (#32). Events store UTC instants plus the
// IANA zone they're shown in (ADR-025); an all-day event also stores its inclusive local dates, and
// its instants are derived from them. Changing the start, end, or call time sets
// `schedule_changed_at`. Series, blackout dates, and calendar feeds are Phase 1's.
import { Temporal } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import {
  CreateEventInput,
  EVENT_FIELDS,
  SCHEDULE_FIELDS,
  SetEventStatusInput,
  UpdateEventInput,
  type CustomValues,
  type EventField,
  type EventStatus,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { HandlerContext } from '../context.ts';
import {
  customPatch,
  validateCustomValues,
} from '../custom-fields/validate.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { applyApprovedLeaves } from '../leave/leaves.ts';
import {
  addEvent,
  editEvent,
  changeEventStatus,
} from '../permissions/schedule.ts';
import { tenantOf } from '../people/profile.ts';
import {
  findEvent,
  findEventType,
  findProduction,
  lockEventProduction,
  lockReminderSchedule,
  orgTimeZone,
  resolveTiming,
  type ResolvedTiming,
} from './shared.ts';

const { event, rosterEventOverride } = schema;

/**
 * Inserts an event and emits `event.created`. `timing` is a timed range (with an optional call time)
 * or inclusive all-day dates; its zone defaults to the org's. A bad zone is `invalid_time_zone`, an
 * empty or backward range `invalid_range`, and a call after the start `invalid_call_time` (all 422).
 * Another org's production or event type is `CommandNotFound`; invalid custom values are
 * `invalid_custom_field` (422). `status` defaults to `scheduled`. Approved leaves that cover the new
 * event get their leave marks in the same transaction (#117, `applyApprovedLeaves()`).
 */
export async function createEvent(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateEventInput,
): Promise<{ eventId: string }> {
  const orgId = tenantOf(ctx);
  const productionId = input.productionId ?? null;
  await findEventType(tx, orgId, input.eventTypeId);
  if (productionId !== null) {
    await findProduction(tx, orgId, productionId);
    await lockReminderSchedule(tx, orgId, productionId, 'shared');
  }
  const timing = await resolveTiming(input.timing, orgTimeZone(tx));
  const custom =
    input.custom === undefined
      ? {}
      : await validateCustomValues(tx, 'event', input.custom);
  const eventId = uuidv7(ctx.clock);
  const status = input.status ?? 'scheduled';
  await tx.insert(event).values({
    orgId,
    id: eventId,
    productionId,
    eventTypeId: input.eventTypeId,
    title: input.title,
    ...timing,
    location: input.location ?? null,
    status,
    public: input.public ?? false,
    weightOverride: input.weightOverride ?? null,
    invitationModeOverride: input.invitationModeOverride ?? null,
    scheduleChangedAt: null,
    custom: custom as CustomValues,
  });
  await tx.emit({
    type: 'event.created',
    eventId,
    productionId,
    eventTypeId: input.eventTypeId,
    title: input.title,
    startsAt: timing.startsAt.toString(),
    endsAt: timing.endsAt.toString(),
    allDay: timing.allDay,
    status,
  });
  await applyApprovedLeaves(tx, ctx, eventId);
  return { eventId };
}

export const createEventCommand = defineCommand({
  type: 'event.create',
  scope: 'org',
  input: CreateEventInput,
  system: ['seed.synthetic'],
  authorize: addEvent,
  handler: createEvent,
});

function sameInstant(
  a: Temporal.Instant | null,
  b: Temporal.Instant | null,
): boolean {
  return a === null || b === null ? a === b : a.equals(b);
}

function sameDate(
  a: Temporal.PlainDate | null,
  b: Temporal.PlainDate | null,
): boolean {
  return a === null || b === null ? a === b : a.equals(b);
}

/** The timing columns that differ, by field name, with their new values. */
function timingChanges(
  current: ResolvedTiming,
  next: ResolvedTiming,
): [EventField, Partial<ResolvedTiming>][] {
  const changes: [EventField, Partial<ResolvedTiming>][] = [];
  if (current.allDay !== next.allDay) {
    changes.push(['all_day', { allDay: next.allDay }]);
  }
  if (!sameInstant(current.startsAt, next.startsAt)) {
    changes.push(['starts_at', { startsAt: next.startsAt }]);
  }
  if (!sameInstant(current.endsAt, next.endsAt)) {
    changes.push(['ends_at', { endsAt: next.endsAt }]);
  }
  if (current.timeZone !== next.timeZone) {
    changes.push(['time_zone', { timeZone: next.timeZone }]);
  }
  if (!sameDate(current.startDate, next.startDate)) {
    changes.push(['start_date', { startDate: next.startDate }]);
  }
  if (!sameDate(current.endDate, next.endDate)) {
    changes.push(['end_date', { endDate: next.endDate }]);
  }
  if (!sameInstant(current.callAt, next.callAt)) {
    changes.push(['call_at', { callAt: next.callAt }]);
  }
  return changes;
}

/**
 * Changes an event, only in the given fields that differ, and emits `event.changed` with their column
 * names (`custom` without its keys). `timing` replaces the whole schedule (an omitted `callAt` means
 * none), and an omitted zone keeps the event's; it's checked as for `event.create`. If the start, end,
 * or call time changes, including through all-day dates or a new zone, `schedule_changed_at` becomes
 * the command's instant and `scheduleChanged` is true. The status changes only through
 * `event.set_status`. If nothing differs it writes and emits nothing. Making an event with roster
 * overrides standalone is `event_has_roster_overrides` (409, #33). When the schedule or production
 * changes, approved leaves that now cover it get their leave marks (#117). A transaction-level
 * caller whose source omits call times can opt into retaining a valid call under the timing lock.
 */
export async function updateEvent(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateEventInput,
  options?: { preserveCallAt: boolean },
): Promise<{ changed: EventField[]; scheduleChanged: boolean }> {
  const orgId = tenantOf(ctx);
  // Direct operations and operators must take the same locks in the same
  // order as scoped commands, including a combined move and timing edit.
  if (input.productionId !== undefined) {
    await lockEventProduction(tx, orgId, input.eventId, 'exclusive');
  } else if (input.timing !== undefined || input.eventTypeId !== undefined) {
    await lockEventProduction(tx, orgId, input.eventId, 'shared');
  }
  if (input.timing !== undefined) {
    // Serialize replacements before findEvent so its snapshot includes the previous writer's
    // commit. A row lock would assign a transaction ID even on an exact repeat (invariant 41).
    const key = `tactus.event.timing:${orgId.toLowerCase()}:${input.eventId.toLowerCase()}`;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
    );
  }
  const current = await findEvent(tx, orgId, input.eventId);
  const set: PgUpdateSetSource<typeof event> = {};
  const names = new Set<EventField>();
  const change = (name: EventField, values: Partial<typeof set>) => {
    Object.assign(set, values);
    names.add(name);
  };
  // PostgreSQL returns lowercase UUIDs. Explicit null moves the event to standalone.
  const productionId =
    input.productionId === null ? null : input.productionId?.toLowerCase();
  const eventTypeId = input.eventTypeId?.toLowerCase();
  if (productionId !== undefined && productionId !== current.productionId) {
    if (productionId !== null) {
      await findProduction(tx, orgId, productionId);
    } else {
      // #33: its roster overrides need a production. The foreign key's cascade would fail with 23502
      // anyway; this names the reason. Moving to another production carries them along.
      const [override] = await tx
        .select({ id: rosterEventOverride.id })
        .from(rosterEventOverride)
        .where(
          and(
            eq(rosterEventOverride.orgId, orgId),
            eq(rosterEventOverride.eventId, current.id),
          ),
        )
        .limit(1);
      if (override) {
        throw new CommandRejected('event_has_roster_overrides', {
          status: 409,
        });
      }
    }
    change('production_id', { productionId });
  }
  if (eventTypeId !== undefined && eventTypeId !== current.eventTypeId) {
    await findEventType(tx, orgId, eventTypeId);
    change('event_type_id', { eventTypeId });
  }
  if (input.title !== undefined && input.title !== current.title) {
    change('title', { title: input.title });
  }
  if (input.timing !== undefined) {
    const next = await resolveTiming(
      input.timing,
      () => Promise.resolve(current.timeZone),
      options?.preserveCallAt ? current.callAt : null,
    );
    for (const [name, values] of timingChanges(current, next)) {
      change(name, values);
    }
  }
  if (input.location !== undefined && input.location !== current.location) {
    change('location', { location: input.location });
  }
  if (input.public !== undefined && input.public !== current.public) {
    change('public', { public: input.public });
  }
  if (
    input.weightOverride !== undefined &&
    input.weightOverride !== current.weightOverride
  ) {
    change('weight_override', { weightOverride: input.weightOverride });
  }
  if (
    input.invitationModeOverride !== undefined &&
    input.invitationModeOverride !== current.invitationModeOverride
  ) {
    change('invitation_mode_override', {
      invitationModeOverride: input.invitationModeOverride,
    });
  }
  if (input.custom !== undefined) {
    const merged = await validateCustomValues(
      tx,
      'event',
      input.custom,
      current.custom,
    );
    const custom = customPatch(
      event.custom,
      current.custom,
      merged,
      Object.keys(input.custom),
    );
    if (custom) change('custom', { custom });
  }
  const changed = EVENT_FIELDS.filter((name) => names.has(name));
  const scheduleChanged = SCHEDULE_FIELDS.some((name) => names.has(name));
  if (changed.length === 0) return { changed, scheduleChanged };
  if (scheduleChanged) set.scheduleChangedAt = ctx.now;
  if (
    scheduleChanged ||
    names.has('production_id') ||
    names.has('event_type_id')
  ) {
    const schedules = [current.productionId ?? current.id];
    if (names.has('production_id') && productionId)
      schedules.push(productionId);
    for (const id of schedules.sort())
      await lockReminderSchedule(tx, orgId, id, 'shared');
  }
  await tx
    .update(event)
    .set(set)
    .where(and(eq(event.orgId, orgId), eq(event.id, current.id)));
  await tx.emit({
    type: 'event.changed',
    eventId: current.id,
    changedFields: changed,
    scheduleChanged,
  });
  if (scheduleChanged || names.has('production_id')) {
    await applyApprovedLeaves(tx, ctx, current.id);
  }
  return { changed, scheduleChanged };
}

export const updateEventCommand = defineCommand({
  type: 'event.update',
  scope: 'org',
  input: UpdateEventInput,
  authorize: editEvent,
  handler: updateEvent,
});

/**
 * Sets an event's status. To `cancelled` it emits `event.cancelled`; otherwise `event.changed` with
 * `status`. A cancelled event stays visible, takes no attendance, and keeps its RSVPs. Setting the
 * current status writes and emits nothing.
 */
export async function setEventStatus(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetEventStatusInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  await lockEventProduction(tx, orgId, input.eventId, 'shared');
  // Lock before findEvent so it sees the preceding status change after waiting.
  // A row lock would assign a transaction ID even on a repeat (invariant 41).
  const key = `tactus.event.status:${orgId.toLowerCase()}:${input.eventId.toLowerCase()}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  const current = await findEvent(tx, orgId, input.eventId);
  const from = current.status as EventStatus;
  if (from === input.status) return { changed: false };
  await lockReminderSchedule(
    tx,
    orgId,
    current.productionId ?? current.id,
    'shared',
  );
  const [updated] = await tx
    .update(event)
    .set({ status: input.status })
    .where(and(eq(event.orgId, orgId), eq(event.id, current.id)))
    .returning({ productionId: event.productionId });
  if (!updated) throw new CommandNotFound();
  if (input.status === 'cancelled') {
    await tx.emit({
      type: 'event.cancelled',
      eventId: current.id,
      productionId: updated.productionId,
      from,
    });
  } else {
    await tx.emit({
      type: 'event.changed',
      eventId: current.id,
      changedFields: ['status'],
      scheduleChanged: false,
    });
  }
  return { changed: true };
}

export const setEventStatusCommand = defineCommand({
  type: 'event.set_status',
  scope: 'org',
  input: SetEventStatusInput,
  system: ['seed.synthetic'],
  authorize: changeEventStatus,
  handler: setEventStatus,
});
