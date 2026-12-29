// Product fixtures for the schedule (#32): each org's event types, productions, and events, on top of
// `seedStructure()`. Fixed UUIDv7 IDs and generic titles only. Written directly as the migrator,
// inside `asTenant()`, because @tactus/test-db can't depend on @tactus/commands; #41's generator
// seeds the same shape through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';
import {
  ORG_A_ENSEMBLES,
  ORG_A_SEASONS,
  ORG_B_ENSEMBLES,
  ORG_B_SEASONS,
  seedStructure,
} from './structure.ts';

type EventTypeRow = typeof schema.eventType.$inferSelect;
type ProductionRow = typeof schema.production.$inferSelect;
type EventRow = typeof schema.event.$inferSelect;

const id = (suffix: string) => `01920000-0000-7000-8000-000000000${suffix}`;

const eventTypeIds = (prefix: 'a' | 'b') => ({
  /** Tracks attendance, weight 1, `rsvp`. */
  rehearsal: id(`${prefix}01`),
  /** Tracks attendance, weight 1, `must_attend`. */
  concert: id(`${prefix}02`),
  /** Doesn't track attendance, weight 1, `calendar_only`. */
  board: id(`${prefix}03`),
  /** Doesn't track attendance, weight 0, `rsvp`. */
  social: id(`${prefix}04`),
});

export const ORG_A_EVENT_TYPES = eventTypeIds('a');
export const ORG_B_EVENT_TYPES = eventTypeIds('b');

export const ORG_A_PRODUCTIONS = {
  /** "Synthetic Spring Concert", `completed`, in 2025-26. */
  spring: id('a11'),
  /** "Synthetic Winter Concert", `confirmed`, in 2026-27. */
  winter: id('a12'),
  /** "Synthetic Gig", `polling`, in 2026-27, with two `tentative` events. */
  gig: id('a13'),
} as const;

export const ORG_B_PRODUCTIONS = {
  spring: id('b11'),
  winter: id('b12'),
} as const;

/** Each main production's events: four rehearsals (the third is the retreat) and a concert. */
const productionEventIds = (prefix: string) => ({
  rehearsal1: id(`${prefix}1`),
  rehearsal2: id(`${prefix}2`),
  /** "Synthetic retreat", weight override 2. */
  retreat: id(`${prefix}3`),
  rehearsal4: id(`${prefix}4`),
  concert: id(`${prefix}5`),
});

export const ORG_A_EVENTS = {
  spring: productionEventIds('a2'),
  winter: {
    ...productionEventIds('a3'),
    /** The production's first event, `cancelled`. */
    cancelledRehearsal: id('a36'),
    /** All-day, 2026-11-27 to 2026-11-29 in `America/New_York`. */
    allDay: id('a37'),
  },
  gig: {
    /** `tentative`. */
    first: id('a41'),
    /** `tentative`; the gig's anchor. */
    second: id('a42'),
  },
  /** A standalone Social. */
  social: id('a51'),
} as const;

export const ORG_B_EVENTS = {
  spring: productionEventIds('b2'),
  winter: productionEventIds('b3'),
} as const;

const eventType = (
  orgId: string,
  eventTypeId: string,
  fields: Omit<EventTypeRow, 'orgId' | 'id'>,
): EventTypeRow => ({ orgId, id: eventTypeId, ...fields });

const eventTypes = (
  orgId: string,
  ids: typeof ORG_A_EVENT_TYPES,
): EventTypeRow[] => [
  eventType(orgId, ids.rehearsal, {
    name: 'Rehearsal',
    color: '#1e88e5',
    tracksAttendance: true,
    defaultWeight: '1.00',
    defaultInvitationMode: 'rsvp',
  }),
  eventType(orgId, ids.concert, {
    name: 'Concert',
    color: '#e53935',
    tracksAttendance: true,
    defaultWeight: '1.00',
    defaultInvitationMode: 'must_attend',
  }),
  eventType(orgId, ids.board, {
    name: 'Board',
    color: '#757575',
    tracksAttendance: false,
    defaultWeight: '1.00',
    defaultInvitationMode: 'calendar_only',
  }),
  eventType(orgId, ids.social, {
    name: 'Social',
    color: '#43a047',
    tracksAttendance: false,
    defaultWeight: '0.00',
    defaultInvitationMode: 'rsvp',
  }),
];

export const SYNTHETIC_EVENT_TYPES: readonly EventTypeRow[] = [
  ...eventTypes(ORG_A, ORG_A_EVENT_TYPES),
  ...eventTypes(ORG_B, ORG_B_EVENT_TYPES),
];

const production = (
  orgId: string,
  productionId: string,
  fields: Pick<ProductionRow, 'ensembleId' | 'seasonId' | 'name' | 'state'>,
): ProductionRow => ({
  orgId,
  id: productionId,
  invitationModeOverride: null,
  custom: {},
  cancelledAt: null,
  ...fields,
});

