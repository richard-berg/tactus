// Product fixtures for structure (#31): each org's ensembles, sections (the ADR-024 shape: S1 to B2
// under Soprano, Alto, Tenor, and Bass), seasons, and section assignments for #30's synthetic
// people. Fixed UUIDv7 IDs and generic names only. Written directly as the migrator, inside
// `asTenant()`, because some tests need states the commands forbid; #41's generator seeds the same
// shape through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';
import { ORG_A_PEOPLE, ORG_B_PEOPLE, seedOrgs } from './orgs.ts';

type EnsembleRow = typeof schema.ensemble.$inferSelect;
type SectionRow = typeof schema.section.$inferSelect;
type SeasonRow = typeof schema.season.$inferSelect;
type SectionAssignmentRow = typeof schema.sectionAssignment.$inferSelect;

const id = (suffix: string) => `01920000-0000-7000-8000-000000000${suffix}`;

export const ORG_A_ENSEMBLES = {
  /** The default. */
  chorus: id('601'),
  chamber: id('602'),
} as const;

export const ORG_A_SECTIONS = {
  soprano: id('611'),
  alto: id('612'),
  tenor: id('613'),
  bass: id('614'),
  s1: id('621'),
  s2: id('622'),
  /** Under Soprano, retired at `S3_RETIRED_AT`. */
  s3: id('623'),
  a1: id('624'),
  a2: id('625'),
  t1: id('626'),
  t2: id('627'),
  b1: id('628'),
  b2: id('629'),
  /** In the chamber ensemble, which is flat. */
  upper: id('631'),
  lower: id('632'),
} as const;

export const ORG_A_SEASONS = {
  '2025-26': id('641'),
  '2026-27': id('642'),
} as const;

export const ORG_B_ENSEMBLES = { chorus: id('701') } as const;

export const ORG_B_SECTIONS = {
  soprano: id('711'),
  alto: id('712'),
  tenor: id('713'),
  bass: id('714'),
  s1: id('721'),
  s2: id('722'),
  a1: id('723'),
  a2: id('724'),
  t1: id('725'),
  t2: id('726'),
  b1: id('727'),
  b2: id('728'),
} as const;

export const ORG_B_SEASONS = {
  '2025-26': id('741'),
  '2026-27': id('742'),
} as const;

/** When org A's S3 was retired. */
export const S3_RETIRED_AT = Temporal.Instant.from('2025-06-01T04:00:00Z');

/**
 * Where each season's `seasonRange()` starts in its org's time zone (`America/New_York` for A, `Europe/London`
 * for B). Literals, because this package can't depend on @tactus/domain; structure.test.ts checks
 * them against `seasonRange()`.
 */
export const ORG_A_SEASON_STARTS = {
  '2025-26': Temporal.Instant.from('2025-09-01T04:00:00Z'),
  '2026-27': Temporal.Instant.from('2026-09-01T04:00:00Z'),
  /** The end of 2026-27. */
  '2027-28': Temporal.Instant.from('2027-09-01T04:00:00Z'),
} as const;

export const ORG_B_SEASON_STARTS = {
  '2025-26': Temporal.Instant.from('2025-08-31T23:00:00Z'),
  '2026-27': Temporal.Instant.from('2026-08-31T23:00:00Z'),
  /** The end of 2026-27. */
  '2027-28': Temporal.Instant.from('2027-08-31T23:00:00Z'),
} as const;

export const SYNTHETIC_ENSEMBLES: readonly EnsembleRow[] = [
  {
    orgId: ORG_A,
    id: ORG_A_ENSEMBLES.chorus,
    name: 'Synthetic Chorus',
    isDefault: true,
  },
  {
    orgId: ORG_A,
    id: ORG_A_ENSEMBLES.chamber,
    name: 'Synthetic Chamber',
    isDefault: false,
  },
  {
    orgId: ORG_B,
    id: ORG_B_ENSEMBLES.chorus,
    name: 'Synthetic Chorus',
    isDefault: true,
  },
];

