// Product fixtures for the attendance policy (#62), on top of `seedAttendance()` and `seedRosters()`:
// one production per cantori-attendance parity scenario, in an ensemble of its own so season and
// rolling-window scopes see nothing else. People are named by role; times are around `SYNTHETIC_NOW`
// (2026-10-31T12:34Z). Fixed UUIDv7 IDs, all synthetic. Written directly as the migrator, inside
// `asTenant()`, because @tactus/test-db can't depend on @tactus/commands. It writes no ladder.
import { FixedClock, Temporal } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A } from '../synthetic-rows.ts';
import { ORG_A_ATTENDANCE_VALUES, seedAttendance } from './attendance.ts';
import { ORG_A_ROSTER_STATES, seedRosters } from './rosters.ts';
import { ORG_A_EVENT_TYPES } from './schedule.ts';
import { ORG_A_SEASON_STARTS, ORG_A_SEASONS } from './structure.ts';

type EventRow = typeof schema.event.$inferSelect;
type MarkRow = typeof schema.attendance.$inferSelect;
type RsvpRow = typeof schema.rsvp.$inferSelect;
type EntryRow = typeof schema.rosterEntry.$inferSelect;

/** Four hex digits starting `d`, clear of the other fixtures' suffixes. */
const id = (suffix: string) => `01920000-0000-7000-8000-00000000${suffix}`;

export const POLICY_ENSEMBLE = id('d001');

export const POLICY_PRODUCTIONS = {
  lateFree: id('d011'),
  retreat: id('d012'),
  atRisk: id('d013'),
  marked: id('d014'),
} as const;

export const POLICY_EVENTS = {
  /** Three past rehearsals and two future ones. */
  lateFree: {
    r1: id('d101'),
    r2: id('d102'),
    r3: id('d103'),
    f1: id('d104'),
    f2: id('d105'),
  },
  /** A past rehearsal and a past weight-2 retreat. */
  retreat: { r1: id('d111'), retreat: id('d112') },
  /** Four past rehearsals and two future ones. */
  atRisk: {
    r1: id('d121'),
    r2: id('d122'),
    r3: id('d123'),
    r4: id('d124'),
    f1: id('d125'),
    f2: id('d126'),
  },
  /** Two past rehearsals, one in progress at `SYNTHETIC_NOW`, and one future. */
  marked: {
    r1: id('d131'),
    r2: id('d132'),
    now: id('d133'),
    f1: id('d134'),
  },
} as const;

export const POLICY_PEOPLE = {
  alto1: id('d201'),
  bass1: id('d202'),
  bass2: id('d203'),
  bass3: id('d204'),
  tenor1: id('d205'),
  tenor2: id('d206'),
  tenor3: id('d207'),
  tenor4: id('d208'),
  tenor5: id('d209'),
  /** `no` before the start. */
  soprano1: id('d20a'),
  /** No RSVP. */
  soprano2: id('d20b'),
  /** `no` after the start. */
  soprano3: id('d20c'),
  /** An imported `no`, recorded after the event. */
  soprano4: id('d20d'),
  /** No marks at all; a `no` for rehearsal 2 before it. */
  soprano5: id('d20e'),
  /** A candidate (Maybe), Absent at both past rehearsals of `marked`. */
  maybe1: id('d20f'),
  /** Partial (on roster), off for rehearsal 2 of `marked`. */
  partial1: id('d210'),
} as const;

/** When the marks of `marked`'s first rehearsal were recorded: two days after it. */
export const POLICY_LATE_MARKED_AT = Temporal.Instant.from(
  '2026-10-10T12:00:00Z',
);

const instant = (s: string) => Temporal.Instant.from(s);

const PEOPLE_NAMES: readonly (readonly [string, string])[] = Object.entries(
  POLICY_PEOPLE,
).map(([key, personId]) => [
  personId,
  `${key.slice(0, 1).toUpperCase()}${key.slice(1, -1)} ${key.slice(-1)}`,
]);

const event = (
  eventId: string,
  productionId: string,
  startsAt: string,
  weightOverride: string | null = null,
): EventRow => ({
  orgId: ORG_A,
  id: eventId,
  productionId,
  eventTypeId: ORG_A_EVENT_TYPES.rehearsal,
  title: 'Synthetic policy rehearsal',
  timeZone: 'America/New_York',
  allDay: false,
  startDate: null,
  endDate: null,
  startsAt: instant(startsAt),
  endsAt: instant(startsAt).add({ minutes: 180 }),
  callAt: null,
  location: 'Synthetic Rehearsal Room',
  status: 'scheduled',
  public: false,
  weightOverride,
  invitationModeOverride: null,
  scheduleChangedAt: null,
  custom: {},
});

const P = POLICY_PRODUCTIONS;
const E = POLICY_EVENTS;