export const SYNTHETIC_PRODUCTIONS: readonly ProductionRow[] = [
  production(ORG_A, ORG_A_PRODUCTIONS.spring, {
    ensembleId: ORG_A_ENSEMBLES.chorus,
    seasonId: ORG_A_SEASONS['2025-26'],
    name: 'Synthetic Spring Concert',
    state: 'completed',
  }),
  production(ORG_A, ORG_A_PRODUCTIONS.winter, {
    ensembleId: ORG_A_ENSEMBLES.chorus,
    seasonId: ORG_A_SEASONS['2026-27'],
    name: 'Synthetic Winter Concert',
    state: 'confirmed',
  }),
  production(ORG_A, ORG_A_PRODUCTIONS.gig, {
    ensembleId: ORG_A_ENSEMBLES.chorus,
    seasonId: ORG_A_SEASONS['2026-27'],
    name: 'Synthetic Gig',
    state: 'polling',
  }),
  production(ORG_B, ORG_B_PRODUCTIONS.spring, {
    ensembleId: ORG_B_ENSEMBLES.chorus,
    seasonId: ORG_B_SEASONS['2025-26'],
    name: 'Synthetic Spring Concert',
    state: 'completed',
  }),
  production(ORG_B, ORG_B_PRODUCTIONS.winter, {
    ensembleId: ORG_B_ENSEMBLES.chorus,
    seasonId: ORG_B_SEASONS['2026-27'],
    name: 'Synthetic Winter Concert',
    state: 'confirmed',
  }),
];

const instant = (s: string) => Temporal.Instant.from(s);

const event = (
  orgId: string,
  eventId: string,
  fields: Pick<EventRow, 'productionId' | 'eventTypeId' | 'title'> & {
    startsAt: string;
    endsAt: string;
  } & Partial<Omit<EventRow, 'startsAt' | 'endsAt'>>,
): EventRow => ({
  orgId,
  id: eventId,
  timeZone: orgId === ORG_A ? 'America/New_York' : 'Europe/London',
  allDay: false,
  startDate: null,
  endDate: null,
  callAt: null,
  location: 'Synthetic Rehearsal Room',
  status: 'scheduled',
  public: false,
  weightOverride: null,
  invitationModeOverride: null,
  scheduleChangedAt: null,
  custom: {},
  ...fields,
  startsAt: instant(fields.startsAt),
  endsAt: instant(fields.endsAt),
});

/** Four rehearsals (the third is the retreat, weight 2) and a public concert with a call time. */
function productionEvents(
  orgId: string,
  productionId: string,
  types: typeof ORG_A_EVENT_TYPES,
  ids: ReturnType<typeof productionEventIds>,
  times: {
    rehearsals: [string, string, string];
    retreat: [string, string];
    concert: [string, string, string];
  },
): EventRow[] {
  const [r1, r2, r4] = times.rehearsals;
  const rehearsal = (eventId: string, start: string, n: number) =>
    event(orgId, eventId, {
      productionId,
      eventTypeId: types.rehearsal,
      title: `Synthetic rehearsal ${String(n)}`,
      startsAt: start,
      endsAt: instant(start).add({ minutes: 150 }).toString(),
    });
  const [concertCall, concertStart, concertEnd] = times.concert;
  return [
    rehearsal(ids.rehearsal1, r1, 1),
    rehearsal(ids.rehearsal2, r2, 2),
    event(orgId, ids.retreat, {
      productionId,
      eventTypeId: types.rehearsal,
      title: 'Synthetic retreat',
      startsAt: times.retreat[0],
      endsAt: times.retreat[1],
      weightOverride: '2.00',
    }),
    rehearsal(ids.rehearsal4, r4, 4),
    event(orgId, ids.concert, {
      productionId,
      eventTypeId: types.concert,
      title: 'Synthetic concert',
      startsAt: concertStart,
      endsAt: concertEnd,
      callAt: instant(concertCall),
      location: 'Synthetic Hall',
      public: true,
    }),
  ];
}

const A_TYPES = ORG_A_EVENT_TYPES;

