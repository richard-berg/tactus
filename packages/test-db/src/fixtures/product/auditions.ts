// Product fixtures for auditions (#36), on top of `seedStructure()`: each org's Monday-like stage
// definitions, one per category, and auditions for #30's unlinked synthetic people plus one new
// applicant. Fixed UUIDv7 IDs and obviously synthetic notes only. Written directly as the migrator,
// inside `asTenant()`, because @tactus/test-db can't depend on @tactus/commands; #121 seeds the same
// shape through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';
import { ORG_A_PEOPLE, ORG_B_PEOPLE } from './orgs.ts';
import {
  ORG_A_ENSEMBLES,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B_ENSEMBLES,
  ORG_B_SEASONS,
  seedStructure,
} from './structure.ts';

type OrgPersonRow = typeof schema.orgPerson.$inferSelect;
type StageRow = typeof schema.auditionStageDef.$inferSelect;
type AuditionRow = typeof schema.audition.$inferSelect;

/** Four hex digits starting `2`, clear of the other fixtures' suffixes. */
const id = (suffix: string) => `01920000-0000-7000-8000-00000000${suffix}`;

const [, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE as [
  OrgPersonRow,
  OrgPersonRow,
  OrgPersonRow,
  OrgPersonRow,
];
const B_SOPRANO = ORG_B_PEOPLE[1] as OrgPersonRow;

/** A new applicant in org A, unlinked like every applicant from an inquiry. */
export const ORG_A_APPLICANT: OrgPersonRow = {
  ...A_BASS,
  id: id('2001'),
  givenName: 'Applicant',
  familyName: 'Synthetic',
  preferredName: null,
  pronouns: null,
  email: 'applicant@example.test',
};

const stageIds = (prefix: '201' | '202') => ({
  inquiry: id(`${prefix}1`),
  scheduled: id(`${prefix}2`),
  auditioned: id(`${prefix}3`),
  accepted: id(`${prefix}4`),
  /** "Waitlist" → `waitlisted`. */
  waitlisted: id(`${prefix}5`),
  /** "Rejected" → `declined`. */
  declined: id(`${prefix}6`),
  /** "Cancelled" → `withdrawn`. */
  withdrawn: id(`${prefix}7`),
});

export const ORG_A_AUDITION_STAGES = stageIds('201');
export const ORG_B_AUDITION_STAGES = stageIds('202');

const stages = (orgId: string, ids: typeof ORG_A_AUDITION_STAGES): StageRow[] =>
  (
    [
      [ids.inquiry, 'Inquiry', 'inquiry'],
      [ids.scheduled, 'Scheduled', 'scheduled'],
      [ids.auditioned, 'Auditioned', 'auditioned'],
      [ids.accepted, 'Accepted', 'accepted'],
      [ids.waitlisted, 'Waitlist', 'waitlisted'],
      [ids.declined, 'Rejected', 'declined'],
      [ids.withdrawn, 'Cancelled', 'withdrawn'],
    ] as const
  ).map(([stageId, name, category], i) => ({
    orgId,
    id: stageId,
    name,
    sortOrder: i + 1,
    category,
  }));

export const SYNTHETIC_AUDITION_STAGES: readonly StageRow[] = [
  ...stages(ORG_A, ORG_A_AUDITION_STAGES),
  ...stages(ORG_B, ORG_B_AUDITION_STAGES),
];

const instant = (s: string) => Temporal.Instant.from(s);

const audition = (
  orgId: string,
  auditionId: string,
  fields: Pick<
    AuditionRow,
    'orgPersonId' | 'ensembleId' | 'seasonId' | 'auditionStageDefId'
  > &
    Partial<AuditionRow>,
): AuditionRow => ({
  orgId,
  id: auditionId,
  sectionId: null,
  inquiredAt: null,
  scheduledAt: null,
  auditionNotes: null,
  ...fields,
});

export const ORG_A_AUDITIONS = {
  /** The alto in the chorus, 2026-27: accepted, for A1, with notes. */
  altoChorus: id('2101'),
  tenorChorus: id('2102'),
  /** Scheduled for 2026-11-15, after `SYNTHETIC_NOW`. */
  bassChorus: id('2103'),
  applicantChorus: id('2104'),
  altoChamber: id('2105'),
  tenorChamber: id('2106'),
  bassChamber: id('2107'),
  /** The applicant's 2025-26 audition, withdrawn. */
  applicantChorusLastSeason: id('2108'),
} as const;

const A = ORG_A_AUDITION_STAGES;
const CHORUS = ORG_A_ENSEMBLES.chorus;
const CHAMBER = ORG_A_ENSEMBLES.chamber;
const SEASON = ORG_A_SEASONS['2026-27'];

/**
 * Org A's 2026-27 auditions cover every category, across the chorus and the chamber ensemble; the
 * applicant also auditioned in 2025-26. Org B's soprano has an inquiry.
 */
export const SYNTHETIC_AUDITIONS: readonly AuditionRow[] = [
  audition(ORG_A, ORG_A_AUDITIONS.altoChorus, {
    orgPersonId: A_ALTO.id,
    ensembleId: CHORUS,
    seasonId: SEASON,
    auditionStageDefId: A.accepted,
    sectionId: ORG_A_SECTIONS.a1,
    inquiredAt: instant('2026-09-05T16:00:00Z'),
    scheduledAt: instant('2026-09-20T22:00:00Z'),
    auditionNotes: 'synthetic audition note A1',
  }),
  audition(ORG_A, ORG_A_AUDITIONS.tenorChorus, {
    orgPersonId: A_TENOR.id,
    ensembleId: CHORUS,
    seasonId: SEASON,
    auditionStageDefId: A.waitlisted,
    scheduledAt: instant('2026-09-20T23:00:00Z'),
  }),
  audition(ORG_A, ORG_A_AUDITIONS.bassChorus, {
    orgPersonId: A_BASS.id,
    ensembleId: CHORUS,
    seasonId: SEASON,
    auditionStageDefId: A.scheduled,
    scheduledAt: instant('2026-11-15T23:00:00Z'),
  }),
  audition(ORG_A, ORG_A_AUDITIONS.applicantChorus, {
    orgPersonId: ORG_A_APPLICANT.id,
    ensembleId: CHORUS,
    seasonId: SEASON,
    auditionStageDefId: A.inquiry,
    inquiredAt: instant('2026-10-20T14:00:00Z'),
    auditionNotes: 'synthetic audition note A2',
  }),
  audition(ORG_A, ORG_A_AUDITIONS.altoChamber, {
    orgPersonId: A_ALTO.id,
    ensembleId: CHAMBER,
    seasonId: SEASON,
    auditionStageDefId: A.auditioned,
  }),
  audition(ORG_A, ORG_A_AUDITIONS.tenorChamber, {
    orgPersonId: A_TENOR.id,
    ensembleId: CHAMBER,
    seasonId: SEASON,
    auditionStageDefId: A.declined,
  }),
  audition(ORG_A, ORG_A_AUDITIONS.bassChamber, {
    orgPersonId: A_BASS.id,
    ensembleId: CHAMBER,
    seasonId: SEASON,
    auditionStageDefId: A.withdrawn,
  }),
  audition(ORG_A, ORG_A_AUDITIONS.applicantChorusLastSeason, {
    orgPersonId: ORG_A_APPLICANT.id,
    ensembleId: CHORUS,
    seasonId: ORG_A_SEASONS['2025-26'],
    auditionStageDefId: A.withdrawn,
    inquiredAt: instant('2025-10-01T14:00:00Z'),
  }),
  audition(ORG_B, id('2201'), {
    orgPersonId: B_SOPRANO.id,
    ensembleId: ORG_B_ENSEMBLES.chorus,
    seasonId: ORG_B_SEASONS['2026-27'],
    auditionStageDefId: ORG_B_AUDITION_STAGES.inquiry,
    inquiredAt: instant('2026-10-10T09:00:00Z'),
    auditionNotes: 'synthetic audition note B1',
  }),
];

/**
 * Runs `seedStructure()`, then writes org A's applicant and each org's audition stages and auditions
 * with that org as the tenant, at `SYNTHETIC_NOW`. Idempotent within a database: rows that exist are
 * left alone. Run it as the migrator.
 */
export async function seedAuditions(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedStructure(migrator);
  const db = drizzle({ client: migrator });
  for (const orgId of [ORG_A, ORG_B]) {
    const own = <T extends { orgId: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.orgId === orgId);
    await asTenant(migrator, orgId, async () => {
      if (orgId === ORG_A) {
        await db
          .insert(schema.orgPerson)
          .values(ORG_A_APPLICANT)
          .onConflictDoNothing();
      }
      await db
        .insert(schema.auditionStageDef)
        .values(own(SYNTHETIC_AUDITION_STAGES))
        .onConflictDoNothing();
      await db
        .insert(schema.audition)
        .values(own(SYNTHETIC_AUDITIONS))
        .onConflictDoNothing();
    });
  }
}