export const SYNTHETIC_POLICY_EVENTS: readonly EventRow[] = [
  event(E.lateFree.r1, P.lateFree, '2026-10-05T23:00:00Z'),
  event(E.lateFree.r2, P.lateFree, '2026-10-12T23:00:00Z'),
  event(E.lateFree.r3, P.lateFree, '2026-10-19T23:00:00Z'),
  event(E.lateFree.f1, P.lateFree, '2026-11-02T23:00:00Z'),
  event(E.lateFree.f2, P.lateFree, '2026-11-09T23:00:00Z'),
  event(E.retreat.r1, P.retreat, '2026-10-06T23:00:00Z'),
  event(E.retreat.retreat, P.retreat, '2026-10-10T14:00:00Z', '2.00'),
  event(E.atRisk.r1, P.atRisk, '2026-10-07T23:00:00Z'),
  event(E.atRisk.r2, P.atRisk, '2026-10-14T23:00:00Z'),
  event(E.atRisk.r3, P.atRisk, '2026-10-21T23:00:00Z'),
  event(E.atRisk.r4, P.atRisk, '2026-10-28T23:00:00Z'),
  event(E.atRisk.f1, P.atRisk, '2026-11-04T23:00:00Z'),
  event(E.atRisk.f2, P.atRisk, '2026-11-11T23:00:00Z'),
  event(E.marked.r1, P.marked, '2026-10-08T23:00:00Z'),
  event(E.marked.r2, P.marked, '2026-10-15T23:00:00Z'),
  event(E.marked.now, P.marked, '2026-10-31T11:00:00Z'),
  event(E.marked.f1, P.marked, '2026-11-05T23:00:00Z'),
];

const H = POLICY_PEOPLE;
const A = ORG_A_ATTENDANCE_VALUES;

const cast: readonly (readonly [string, readonly string[]])[] = [
  [P.lateFree, [H.alto1]],
  [P.retreat, [H.bass1, H.bass2, H.bass3]],
  [P.atRisk, [H.tenor1, H.tenor2, H.tenor3, H.tenor4, H.tenor5]],
  [
    P.marked,
    [
      H.soprano1,
      H.soprano2,
      H.soprano3,
      H.soprano4,
      H.soprano5,
      H.maybe1,
      H.partial1,
    ],
  ],
];

const entries = (): EntryRow[] =>
  cast
    .flatMap(([productionId, people]) =>
      people.map((orgPersonId) => ({ productionId, orgPersonId })),
    )
    .map(({ productionId, orgPersonId }, i) => ({
      orgId: ORG_A,
      id: id(`d3${i.toString(16).padStart(2, '0')}`),
      orgPersonId,
      productionId,
      rosterStateDefId:
        orgPersonId === H.maybe1
          ? ORG_A_ROSTER_STATES.maybe
          : orgPersonId === H.partial1
            ? ORG_A_ROSTER_STATES.partial
            : ORG_A_ROSTER_STATES.yes,
      validDuring: { from: ORG_A_SEASON_STARTS['2026-27'], to: null },
    }));

/** `[person, event, value]`, one mark each. */
const MARKS: readonly (readonly [string, string, string])[] = [
  [H.alto1, E.lateFree.r1, A.absent],
  [H.alto1, E.lateFree.r2, A.absent],
  [H.alto1, E.lateFree.r3, A.late],
  [H.bass1, E.retreat.r1, A.present],
  [H.bass1, E.retreat.retreat, A.absent],
  [H.bass2, E.retreat.r1, A.present],
  [H.bass2, E.retreat.retreat, A.partial],
  [H.bass3, E.retreat.r1, A.absent],
  [H.bass3, E.retreat.retreat, A.absent],
  // (so far) 4, 2, 3, 1, and 0 absences.
  ...(
    [
      [H.tenor1, 4],
      [H.tenor2, 2],
      [H.tenor3, 3],
      [H.tenor4, 1],
      [H.tenor5, 0],
    ] as const
  ).flatMap(([person, absences]) =>
    [E.atRisk.r1, E.atRisk.r2, E.atRisk.r3, E.atRisk.r4].map(
      (eventId, i) =>
        [person, eventId, i < absences ? A.absent : A.present] as const,
    ),
  ),
  [H.soprano1, E.marked.r1, A.absent],
  [H.soprano2, E.marked.r1, A.absent],
  [H.soprano3, E.marked.r1, A.absent],
  [H.soprano4, E.marked.r1, A.absent],
  [H.soprano1, E.marked.r2, A.present],
  [H.soprano2, E.marked.r2, A.present],
  [H.soprano3, E.marked.r2, A.present],
  [H.soprano4, E.marked.r2, A.present],
  [H.maybe1, E.marked.r1, A.absent],
  [H.maybe1, E.marked.r2, A.absent],
  [H.partial1, E.marked.r1, A.present],
];

const marks = (): MarkRow[] =>
  MARKS.map(([orgPersonId, eventId, attendanceValueDefId], i) => {
    const at = SYNTHETIC_POLICY_EVENTS.find((e) => e.id === eventId);
    if (!at) throw new Error('unknown policy event');
    return {
      orgId: ORG_A,
      id: id(`d5${i.toString(16).padStart(2, '0')}`),
      orgPersonId,
      eventId,
      attendanceValueDefId,
      source: 'admin',
      attendanceNote: null,
      recordedAt: eventId === E.marked.r1 ? POLICY_LATE_MARKED_AT : at.endsAt,
      leaveId: null,
    };
  });

