// Product fixtures for groups, positions, and role assignments (#35), on top of `seedSchedule()`. Fixed
// UUIDv7 IDs and generic names only. Written directly as the migrator, inside `asTenant()`, because
// @tactus/test-db can't depend on @tactus/commands, and because the expression group needs a row the
// commands can't write yet (#40); #41 and #121 seed the same shape through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';
import { ORG_A_PEOPLE, ORG_B_PEOPLE } from './orgs.ts';
import {
  ORG_A_PRODUCTIONS,
  ORG_B_PRODUCTIONS,
  seedSchedule,
} from './schedule.ts';
import { ORG_A_SEASON_STARTS, ORG_B_SEASON_STARTS } from './structure.ts';

type GroupRow = typeof schema.personGroup.$inferSelect;
type MembershipRow = typeof schema.groupMembership.$inferSelect;
type PositionRow = typeof schema.position.$inferSelect;
type HolderRow = typeof schema.positionHolder.$inferSelect;
/** `scope_key` is generated, so it's never written. */
type RoleRow = Omit<typeof schema.roleAssignment.$inferSelect, 'scopeKey'>;

const id = (suffix: string) => `01920000-0000-7000-8000-000000000${suffix}`;

/** When the CG labels (here, "Board") were imported: memberships start then (ADR-024). */
export const TAXONOMY_IMPORTED_AT = Temporal.Instant.from(
  '2026-10-15T04:00:00Z',
);

/** The placeholder AST on org A's expression group; #40 owns real expressions. */
export const PLACEHOLDER_EXPRESSION = { op: 'People', ids: [] } as const;

const groupIds = (prefix: 'c' | 'd') => ({
  chorusEmails: id(`${prefix}01`),
  socialEmails: id(`${prefix}02`),
  board: id(`${prefix}03`),
  sopranos: id(`${prefix}04`),
});

export const ORG_A_GROUPS = {
  ...groupIds('c'),
  /** `expression`, with `PLACEHOLDER_EXPRESSION`. */
  expression: id('c05'),
} as const;
export const ORG_B_GROUPS = groupIds('d');

const positionIds = (prefix: 'c' | 'd') => ({
  /** No limit. */
  sectionLeader: id(`${prefix}11`),
  /** `max_holders` 4. */
  sectionCoordinator: id(`${prefix}12`),
  /** `max_holders` 1. */
  president: id(`${prefix}13`),
});

export const ORG_A_POSITIONS = positionIds('c');
export const ORG_B_POSITIONS = positionIds('d');

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id) as [string, string];

const groups = (orgId: string, ids: ReturnType<typeof groupIds>): GroupRow[] =>
  (
    [
      [ids.chorusEmails, 'Chorus emails'],
      [ids.socialEmails, 'Social emails'],
      [ids.board, 'Board'],
      [ids.sopranos, 'Sopranos'],
    ] as const
  ).map(([groupId, name]) => ({
    orgId,
    id: groupId,
    name,
    kind: 'manual',
    expression: null,
  }));

export const SYNTHETIC_GROUPS: readonly GroupRow[] = [
  ...groups(ORG_A, ORG_A_GROUPS),
  {
    orgId: ORG_A,
    id: ORG_A_GROUPS.expression,
    name: 'Synthetic expression',
    kind: 'expression',
    expression: PLACEHOLDER_EXPRESSION,
  },
  ...groups(ORG_B, ORG_B_GROUPS),
];

type Seasons = typeof ORG_A_SEASON_STARTS;
/** A season's range: `[start, next start)`. */
const season = (starts: Seasons, name: '2025-26' | '2026-27') =>
  name === '2025-26'
    ? { from: starts['2025-26'], to: starts['2026-27'] }
    : { from: starts['2026-27'], to: starts['2027-28'] };

let counter = 0;
/** The next fact ID: `…e01`, `…e02`, … in org A, and `…fNN` in org B. */
const nextId = (orgId: string) => {
  counter += 1;
  return id(
    `${orgId === ORG_A ? 'e' : 'f'}${counter.toString(16).padStart(2, '0')}`,
  );
};