const section = (
  orgId: string,
  ensembleId: string,
  sectionId: string,
  fields: {
    name: string;
    abbreviation: string | null;
    color: string;
    sortOrder: number;
    parentSectionId?: string;
    retiredAt?: Temporal.Instant;
  },
): SectionRow => ({
  orgId,
  id: sectionId,
  ensembleId,
  name: fields.name,
  abbreviation: fields.abbreviation,
  color: fields.color,
  sortOrder: fields.sortOrder,
  parentSectionId: fields.parentSectionId ?? null,
  retiredAt: fields.retiredAt ?? null,
});

const PARTS = [
  ['soprano', 'Soprano', '#e57373', 's1', 's2', '#ef9a9a', '#ffcdd2'],
  ['alto', 'Alto', '#ba68c8', 'a1', 'a2', '#ce93d8', '#e1bee7'],
  ['tenor', 'Tenor', '#64b5f6', 't1', 't2', '#90caf9', '#bbdefb'],
  ['bass', 'Bass', '#81c784', 'b1', 'b2', '#a5d6a7', '#c8e6c9'],
] as const;

/** The ADR-024 shape: four parents, each with two children, parents first. */
function voiceParts(
  orgId: string,
  ensembleId: string,
  ids: Record<(typeof PARTS)[number][0 | 3 | 4], string>,
): SectionRow[] {
  const parents = PARTS.map(([key, name, color], i) =>
    section(orgId, ensembleId, ids[key], {
      name,
      abbreviation: name.slice(0, 1),
      color,
      sortOrder: i + 1,
    }),
  );
  const children = PARTS.flatMap(([parent, name, , one, two, c1, c2]) =>
    [
      [one, c1],
      [two, c2],
    ].map(([key, color], i) =>
      section(orgId, ensembleId, ids[key as typeof one | typeof two], {
        name: `${name} ${String(i + 1)}`,
        abbreviation: (key ?? '').toUpperCase(),
        color: color ?? '',
        sortOrder: i + 1,
        parentSectionId: ids[parent],
      }),
    ),
  );
  return [...parents, ...children];
}

export const SYNTHETIC_SECTIONS: readonly SectionRow[] = [
  ...voiceParts(ORG_A, ORG_A_ENSEMBLES.chorus, ORG_A_SECTIONS),
  section(ORG_A, ORG_A_ENSEMBLES.chorus, ORG_A_SECTIONS.s3, {
    name: 'Soprano 3',
    abbreviation: 'S3',
    color: '#ffebee',
    sortOrder: 3,
    parentSectionId: ORG_A_SECTIONS.soprano,
    retiredAt: S3_RETIRED_AT,
  }),
  section(ORG_A, ORG_A_ENSEMBLES.chamber, ORG_A_SECTIONS.upper, {
    name: 'Upper',
    abbreviation: 'U',
    color: '#ffb74d',
    sortOrder: 1,
  }),
  section(ORG_A, ORG_A_ENSEMBLES.chamber, ORG_A_SECTIONS.lower, {
    name: 'Lower',
    abbreviation: 'L',
    color: '#4db6ac',
    sortOrder: 2,
  }),
  ...voiceParts(ORG_B, ORG_B_ENSEMBLES.chorus, ORG_B_SECTIONS),
];

const seasons = (
  orgId: string,
  ids: typeof ORG_A_SEASONS | typeof ORG_B_SEASONS,
): SeasonRow[] => [
  {
    orgId,
    id: ids['2025-26'],
    name: '2025-26',
    startsOn: Temporal.PlainDate.from('2025-09-01'),
    endsOn: Temporal.PlainDate.from('2026-08-31'),
  },
  {
    orgId,
    id: ids['2026-27'],
    name: '2026-27',
    startsOn: Temporal.PlainDate.from('2026-09-01'),
    endsOn: Temporal.PlainDate.from('2027-08-31'),
  },
];

export const SYNTHETIC_SEASONS: readonly SeasonRow[] = [
  ...seasons(ORG_A, ORG_A_SEASONS),
  ...seasons(ORG_B, ORG_B_SEASONS),
];

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id);
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id);
const A = ORG_A_SEASON_STARTS;
const B = ORG_B_SEASON_STARTS;

