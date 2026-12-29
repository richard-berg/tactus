// Productions, event types, and events (domain model §3, #32): value lists, the production state
// machine, invitation-mode precedence, all-day ranges, and the schedule commands' input contracts.
// @tactus/db mirrors the lists in its check constraints. Every error message here is fixed text that
// never quotes the input.
import { Temporal } from '@tactus/clock';
import { z } from 'zod';
import { CustomValuesPatch } from './custom-fields.ts';
import {
  dateRangeToInstants,
  HexColor,
  IsoDate,
  IsoInstant,
  type ClosedInstantRange,
} from './structure.ts';

export const PRODUCTION_STATES = [
  'proposed',
  'polling',
  'confirmed',
  'completed',
  'cancelled',
] as const;
export type ProductionState = (typeof PRODUCTION_STATES)[number];

/** The states `production.create` accepts. A historical import creates in `confirmed`, then completes. */
export const PRODUCTION_CREATE_STATES = [
  'proposed',
  'polling',
  'confirmed',
] as const satisfies readonly ProductionState[];
export type ProductionCreateState = (typeof PRODUCTION_CREATE_STATES)[number];

export const EVENT_STATUSES = ['scheduled', 'tentative', 'cancelled'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const INVITATION_MODES = [
  'calendar_only',
  'rsvp',
  'must_attend',
  'may_apply',
] as const;
export type InvitationMode = (typeof INVITATION_MODES)[number];

/** The `event_type` columns `event_type.update` may change, as `event_type.changed` names them. */
export const EVENT_TYPE_FIELDS = [
  'name',
  'color',
  'tracks_attendance',
  'default_weight',
  'default_invitation_mode',
] as const;
export type EventTypeField = (typeof EVENT_TYPE_FIELDS)[number];

/** The `production` columns `production.update` may change. The state changes only by transition. */
export const PRODUCTION_FIELDS = [
  'ensemble_id',
  'season_id',
  'name',
  'invitation_mode_override',
  'custom',
] as const;
export type ProductionField = (typeof PRODUCTION_FIELDS)[number];

/** The `event` columns `event.update` and `event.set_status` may change, as `event.changed` names them. */
export const EVENT_FIELDS = [
  'production_id',
  'event_type_id',
  'title',
  'starts_at',
  'ends_at',
  'time_zone',
  'all_day',
  'start_date',
  'end_date',
  'call_at',
  'location',
  'status',
  'public',
  'weight_override',
  'invitation_mode_override',
  'custom',
] as const;
export type EventField = (typeof EVENT_FIELDS)[number];

/** The fields whose change sets `schedule_changed_at` (ADR-025; call time added 2026-11-01). */
export const SCHEDULE_FIELDS = [
  'starts_at',
  'ends_at',
  'call_at',
] as const satisfies readonly EventField[];

export type TransitionDirection = 'forward' | 'backward';

export type ProductionTransition =
  { ok: true; direction: TransitionDirection } | { ok: false };

const ORDER: Record<Exclude<ProductionState, 'cancelled'>, number> = {
  proposed: 0,
  polling: 1,
  confirmed: 2,
  completed: 3,
};

/**
 * Whether a production may move from `from` to `to` (invariant 7), and in which direction. With the
 * order `proposed < polling < confirmed < completed`:
 * - **forward** is to any later state (skipping is fine), or to `cancelled` from a non-terminal state;
 * - **backward** is to `proposed`, `polling`, or `confirmed` when that's earlier than `from`, or from
 *   `cancelled` to any of the three (un-cancelling);
 * - everything else is invalid: staying put, `completed → cancelled`, and `cancelled → completed`.
 */
export function productionTransition(
  from: ProductionState,
  to: ProductionState,
): ProductionTransition {
  if (from === to) return { ok: false };
  if (to === 'cancelled') {
    return from === 'completed'
      ? { ok: false }
      : { ok: true, direction: 'forward' };
  }
  if (from === 'cancelled') {
    return to === 'completed'
      ? { ok: false }
      : { ok: true, direction: 'backward' };
  }
  // `to` is earlier than `from` only if it's below `completed`, so it's one of the create states.
  return {
    ok: true,
    direction: ORDER[to] > ORDER[from] ? 'forward' : 'backward',
  };
}

/** The in-memory twin of effectiveWeight() in @tactus/db, for events in an import preview. */
export function effectiveWeight(
  event: { weightOverride: string | null },
  eventType: { defaultWeight: string },
): string {
  return event.weightOverride ?? eventType.defaultWeight;
}

/** The first non-NULL of the event's override, its production's override, and its type's default. */
export function effectiveInvitationMode(sources: {
  event: { invitationModeOverride: InvitationMode | null };
  production: { invitationModeOverride: InvitationMode | null } | null;
  eventType: { defaultInvitationMode: InvitationMode };
}): InvitationMode {
  return (
    sources.event.invitationModeOverride ??
    sources.production?.invitationModeOverride ??
    sources.eventType.defaultInvitationMode
  );
}

/**
 * An all-day event's inclusive dates as instants in its time zone: from the start of `startDate` to
 * the start of the day after `endDate`. A one-day event on a DST change spans 23 or 25 hours.
 */
export function allDayRange(
  startDate: Temporal.PlainDate,
  endDate: Temporal.PlainDate,
  timeZone: string,
): ClosedInstantRange {
  return dateRangeToInstants(
    { startsOn: startDate, endsOn: endDate },
    timeZone,
  );
}

const id = z.uuid({ error: 'Invalid ID' });

const name = (error: string) =>
  z.string({ error }).trim().min(1, { error }).max(120, { error });

export const EventTypeName = name('Invalid event type name');
export const ProductionName = name('Invalid production name');

export const EventTitle = z
  .string({ error: 'Invalid title' })
  .trim()
  .min(1, { error: 'Invalid title' })
  .max(200, { error: 'Invalid title' });

/** A venue name or address; venues only (never a private home) until the Venue entity (ADR-027). */
export const EventLocation = z
  .string({ error: 'Invalid location' })
  .trim()
  .min(1, { error: 'Invalid location' })
  .max(500, { error: 'Invalid location' });

const WEIGHT_PATTERN = /^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$/;

/**
 * An attendance weight, `numeric(5,2)`: 0 to 999.99, at most two decimals. A number or a decimal
 * string, normalized to the string Postgres returns (`2` → `'2.00'`), so arithmetic stays exact.
 */
export const Weight = z
  .union(
    [
      z.string({ error: 'Invalid weight' }).regex(WEIGHT_PATTERN, {
        error: 'Invalid weight',
      }),
      z
        .number({ error: 'Invalid weight' })
        .min(0, { error: 'Invalid weight' })
        .max(999.99, { error: 'Invalid weight' })
        .refine((n) => Math.round(n * 100) / 100 === n, {
          error: 'Invalid weight',
        }),
    ],
    { error: 'Invalid weight' },
  )
  .transform((value) => {
    if (typeof value === 'number') return value.toFixed(2);
    const [whole, fraction = ''] = value.split('.');
    return `${whole ?? '0'}.${fraction.padEnd(2, '0')}`;
  });

/**
 * A time zone as given. The command checks it with `IanaTimeZone` and rejects a bad one with
 * `invalid_time_zone`, rather than failing the input schema.
 */
export const TimeZoneInput = z
  .string({ error: 'Expected a time zone' })
  .max(64, { error: 'Invalid time zone' });

/** A timed event: instants, an optional zone (the org's by default), and an optional call time. */
export const TimedEventTiming = z.object({
  allDay: z.literal(false),
  startsAt: IsoInstant,
  endsAt: IsoInstant,
  timeZone: TimeZoneInput.optional(),
  /** At or before `startsAt`. */
  callAt: IsoInstant.nullable().optional(),
});

/** An all-day event: inclusive local dates in its zone (the org's by default). No call time. */
export const AllDayEventTiming = z.object({
  allDay: z.literal(true),
  startDate: IsoDate,
  /** The last day, inclusive. */
  endDate: IsoDate,
  timeZone: TimeZoneInput.optional(),
});

export const EventTiming = z.discriminatedUnion(
  'allDay',
  [TimedEventTiming, AllDayEventTiming],
  { error: 'Invalid timing' },
);
export type EventTiming = z.infer<typeof EventTiming>;

/** A patch of `shape` for the row named by `idKey`, with at least one other field. */
function patchOf<S extends z.ZodRawShape>(idKey: keyof S & string, shape: S) {
  return z
    .object(shape)
    .refine(
      (value) =>
        Object.entries(value).some(
          ([key, v]) => key !== idKey && v !== undefined,
        ),
      { error: 'Expected at least one field' },
    );
}

export const CreateEventTypeInput = z.object({
  name: EventTypeName,
  color: HexColor,
  tracksAttendance: z.boolean(),
  defaultWeight: Weight,
  defaultInvitationMode: z.enum(INVITATION_MODES),
});
export type CreateEventTypeInput = z.infer<typeof CreateEventTypeInput>;

export const UpdateEventTypeInput = patchOf('eventTypeId', {
  eventTypeId: id,
  name: EventTypeName.optional(),
  color: HexColor.optional(),
  tracksAttendance: z.boolean().optional(),
  defaultWeight: Weight.optional(),
  defaultInvitationMode: z.enum(INVITATION_MODES).optional(),
});
export type UpdateEventTypeInput = z.infer<typeof UpdateEventTypeInput>;

export const CreateProductionInput = z.object({
  ensembleId: id,
  seasonId: id,
  name: ProductionName,
  /** One of `PRODUCTION_CREATE_STATES`; the command rejects the others with `invalid_initial_state`. */
  state: z.enum(PRODUCTION_STATES),
  invitationModeOverride: z.enum(INVITATION_MODES).nullable().optional(),
  custom: CustomValuesPatch.optional(),
});
export type CreateProductionInput = z.infer<typeof CreateProductionInput>;

export const UpdateProductionInput = patchOf('productionId', {
  productionId: id,
  ensembleId: id.optional(),
  seasonId: id.optional(),
  name: ProductionName.optional(),
  /** `null` clears it. */
  invitationModeOverride: z.enum(INVITATION_MODES).nullable().optional(),
  /** A patch of custom values; `null` removes a key. */
  custom: CustomValuesPatch.optional(),
});
export type UpdateProductionInput = z.infer<typeof UpdateProductionInput>;

export const TransitionProductionInput = z.object({
  productionId: id,
  to: z.enum(PRODUCTION_STATES),
  /** Required for a backward move, so an "advance" button can't move a production backward. */
  backward: z.boolean().optional(),
});
export type TransitionProductionInput = z.infer<
  typeof TransitionProductionInput
>;

export const CreateEventInput = z.object({
  /** Omitted for a standalone event. */
  productionId: id.nullable().optional(),
  eventTypeId: id,
  title: EventTitle,
  timing: EventTiming,
  location: EventLocation.nullable().optional(),
  status: z.enum(EVENT_STATUSES).optional(),
  public: z.boolean().optional(),
  weightOverride: Weight.nullable().optional(),
  invitationModeOverride: z.enum(INVITATION_MODES).nullable().optional(),
  custom: CustomValuesPatch.optional(),
});
export type CreateEventInput = z.infer<typeof CreateEventInput>;

export const UpdateEventInput = patchOf('eventId', {
  eventId: id,
  /** `null` makes it standalone. */
  productionId: id.nullable().optional(),
  eventTypeId: id.optional(),
  title: EventTitle.optional(),
  /**
   * Replaces the whole schedule; an omitted `callAt` means none. An omitted `timeZone` keeps the
   * event's zone.
   */
  timing: EventTiming.optional(),
  location: EventLocation.nullable().optional(),
  public: z.boolean().optional(),
  weightOverride: Weight.nullable().optional(),
  invitationModeOverride: z.enum(INVITATION_MODES).nullable().optional(),
  custom: CustomValuesPatch.optional(),
});
export type UpdateEventInput = z.infer<typeof UpdateEventInput>;

export const SetEventStatusInput = z.object({
  eventId: id,
  status: z.enum(EVENT_STATUSES),
});
export type SetEventStatusInput = z.infer<typeof SetEventStatusInput>;