const membership = (
  orgId: string,
  groupId: string,
  orgPersonId: string,
  validDuring: { from: Temporal.Instant; to: Temporal.Instant | null },
): MembershipRow => ({
  orgId,
  id: nextId(orgId),
  groupId,
  groupKind: 'manual',
  orgPersonId,
  validDuring,
});

const A = ORG_A_SEASON_STARTS;
const B = ORG_B_SEASON_STARTS;

/**
 * Org A: "Chorus emails" has two people in 2025-26 and all four in 2026-27; "Social emails" two in
 * 2026-27; "Board" two from `TAXONOMY_IMPORTED_AT`, open; "Sopranos" the linked person, open from
 * 2025-26. Org B mirrors it with its two people.
 */
export const SYNTHETIC_GROUP_MEMBERSHIPS: readonly MembershipRow[] = [
  ...[A_LIN, A_ALTO].map((p) =>
    membership(ORG_A, ORG_A_GROUPS.chorusEmails, p, season(A, '2025-26')),
  ),
  ...[A_LIN, A_ALTO, A_TENOR, A_BASS].map((p) =>
    membership(ORG_A, ORG_A_GROUPS.chorusEmails, p, season(A, '2026-27')),
  ),
  ...[A_ALTO, A_BASS].map((p) =>
    membership(ORG_A, ORG_A_GROUPS.socialEmails, p, season(A, '2026-27')),
  ),
  ...[A_LIN, A_BASS].map((p) =>
    membership(ORG_A, ORG_A_GROUPS.board, p, {
      from: TAXONOMY_IMPORTED_AT,
      to: null,
    }),
  ),
  membership(ORG_A, ORG_A_GROUPS.sopranos, A_LIN, {
    from: A['2025-26'],
    to: null,
  }),
  ...[B_LIN, B_SOPRANO].map((p) =>
    membership(ORG_B, ORG_B_GROUPS.chorusEmails, p, season(B, '2026-27')),
  ),
  membership(ORG_B, ORG_B_GROUPS.socialEmails, B_SOPRANO, season(B, '2026-27')),
  membership(ORG_B, ORG_B_GROUPS.board, B_LIN, {
    from: TAXONOMY_IMPORTED_AT,
    to: null,
  }),
  membership(ORG_B, ORG_B_GROUPS.sopranos, B_SOPRANO, {
    from: B['2025-26'],
    to: null,
  }),
];

const positions = (
  orgId: string,
  ids: ReturnType<typeof positionIds>,
): PositionRow[] => [
  {
    orgId,
    id: ids.sectionLeader,
    name: 'Section Leader',
    category: 'Section leaders',
    maxHolders: null,
  },
  {
    orgId,
    id: ids.sectionCoordinator,
    name: 'Section Coordinator',
    category: 'Section leaders',
    maxHolders: 4,
  },
  {
    orgId,
    id: ids.president,
    name: 'President',
    category: 'Board',
    maxHolders: 1,
  },
];

export const SYNTHETIC_POSITIONS: readonly PositionRow[] = [
  ...positions(ORG_A, ORG_A_POSITIONS),
  ...positions(ORG_B, ORG_B_POSITIONS),
];

const holder = (
  orgId: string,
  positionId: string,
  orgPersonId: string,
  validDuring: { from: Temporal.Instant; to: Temporal.Instant | null },
): HolderRow => ({
  orgId,
  id: nextId(orgId),
  positionId,
  orgPersonId,
  validDuring,
});

/**
 * Org A's Section Leaders are the linked person and the tenor in 2025-26, then the alto and the
 * tenor in 2026-27 (the linked person hands over); the bass coordinates in both seasons and is
 * President, open from 2025-26. Org B's linked person leads in both seasons, and its soprano is
 * President.
 */