const assignment = (
  orgId: string,
  assignmentId: string,
  orgPersonId: string | undefined,
  ensembleId: string,
  sectionId: string,
  from: Temporal.Instant,
  to: Temporal.Instant | null = null,
): SectionAssignmentRow => ({
  orgId,
  id: assignmentId,
  orgPersonId: orgPersonId ?? '',
  ensembleId,
  sectionId,
  validDuring: { from, to },
});

/**
 * Both seasons for every synthetic person, ongoing (open) from the start of their first season:
 * - org A's linked person moves from S1 to S2 at the 2026-27 boundary;
 * - org A's bass is assigned to the parent section Bass;
 * - org A's alto is also in the chamber ensemble's Upper from 2026-27.
 */
export const SYNTHETIC_SECTION_ASSIGNMENTS: readonly SectionAssignmentRow[] = [
  assignment(
    ORG_A,
    id('651'),
    A_LIN,
    ORG_A_ENSEMBLES.chorus,
    ORG_A_SECTIONS.s1,
    A['2025-26'],
    A['2026-27'],
  ),
  assignment(
    ORG_A,
    id('652'),
    A_LIN,
    ORG_A_ENSEMBLES.chorus,
    ORG_A_SECTIONS.s2,
    A['2026-27'],
  ),
  assignment(
    ORG_A,
    id('653'),
    A_ALTO,
    ORG_A_ENSEMBLES.chorus,
    ORG_A_SECTIONS.a1,
    A['2025-26'],
  ),
  assignment(
    ORG_A,
    id('654'),
    A_TENOR,
    ORG_A_ENSEMBLES.chorus,
    ORG_A_SECTIONS.t2,
    A['2025-26'],
  ),
  assignment(
    ORG_A,
    id('655'),
    A_BASS,
    ORG_A_ENSEMBLES.chorus,
    ORG_A_SECTIONS.bass,
    A['2025-26'],
  ),
  assignment(
    ORG_A,
    id('656'),
    A_ALTO,
    ORG_A_ENSEMBLES.chamber,
    ORG_A_SECTIONS.upper,
    A['2026-27'],
  ),
  assignment(
    ORG_B,
    id('751'),
    B_LIN,
    ORG_B_ENSEMBLES.chorus,
    ORG_B_SECTIONS.t1,
    B['2025-26'],
  ),
  assignment(
    ORG_B,
    id('752'),
    B_SOPRANO,
    ORG_B_ENSEMBLES.chorus,
    ORG_B_SECTIONS.s1,
    B['2025-26'],
  ),
];

/**
 * Runs `seedOrgs()`, then writes each org's ensembles, sections (parents first), seasons, and section
 * assignments with that org as the tenant, at `SYNTHETIC_NOW`. Idempotent within a database: rows
 * that exist are left alone. Run it as the migrator. `{ assignments: false }` leaves out the section
 * assignments, for tests that write their own.
 */
export async function seedStructure(
  migrator: Client | PoolClient,
  { assignments = true }: { assignments?: boolean } = {},
): Promise<void> {
  await seedOrgs(migrator);
  const db = drizzle({ client: migrator });
  for (const orgId of [ORG_A, ORG_B]) {
    const own = <T extends { orgId: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.orgId === orgId);
    const sections = own(SYNTHETIC_SECTIONS);
    await asTenant(migrator, orgId, async () => {
      await db
        .insert(schema.ensemble)
        .values(own(SYNTHETIC_ENSEMBLES))
        .onConflictDoNothing();
      for (const level of [
        sections.filter((s) => s.parentSectionId === null),
        sections.filter((s) => s.parentSectionId !== null),
      ]) {
        await db.insert(schema.section).values(level).onConflictDoNothing();
      }
      await db
        .insert(schema.season)
        .values(own(SYNTHETIC_SEASONS))
        .onConflictDoNothing();
      if (!assignments) return;
      await db
        .insert(schema.sectionAssignment)
        .values(own(SYNTHETIC_SECTION_ASSIGNMENTS))
        .onConflictDoNothing();
    });
  }
}
