import type { Temporal } from '@tactus/clock';
import type { schema } from '@tactus/db';
import type { OrgShape } from './shape.ts';

/** The tables this package generates, named as @tactus/db's `schema` exports them. */
export const SYNTHETIC_TABLE_KEYS = [
  'person',
  'org',
  'orgSettings',
  'orgPerson',
  'ensemble',
  'section',
  'sectionAssignment',
  'season',
  'eventType',
  'production',
  'event',
  'roleAssignment',
  'policyBinding',
  'rosterStateDef',
  'rosterEntry',
  'rosterEventOverride',
  'productionSectionOverride',
  'attendanceValueDef',
  'rsvp',
  'attendance',
  'leave',
  'personGroup',
  'groupMembership',
  'position',
  'positionHolder',
  'auditionStageDef',
  'audition',
  'mailAllowlistEntry',
  'capturedMail',
  'messageTemplate',
] as const;
export type SyntheticTableKey = (typeof SYNTHETIC_TABLE_KEYS)[number];

/** Rows exactly as Drizzle selects them: Temporal values, ranges, and decimal strings. */
export type SyntheticRows = {
  [K in SyntheticTableKey]: (typeof schema)[K]['$inferSelect'][];
};

/** The IDs of rows with a known role in the generated world (README, "Handles"). */
export interface SyntheticHandles {
  /** OrgPerson: linked, non-singer, with an open org-wide `org_admin` assignment. */
  admin: string;
  /** OrgPerson: linked singer with a current section and only the `member` role. */
  member: string;
  /** OrgPerson: a singer in a past season, with no current section or role. */
  alum: string;
  /** OrgPerson with no account and no current role. */
  unlinked: string;
  /** The latest season already started. */
  currentSeason: string;
  nextSeason: string;
  /** A `completed` production. */
  pastProduction: string;
  /** `confirmed`, with tracked events on both sides of the anchor. */
  currentProduction: string;
  /** The non-cancelled production with the earliest anchor after `currentProduction`'s. */
  nextProduction: string;
  /** `polling` or `proposed`, in the next season. */
  nextSeasonProduction: string;
  /** A past rehearsal of `currentProduction`, not cancelled. */
  pastRehearsal: string;
  /** The first tracked event after the anchor. */
  nextRehearsal: string;
  /** A weight-2 rehearsal of the current season. */
  retreat: string;
  /** A past rehearsal, cancelled. */
  cancelledEvent: string;
  /** OrgPerson: holds Section Leader now; matches `login_access`. */
  sectionLeader: string;
  /** OrgPerson: auditioned in the current or next season, and never active. */
  applicant: string;
}

/** The plan: its `id`s are plan IDs, except `orgId`, which seeding keeps. */
export interface SyntheticOrg {
  /** Person plan IDs created by previous organizations in the same stream. */
  externalPersonPlanIds?: readonly string[];
  seed: string;
  anchor: Temporal.Instant;
  shape: OrgShape;
  orgId: string;
  status: 'evaluation' | 'live';
  rows: SyntheticRows;
  handles: SyntheticHandles;
}

/** An org as the database holds it after seeding. */
export interface SeededOrg {
  orgId: string;
  anchor: Temporal.Instant;
  rows: SyntheticRows;
  handles: SyntheticHandles;
  planToActual: ReadonlyMap<string, string>;
}