/** `[person, event, value, source, recordedAt]`. */
const RSVPS: readonly (readonly [string, string, string, string, string])[] = [
  [H.alto1, E.lateFree.f1, 'partial', 'self', '2026-10-20T12:00:00Z'],
  [H.alto1, E.lateFree.f2, 'no', 'self', '2026-10-20T12:00:00Z'],
  [H.tenor4, E.atRisk.f1, 'no', 'self', '2026-10-20T12:00:00Z'],
  [H.tenor4, E.atRisk.f2, 'no', 'self', '2026-10-20T12:00:00Z'],
  [H.tenor5, E.atRisk.f1, 'no', 'self', '2026-10-20T12:00:00Z'],
  [H.tenor5, E.atRisk.f2, 'no', 'self', '2026-10-20T12:00:00Z'],
  [H.soprano1, E.marked.r1, 'no', 'self', '2026-10-01T12:00:00Z'],
  [H.soprano3, E.marked.r1, 'no', 'self', '2026-10-09T12:00:00Z'],
  [H.soprano4, E.marked.r1, 'no', 'import', '2026-10-25T12:00:00Z'],
  [H.soprano5, E.marked.r2, 'no', 'self', '2026-10-01T12:00:00Z'],
];

const rsvps = (): RsvpRow[] =>
  RSVPS.map(([orgPersonId, eventId, value, source, recordedAt], i) => ({
    orgId: ORG_A,
    id: id(`d4${i.toString(16).padStart(2, '0')}`),
    orgPersonId,
    eventId,
    value,
    note: null,
    source,
    recordedAt: instant(recordedAt),
    answerChangedAt: null,
    answerImported: null,
  }));

/**
 * Runs `seedAttendance()` and `seedRosters()`, then writes the policy ensemble, its productions,
 * events, people, roster entries, one override, marks, and RSVPs in org A at `SYNTHETIC_NOW`.
 * Idempotent within a database. Run it as the migrator.
 */
export async function seedPolicyScenarios(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedAttendance(migrator);
  await seedRosters(migrator);
  const db = drizzle({ client: migrator });
  await asTenant(migrator, ORG_A, async () => {
    await db
      .insert(schema.ensemble)
      .values({
        orgId: ORG_A,
        id: POLICY_ENSEMBLE,
        name: 'Synthetic Policy Ensemble',
        isDefault: false,
      })
      .onConflictDoNothing();
    await db
      .insert(schema.production)
      .values(
        Object.entries(P).map(([key, productionId]) => ({
          orgId: ORG_A,
          id: productionId,
          ensembleId: POLICY_ENSEMBLE,
          seasonId: ORG_A_SEASONS['2026-27'],
          name: `Synthetic ${key} scenario`,
          state: 'confirmed',
          invitationModeOverride: null,
          custom: {},
        })),
      )
      .onConflictDoNothing();
    await db
      .insert(schema.event)
      .values([...SYNTHETIC_POLICY_EVENTS])
      .onConflictDoNothing();
    await db
      .insert(schema.orgPerson)
      .values(
        PEOPLE_NAMES.map(([personId, familyName]) => ({
          orgId: ORG_A,
          id: personId,
          givenName: 'Synthetic',
          familyName,
          sharedFields: [],
          overriddenFields: [],
          custom: {},
        })),
      )
      .onConflictDoNothing();
    await db.insert(schema.rosterEntry).values(entries()).onConflictDoNothing();
    await db
      .insert(schema.rosterEventOverride)
      .values({
        orgId: ORG_A,
        id: id('d601'),
        orgPersonId: H.partial1,
        eventId: E.marked.r2,
        productionId: P.marked,
        category: 'off_roster',
      })
      .onConflictDoNothing();
    await db.insert(schema.attendance).values(marks()).onConflictDoNothing();
    await db.insert(schema.rsvp).values(rsvps()).onConflictDoNothing();
  });
}

/** Capture a directly seeded ladder with the real snapshot trigger, inside asTenant(). */
export async function seedPolicyVersion(
  client: Client | PoolClient,
  orgId: string,
  ensembleId: string,
  effectiveAt: Temporal.Instant,
  baseline = false,
) {
  await client.query(
    `insert into attendance_policy_version
    (org_id, id, ladder_id, revision, recorded_at, effective_at, baseline)
    select l.org_id, $5, l.id,
      1 + coalesce((select max(v.revision) from attendance_policy_version v
        where v.org_id=l.org_id and v.ladder_id=l.id),0),
      current_setting('tactus.now')::timestamptz, $3, $4
    from escalation_ladder l where l.org_id=$1 and l.ensemble_id=$2`,
    [
      orgId,
      ensembleId,
      effectiveAt.toString(),
      baseline,
      uuidv7(new FixedClock(effectiveAt)),
    ],
  );
}
