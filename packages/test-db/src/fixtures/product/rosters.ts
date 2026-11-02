// Product fixtures for rosters (#33), on top of `seedSchedule()`: each org's ADR-024 preset roster
// states, time-ranged entries for #30's synthetic people, per-event overrides (the ADR-024 Partial
// case), and section overrides. Fixed UUIDv7 IDs only. Written directly as the migrator, inside
// `asTenant()`, because @tactus/test-db can't depend on @tactus/commands; #121 seeds the same shape
// through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';
import { ORG_A_PEOPLE, ORG_B_PEOPLE } from './orgs.ts';
import {
  ORG_A_EVENTS,
  ORG_A_PRODUCTIONS,
  ORG_B_EVENTS,
  ORG_B_PRODUCTIONS,
  seedSchedule,
} from './schedule.ts';
import {
  ORG_A_ENSEMBLES,
  ORG_A_SEASON_STARTS,
  ORG_A_SECTIONS,
  ORG_B_ENSEMBLES,
  ORG_B_SEASON_STARTS,
  ORG_B_SECTIONS,
} from './structure.ts';

type StateRow = typeof schema.rosterStateDef.$inferSelect;
type EntryRow = typeof schema.rosterEntry.$inferSelect;
type EventOverrideRow = typeof schema.rosterEventOverride.$inferSelect;
type SectionOverrideRow = typeof schema.productionSectionOverride.$inferSelect;

/** Four hex digits starting `1`, clear of the other fixtures' three-digit suffixes. */
const id = (suffix: string) => `01920000-0000-7000-8000-00000000${suffix}`;

const stateIds = (prefix: '100' | '101') => ({
  /** `on_roster`. */
  yes: id(`${prefix}1`),
  /** `on_roster`: on for the production, off for some dates (by override). */
  partial: id(`${prefix}2`),
  /** `candidate`. */
  maybe: id(`${prefix}3`),
  /** `off_roster`. */
  no: id(`${prefix}4`),
});

export const ORG_A_ROSTER_STATES = stateIds('100');
export const ORG_B_ROSTER_STATES = stateIds('101');

const states = (orgId: string, ids: typeof ORG_A_ROSTER_STATES): StateRow[] =>
  (
    [
      [ids.yes, 'Yes', '#43a047', 'on_roster'],
      [ids.partial, 'Partial', '#fdd835', 'on_roster'],
      [ids.maybe, 'Maybe', '#fb8c00', 'candidate'],
      [ids.no, 'No', '#e53935', 'off_roster'],
    ] as const
  ).map(([stateId, name, color, category], i) => ({
    orgId,
    id: stateId,
    name,
    color,
    sortOrder: i + 1,
    category,
  }));

export const SYNTHETIC_ROSTER_STATES: readonly StateRow[] = [
  ...states(ORG_A, ORG_A_ROSTER_STATES),
  ...states(ORG_B, ORG_B_ROSTER_STATES),
];

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id) as [string, string];

/** When org A's bass moves from Maybe to Yes in the spring production (between rehearsals 1 and 2). */
export const SPRING_ROSTER_CHANGE = Temporal.Instant.from(
  '2026-03-14T00:00:00Z',
);

/** When org A's tenor moves from Maybe to Yes in the winter production (between rehearsals 1 and 2). */
export const WINTER_ROSTER_CHANGE = Temporal.Instant.from(
  '2026-11-12T00:00:00Z',
);

let counter = 0;
const nextEntryId = () => {
  counter += 1;
  return id(`11${counter.toString(16).padStart(2, '0')}`);
};

const entry = (
  orgId: string,
  orgPersonId: string,
  productionId: string,
  rosterStateDefId: string,
  from: Temporal.Instant,
  to: Temporal.Instant | null = null,
): EntryRow => ({
  orgId,
  id: nextEntryId(),
  orgPersonId,
  productionId,
  rosterStateDefId,
  validDuring: { from, to },
});

const A = ORG_A_ROSTER_STATES;
const B = ORG_B_ROSTER_STATES;
const A_2526 = ORG_A_SEASON_STARTS['2025-26'];
const A_2627 = ORG_A_SEASON_STARTS['2026-27'];
const B_2526 = ORG_B_SEASON_STARTS['2025-26'];
const B_2627 = ORG_B_SEASON_STARTS['2026-27'];

/**
 * Imported from each production's season start, open-ended (ADR-024), except the changes:
 * - org A spring: Lin and the tenor Yes, the alto No, the bass Maybe then Yes at
 *   `SPRING_ROSTER_CHANGE`;
 * - org A winter: Lin Yes, the alto Partial, the tenor Maybe then Yes at `WINTER_ROSTER_CHANGE`
 *   (future-dated at `SYNTHETIC_NOW`), and no entry for the bass;
 * - org A gig: Lin Yes, the alto Maybe, the tenor No, no entry for the bass;
 * - org B: Lin Yes and the soprano No in spring; Lin Partial and the soprano Maybe in winter.
 */