export const SYNTHETIC_POSITION_HOLDERS: readonly HolderRow[] = [
  ...[A_LIN, A_TENOR].map((p) =>
    holder(ORG_A, ORG_A_POSITIONS.sectionLeader, p, season(A, '2025-26')),
  ),
  ...[A_ALTO, A_TENOR].map((p) =>
    holder(ORG_A, ORG_A_POSITIONS.sectionLeader, p, season(A, '2026-27')),
  ),
  ...(['2025-26', '2026-27'] as const).map((s) =>
    holder(ORG_A, ORG_A_POSITIONS.sectionCoordinator, A_BASS, season(A, s)),
  ),
  holder(ORG_A, ORG_A_POSITIONS.president, A_BASS, {
    from: A['2025-26'],
    to: null,
  }),
  ...(['2025-26', '2026-27'] as const).map((s) =>
    holder(ORG_B, ORG_B_POSITIONS.sectionLeader, B_LIN, season(B, s)),
  ),
  holder(ORG_B, ORG_B_POSITIONS.president, B_SOPRANO, {
    from: B['2025-26'],
    to: null,
  }),
];

const role = (
  orgId: string,
  orgPersonId: string,
  fields: Pick<RoleRow, 'role'> & Partial<RoleRow>,
  from: Temporal.Instant,
): RoleRow => ({
  orgId,
  id: nextId(orgId),
  orgPersonId,
  scopeGroupId: null,
  productionId: null,
  validDuring: { from, to: null },
  ...fields,
});

/**
 * Open from 2025-26 unless noted. Org A: the linked person is the org-wide `org_admin` and the
 * `section_leader` scoped to "Sopranos"; everyone is a `member`; the tenor is `production_manager`
 * for the winter production, from 2026-27. Org B: its linked person is `org_admin` and winter
 * `production_manager` (from 2026-27); its soprano is `section_leader` for its "Sopranos".
 */
export const SYNTHETIC_ROLE_ASSIGNMENTS: readonly RoleRow[] = [
  role(ORG_A, A_LIN, { role: 'org_admin' }, A['2025-26']),
  ...[A_LIN, A_ALTO, A_TENOR, A_BASS].map((p) =>
    role(ORG_A, p, { role: 'member' }, A['2025-26']),
  ),
  role(
    ORG_A,
    A_LIN,
    { role: 'section_leader', scopeGroupId: ORG_A_GROUPS.sopranos },
    A['2025-26'],
  ),
  role(
    ORG_A,
    A_TENOR,
    { role: 'production_manager', productionId: ORG_A_PRODUCTIONS.winter },
    A['2026-27'],
  ),
  role(ORG_B, B_LIN, { role: 'org_admin' }, B['2025-26']),
  ...[B_LIN, B_SOPRANO].map((p) =>
    role(ORG_B, p, { role: 'member' }, B['2025-26']),
  ),
  role(
    ORG_B,
    B_SOPRANO,
    { role: 'section_leader', scopeGroupId: ORG_B_GROUPS.sopranos },
    B['2025-26'],
  ),
  role(
    ORG_B,
    B_LIN,
    { role: 'production_manager', productionId: ORG_B_PRODUCTIONS.winter },
    B['2026-27'],
  ),
];

/**
 * Runs `seedSchedule()`, then writes each org's groups, memberships, positions, holders, and role
 * assignments with that org as the tenant, at `SYNTHETIC_NOW`. Idempotent within a database: rows
 * that exist are left alone. Run it as the migrator.
 */
export async function seedTaxonomy(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedSchedule(migrator);
  const db = drizzle({ client: migrator });
  for (const orgId of [ORG_A, ORG_B]) {
    const own = <T extends { orgId: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.orgId === orgId);
    await asTenant(migrator, orgId, async () => {
      await db
        .insert(schema.personGroup)
        .values(own(SYNTHETIC_GROUPS))
        .onConflictDoNothing();
      await db
        .insert(schema.groupMembership)
        .values(own(SYNTHETIC_GROUP_MEMBERSHIPS))
        .onConflictDoNothing();
      await db
        .insert(schema.position)
        .values(own(SYNTHETIC_POSITIONS))
        .onConflictDoNothing();
      await db
        .insert(schema.positionHolder)
        .values(own(SYNTHETIC_POSITION_HOLDERS))
        .onConflictDoNothing();
      await db
        .insert(schema.roleAssignment)
        .values(own(SYNTHETIC_ROLE_ASSIGNMENTS))
        .onConflictDoNothing();
    });
  }
}
