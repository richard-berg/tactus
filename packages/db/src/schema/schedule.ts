// Productions, event types, and events (domain model §3, #32). See "Schedule" in
// packages/db/README.md. Productions and events are definitions, not time-ranged facts: their history
// is the audit log plus domain events (ADR-022). A production's dates are derived from its events
// (`productionSpans()`, `productionAnchors()`, `productionFirstEvents()` in ../queries/schedule.ts).
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. Each mirrors a list in @tactus/domain (PRODUCTION_STATES, EVENT_STATUSES, INVITATION_MODES);
// packages/test-db/src/schedule.test.ts compares the constraints with them. The production state
// machine (invariant 7) is enforced by `production.transition`, not a trigger: whether a move is an
// intended backward one is intent the database can't see.
import { sql } from 'drizzle-orm';
import { boolean, check, numeric, text, uuid } from 'drizzle-orm/pg-core';
import {
  customColumn,
  customIndex,
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUnique,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant, plainDate } from '../temporal.ts';
import { ensemble, season } from './structure.ts';

/** A weight: `numeric(5,2)`, read as an exact decimal string such as `'2.00'`. */
const weight = (name: string) =>
  numeric(name, { precision: 5, scale: 2, mode: 'string' });

export const eventType = tenantTable(
  'event_type',
  {
    name: dataClass('directory', text('name').notNull()),
    /** Lower-case `#rrggbb`. */
    color: dataClass('directory', text('color').notNull()),
    tracksAttendance: dataClass(
      'directory',
      boolean('tracks_attendance').notNull(),
    ),
    defaultWeight: dataClass('directory', weight('default_weight').notNull()),
    defaultInvitationMode: dataClass(
      'directory',
      text('default_invitation_mode').notNull(),
    ),
  },
  (t) => [
    tenantUniqueIndex(t, 'event_type_name_idx').on(t.name),
    check('event_type_color_check', sql`${t.color} ~ '^#[0-9a-f]{6}$'`),
    check('event_type_default_weight_check', sql`${t.defaultWeight} >= 0`),
    // Mirrors INVITATION_MODES.
    check(
      'event_type_default_invitation_mode_check',
      sql`${t.defaultInvitationMode} in ('calendar_only', 'rsvp', 'must_attend', 'may_apply')`,
    ),
  ],
);

export const production = tenantTable(
  'production',
  {
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    seasonId: dataClass('directory', uuid('season_id').notNull()),
    /** Not unique: gig names repeat. */
    name: dataClass('directory', text('name').notNull()),
    state: dataClass('directory', text('state').notNull()),
    /** Current cancellation, cleared on reopening. Older rows may lack a known cutoff (#185). */
    cancelledAt: dataClass('directory', instant('cancelled_at')),
    invitationModeOverride: dataClass(
      'directory',
      text('invitation_mode_override'),
    ),
    /** Custom-field values for `entity = 'production'` (#116), validated by `validateCustomValues()`. */
    custom: customColumn(),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.ensembleId], foreignTable: ensemble }),
    tenantForeignKey(t, { columns: [t.seasonId], foreignTable: season }),
    // The target of #33's same-ensemble references (production section overrides).
    tenantUnique(t, 'production_ensemble_key').on(t.id, t.ensembleId),
    tenantIndex(t, 'production_season_idx').on(t.seasonId),
    tenantIndex(t, 'production_ensemble_state_idx').on(t.ensembleId, t.state),
    customIndex(t, 'production'),
    // Mirrors PRODUCTION_STATES.
    check(
      'production_state_check',
      sql`${t.state} in ('proposed', 'polling', 'confirmed', 'completed', 'cancelled')`,
    ),
    // Mirrors INVITATION_MODES.
    check(
      'production_invitation_mode_override_check',
      sql`${t.invitationModeOverride} in ('calendar_only', 'rsvp', 'must_attend', 'may_apply')`,
    ),
  ],
);

/**
 * A concrete event: UTC instants plus the IANA zone it's shown in (ADR-025). An all-day event also
 * stores its inclusive local dates, and its instants are derived from them in its zone; only the
 * commands write them, together.
 */
export const event = tenantTable(
  'event',
  {
    /** NULL for a standalone event. */
    productionId: dataClass('directory', uuid('production_id')),
    eventTypeId: dataClass('directory', uuid('event_type_id').notNull()),
    title: dataClass('directory', text('title').notNull()),
    startsAt: dataClass('directory', instant('starts_at').notNull()),
    endsAt: dataClass('directory', instant('ends_at').notNull()),
    /** IANA, checked by `IanaTimeZone` in the commands (the database can't). */
    timeZone: dataClass('directory', text('time_zone').notNull()),
    allDay: dataClass('directory', boolean('all_day').notNull().default(false)),
    /** All-day events only: the first day, in `time_zone`. */
    startDate: dataClass('directory', plainDate('start_date')),
    /** All-day events only: the last day, inclusive. */
    endDate: dataClass('directory', plainDate('end_date')),
    /** When performers are called; at or before `starts_at`. Never on an all-day event. */
    callAt: dataClass('directory', instant('call_at')),
    /** A venue name or address (free text until the Venue entity, ADR-027); venues only. */
    location: dataClass('directory', text('location')),
    status: dataClass('directory', text('status').notNull()),
    public: dataClass('directory', boolean('public').notNull().default(false)),
    weightOverride: dataClass('directory', weight('weight_override')),
    invitationModeOverride: dataClass(
      'directory',
      text('invitation_mode_override'),
    ),
    /** When the start, end, or call time last changed; set by `event.update`. */
    scheduleChangedAt: dataClass('directory', instant('schedule_changed_at')),
    /** Custom-field values for `entity = 'event'` (#116), validated by `validateCustomValues()`. */
    custom: customColumn(),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.productionId],
      foreignTable: production,
    }),
    tenantForeignKey(t, { columns: [t.eventTypeId], foreignTable: eventType }),
    // The target of #33's "this override's event belongs to this production" references.
    tenantUnique(t, 'event_production_key').on(t.id, t.productionId),
    tenantIndex(t, 'event_starts_idx').on(t.startsAt),
    tenantIndex(t, 'event_production_starts_idx').on(
      t.productionId,
      t.startsAt,
    ),
    tenantIndex(t, 'event_event_type_idx').on(t.eventTypeId),
    customIndex(t, 'event'),
    check('event_range_check', sql`${t.endsAt} > ${t.startsAt}`),
    check('event_time_zone_check', sql`${t.timeZone} <> ''`),
    check(
      'event_all_day_check',
      sql`${t.allDay} = (${t.startDate} is not null and ${t.endDate} is not null)
        and (${t.startDate} is null) = (${t.endDate} is null)`,
    ),
    check('event_dates_check', sql`${t.endDate} >= ${t.startDate}`),
    check(
      'event_call_check',
      sql`${t.callAt} is null or (not ${t.allDay} and ${t.callAt} <= ${t.startsAt})`,
    ),
    // Mirrors EVENT_STATUSES.
    check(
      'event_status_check',
      sql`${t.status} in ('scheduled', 'tentative', 'cancelled')`,
    ),
    check('event_weight_override_check', sql`${t.weightOverride} >= 0`),
    // Mirrors INVITATION_MODES.
    check(
      'event_invitation_mode_override_check',
      sql`${t.invitationModeOverride} in ('calendar_only', 'rsvp', 'must_attend', 'may_apply')`,
    ),
  ],
);