export const SYNTHETIC_EVENTS: readonly EventRow[] = [
  ...productionEvents(
    ORG_A,
    ORG_A_PRODUCTIONS.spring,
    A_TYPES,
    ORG_A_EVENTS.spring,
    {
      rehearsals: [
        '2026-03-10T23:00:00Z',
        '2026-03-17T23:00:00Z',
        '2026-03-31T23:00:00Z',
      ],
      retreat: ['2026-03-21T14:00:00Z', '2026-03-21T20:00:00Z'],
      concert: [
        '2026-04-04T22:30:00Z',
        '2026-04-05T00:00:00Z',
        '2026-04-05T02:00:00Z',
      ],
    },
  ),
  event(ORG_A, ORG_A_EVENTS.winter.cancelledRehearsal, {
    productionId: ORG_A_PRODUCTIONS.winter,
    eventTypeId: A_TYPES.rehearsal,
    title: 'Synthetic rehearsal 0',
    startsAt: '2026-11-03T00:00:00Z',
    endsAt: '2026-11-03T02:30:00Z',
    status: 'cancelled',
  }),
  ...productionEvents(
    ORG_A,
    ORG_A_PRODUCTIONS.winter,
    A_TYPES,
    ORG_A_EVENTS.winter,
    {
      rehearsals: [
        '2026-11-10T00:00:00Z',
        '2026-11-17T00:00:00Z',
        '2026-12-01T00:00:00Z',
      ],
      retreat: ['2026-11-21T15:00:00Z', '2026-11-21T21:00:00Z'],
      concert: [
        '2026-12-04T23:30:00Z',
        '2026-12-05T01:00:00Z',
        '2026-12-05T03:00:00Z',
      ],
    },
  ),
  event(ORG_A, ORG_A_EVENTS.winter.allDay, {
    productionId: ORG_A_PRODUCTIONS.winter,
    eventTypeId: A_TYPES.social,
    title: 'Synthetic workshop weekend',
    startsAt: '2026-11-27T05:00:00Z',
    endsAt: '2026-11-30T05:00:00Z',
    allDay: true,
    startDate: Temporal.PlainDate.from('2026-11-27'),
    endDate: Temporal.PlainDate.from('2026-11-29'),
  }),
  event(ORG_A, ORG_A_EVENTS.gig.first, {
    productionId: ORG_A_PRODUCTIONS.gig,
    eventTypeId: A_TYPES.concert,
    title: 'Synthetic gig option 1',
    startsAt: '2027-01-16T00:00:00Z',
    endsAt: '2027-01-16T02:00:00Z',
    status: 'tentative',
    location: 'Synthetic Venue',
  }),
  event(ORG_A, ORG_A_EVENTS.gig.second, {
    productionId: ORG_A_PRODUCTIONS.gig,
    eventTypeId: A_TYPES.concert,
    title: 'Synthetic gig option 2',
    startsAt: '2027-01-17T19:00:00Z',
    endsAt: '2027-01-17T21:00:00Z',
    status: 'tentative',
    location: 'Synthetic Venue',
  }),
  event(ORG_A, ORG_A_EVENTS.social, {
    productionId: null,
    eventTypeId: A_TYPES.social,
    title: 'Synthetic holiday party',
    startsAt: '2026-12-18T23:30:00Z',
    endsAt: '2026-12-19T03:00:00Z',
    location: 'Synthetic Lounge',
  }),
  ...productionEvents(
    ORG_B,
    ORG_B_PRODUCTIONS.spring,
    ORG_B_EVENT_TYPES,
    ORG_B_EVENTS.spring,
    {
      rehearsals: [
        '2026-03-03T19:00:00Z',
        '2026-03-10T19:00:00Z',
        '2026-03-24T19:00:00Z',
      ],
      retreat: ['2026-03-14T10:00:00Z', '2026-03-14T16:00:00Z'],
      concert: [
        '2026-03-28T18:00:00Z',
        '2026-03-28T19:30:00Z',
        '2026-03-28T21:30:00Z',
      ],
    },
  ),
  ...productionEvents(
    ORG_B,
    ORG_B_PRODUCTIONS.winter,
    ORG_B_EVENT_TYPES,
    ORG_B_EVENTS.winter,
    {
      rehearsals: [
        '2026-11-03T19:00:00Z',
        '2026-11-10T19:00:00Z',
        '2026-11-24T19:00:00Z',
      ],
      retreat: ['2026-11-14T10:00:00Z', '2026-11-14T16:00:00Z'],
      concert: [
        '2026-11-28T18:00:00Z',
        '2026-11-28T19:30:00Z',
        '2026-11-28T21:30:00Z',
      ],
    },
  ),
];

/**
 * Runs `seedStructure()`, then writes each org's event types, productions, and events with that org
 * as the tenant, at `SYNTHETIC_NOW`. Idempotent within a database: rows that exist are left alone.
 * Run it as the migrator.
 */
export async function seedSchedule(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedStructure(migrator);
  const db = drizzle({ client: migrator });
  for (const orgId of [ORG_A, ORG_B]) {
    const own = <T extends { orgId: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.orgId === orgId);
    await asTenant(migrator, orgId, async () => {
      await db
        .insert(schema.eventType)
        .values(own(SYNTHETIC_EVENT_TYPES))
        .onConflictDoNothing();
      await db
        .insert(schema.production)
        .values(own(SYNTHETIC_PRODUCTIONS))
        .onConflictDoNothing();
      await db
        .insert(schema.event)
        .values(own(SYNTHETIC_EVENTS))
        .onConflictDoNothing();
    });
  }
}