export const SYNTHETIC_ROSTER_ENTRIES: readonly EntryRow[] = [
  entry(ORG_A, A_LIN, ORG_A_PRODUCTIONS.spring, A.yes, A_2526),
  entry(ORG_A, A_ALTO, ORG_A_PRODUCTIONS.spring, A.no, A_2526),
  entry(ORG_A, A_TENOR, ORG_A_PRODUCTIONS.spring, A.yes, A_2526),
  entry(
    ORG_A,
    A_BASS,
    ORG_A_PRODUCTIONS.spring,
    A.maybe,
    A_2526,
    SPRING_ROSTER_CHANGE,
  ),
  entry(ORG_A, A_BASS, ORG_A_PRODUCTIONS.spring, A.yes, SPRING_ROSTER_CHANGE),
  entry(ORG_A, A_LIN, ORG_A_PRODUCTIONS.winter, A.yes, A_2627),
  entry(ORG_A, A_ALTO, ORG_A_PRODUCTIONS.winter, A.partial, A_2627),
  entry(
    ORG_A,
    A_TENOR,
    ORG_A_PRODUCTIONS.winter,
    A.maybe,
    A_2627,
    WINTER_ROSTER_CHANGE,
  ),
  entry(ORG_A, A_TENOR, ORG_A_PRODUCTIONS.winter, A.yes, WINTER_ROSTER_CHANGE),
  entry(ORG_A, A_LIN, ORG_A_PRODUCTIONS.gig, A.yes, A_2627),
  entry(ORG_A, A_ALTO, ORG_A_PRODUCTIONS.gig, A.maybe, A_2627),
  entry(ORG_A, A_TENOR, ORG_A_PRODUCTIONS.gig, A.no, A_2627),
  entry(ORG_B, B_LIN, ORG_B_PRODUCTIONS.spring, B.yes, B_2526),
  entry(ORG_B, B_SOPRANO, ORG_B_PRODUCTIONS.spring, B.no, B_2526),
  entry(ORG_B, B_LIN, ORG_B_PRODUCTIONS.winter, B.partial, B_2627),
  entry(ORG_B, B_SOPRANO, ORG_B_PRODUCTIONS.winter, B.maybe, B_2627),
];

export const ORG_A_ROSTER_EVENT_OVERRIDES = {
  /** The alto (Partial) is off for winter rehearsal 2: ADR-024's CG forecast of 0. */
  altoOffWinterRehearsal2: id('1201'),
  /** The bass, with no winter entry, is on for the winter concert. */
  bassOnWinterConcert: id('1202'),
  /** The alto (Maybe, a candidate) is cast for the gig's first option. */
  altoOnGigFirst: id('1203'),
} as const;

export const SYNTHETIC_ROSTER_EVENT_OVERRIDES: readonly EventOverrideRow[] = [
  {
    orgId: ORG_A,
    id: ORG_A_ROSTER_EVENT_OVERRIDES.altoOffWinterRehearsal2,
    orgPersonId: A_ALTO,
    eventId: ORG_A_EVENTS.winter.rehearsal2,
    productionId: ORG_A_PRODUCTIONS.winter,
    category: 'off_roster',
  },
  {
    orgId: ORG_A,
    id: ORG_A_ROSTER_EVENT_OVERRIDES.bassOnWinterConcert,
    orgPersonId: A_BASS,
    eventId: ORG_A_EVENTS.winter.concert,
    productionId: ORG_A_PRODUCTIONS.winter,
    category: 'on_roster',
  },
  {
    orgId: ORG_A,
    id: ORG_A_ROSTER_EVENT_OVERRIDES.altoOnGigFirst,
    orgPersonId: A_ALTO,
    eventId: ORG_A_EVENTS.gig.first,
    productionId: ORG_A_PRODUCTIONS.gig,
    category: 'on_roster',
  },
  {
    orgId: ORG_B,
    id: id('1211'),
    orgPersonId: B_LIN,
    eventId: ORG_B_EVENTS.winter.rehearsal1,
    productionId: ORG_B_PRODUCTIONS.winter,
    category: 'off_roster',
  },
];

/** Org A's tenor (assigned T2) sings T1 in the winter production. */
export const SYNTHETIC_SECTION_OVERRIDES: readonly SectionOverrideRow[] = [
  {
    orgId: ORG_A,
    id: id('1301'),
    orgPersonId: A_TENOR,
    productionId: ORG_A_PRODUCTIONS.winter,
    ensembleId: ORG_A_ENSEMBLES.chorus,
    sectionId: ORG_A_SECTIONS.t1,
  },
  {
    orgId: ORG_B,
    id: id('1311'),
    orgPersonId: B_SOPRANO,
    productionId: ORG_B_PRODUCTIONS.winter,
    ensembleId: ORG_B_ENSEMBLES.chorus,
    sectionId: ORG_B_SECTIONS.s2,
  },
];

/**
 * Runs `seedSchedule()`, then writes each org's roster states, entries, and overrides with that org as
 * the tenant, at `SYNTHETIC_NOW`. Idempotent within a database: rows that exist are left alone. Run
 * it as the migrator.
 */
export async function seedRosters(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedSchedule(migrator);
  const db = drizzle({ client: migrator });
  for (const orgId of [ORG_A, ORG_B]) {
    const own = <T extends { orgId: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.orgId === orgId);
    await asTenant(migrator, orgId, async () => {
      await db
        .insert(schema.rosterStateDef)
        .values(own(SYNTHETIC_ROSTER_STATES))
        .onConflictDoNothing();
      await db
        .insert(schema.rosterEntry)
        .values(own(SYNTHETIC_ROSTER_ENTRIES))
        .onConflictDoNothing();
      await db
        .insert(schema.rosterEventOverride)
        .values(own(SYNTHETIC_ROSTER_EVENT_OVERRIDES))
        .onConflictDoNothing();
      await db
        .insert(schema.productionSectionOverride)
        .values(own(SYNTHETIC_SECTION_OVERRIDES))
        .onConflictDoNothing();
    });
  }
}
