// Taxonomy (#35): groups, memberships, positions, holders, and role assignments. Coverage, isolation,
// invariant 1, the checks and the manual-only membership reference, `scope_key`, invariant 3 for the
// three time-ranged tables (with concurrency), the read shape #38 and #118 rely on, and
// `seedTaxonomy()`.
import { Temporal } from '@tactus/clock';
import {
  activeAt,
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  checkTimeRangeCoverage,
  getOrgSettings,
  schema,
  setSessionContext,
} from '@tactus/db';
import {
  AUDIENCE_REFRESH_STATUSES,
  GROUP_KINDS,
  PIPELINE_PRESET_KEYS,
  PIPELINE_EMPHASES,
  ORG_ROLES,
  seasonRange,
} from '@tactus/domain';
import { and, eq, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_POSITIONS,
  ORG_A_PRODUCTIONS,
  ORG_A_SEASON_STARTS,
  ORG_B,
  ORG_B_GROUPS,
  ORG_B_PEOPLE,
  ORG_B_POSITIONS,
  ORG_B_PRODUCTIONS,
  PLACEHOLDER_EXPRESSION,
  seedTaxonomy,
  SYNTHETIC_ACTOR,
  SYNTHETIC_GROUP_MEMBERSHIPS,
  SYNTHETIC_GROUPS,
  SYNTHETIC_NOW,
  SYNTHETIC_POSITION_HOLDERS,
  SYNTHETIC_POSITIONS,
  SYNTHETIC_REQUEST_ID,
  SYNTHETIC_ROLE_ASSIGNMENTS,
} from './fixtures/index.ts';
import { dbTest, describeNoOverlap, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const EXCLUSION_VIOLATION = '23P01';
const GENERATED_ALWAYS = '428C9';
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

const TAXONOMY_TABLES = [
  'group_membership',
  'person_group',
  'position',
  'position_holder',
  'role_assignment',
] as const;
const FACT_TABLES = new Set([
  'group_membership',
  'position_holder',
  'role_assignment',
]);

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id) as [string, string];
const NEW_ID = '01920000-0000-7000-8000-000000000ef1';
const G = ORG_A_GROUPS;
const P = ORG_A_POSITIONS;

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  return { migrator, app: await freshDb.app() };
}

/** Starts a transaction as the app with `orgId` as the tenant. The caller commits or rolls back. */
async function begin(app: Client, orgId: string) {
  await app.query('begin');
  await setSessionContext(app, {
    orgId,
    actor: { kind: 'person', id: SYNTHETIC_ACTOR },
    requestId: SYNTHETIC_REQUEST_ID,
    now: SYNTHETIC_NOW,
  });
}

/** Runs `fn` as the app in a transaction with `orgId` as the tenant, then rolls back. */
async function asApp<T>(
  app: Client,
  orgId: string,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
): Promise<T> {
  await begin(app, orgId);
  try {
    return await fn(drizzle({ client: app, schema }));
  } finally {
    await app.query('rollback');
  }
}

/** Runs `text` as the app in a rolled-back transaction and returns its error, if any. */
async function errorOf(
  app: Client,
  orgId: string,
  text: string,
  params: unknown[] = [],
): Promise<{ code?: string; constraint?: string } | undefined> {
  return asApp(app, orgId, () =>
    app.query(text, params).then(
      () => undefined,
      (error: unknown) => error as { code?: string; constraint?: string },
    ),
  );
}

const OPEN = '[2027-01-01 00:00:00+00,)';

const insertMembership = (
  groupId: string,
  orgPersonId: string,
  groupKind?: string,
) =>
  [
    groupKind === undefined
      ? `insert into group_membership (org_id, id, group_id, org_person_id, valid_during)
         values ($1, $2, $3, $4, $5::tstzrange)`
      : `insert into group_membership (org_id, id, group_id, org_person_id, valid_during, group_kind)
         values ($1, $2, $3, $4, $5::tstzrange, $6)`,
    [
      ORG_A,
      NEW_ID,
      groupId,
      orgPersonId,
      OPEN,
      ...(groupKind === undefined ? [] : [groupKind]),
    ],
  ] as [string, unknown[]];

const insertHolder = (positionId: string, orgPersonId: string) =>
  [
    `insert into position_holder (org_id, id, position_id, org_person_id, valid_during)
     values ($1, $2, $3, $4, $5::tstzrange)`,
    [ORG_A, NEW_ID, positionId, orgPersonId, OPEN],
  ] as [string, unknown[]];

const insertRole = (
  orgPersonId: string,
  role: string,
  scope: { group?: string; production?: string } = {},
) =>
  [
    `insert into role_assignment (org_id, id, org_person_id, role, scope_group_id, production_id, valid_during)
     values ($1, $2, $3, $4, $5, $6, $7::tstzrange)`,
    [
      ORG_A,
      NEW_ID,
      orgPersonId,
      role,
      scope.group ?? null,
      scope.production ?? null,
      OPEN,
    ],
  ] as [string, unknown[]];

const insertGroup = (kind: string, expression: unknown) =>
  [
    `insert into person_group (org_id, id, name, kind, expression) values ($1, $2, 'Synthetic', $3, $4)`,
    [
      ORG_A,
      NEW_ID,
      kind,
      expression === null ? null : JSON.stringify(expression),
    ],
  ] as [string, unknown[]];

/** The quoted values a check lists, in order. */
const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

describe('the taxonomy tables', () => {
  dbTest(
    'conform to the conventions, and are forced, audited, and covered on the migrated template',
    async ({ db }) => {
      expect(checkSchema(schema)).toEqual([]);
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(db)).toEqual([]);
      expect(await checkTimeRangeCoverage(db)).toEqual([]);
      const { rows } = await db.query<{
        table: string;
        forced: boolean;
        triggers: string[];
      }>(
        `select c.relname as table, c.relforcerowsecurity as forced,
           array(select t.tgname::text from pg_trigger t
                 where t.tgrelid = c.oid and not t.tgisinternal order by 1) as triggers
         from pg_class c where c.relname = any($1::text[]) and c.relnamespace = 'public'::regnamespace
         order by 1`,
        [[...TAXONOMY_TABLES]],
      );
      expect(rows).toEqual(
        TAXONOMY_TABLES.map((table) => ({
          table,
          forced: true,
          triggers: [
            'audit',
            'audit_no_truncate',
            ...(FACT_TABLES.has(table) ? ['fact_guard'] : []),
          ],
        })),
      );
    },
  );

  dbTest(
    "with org A's tenant set, select * returns only org A's rows",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const table of TAXONOMY_TABLES) {
        const orgs = await asApp(app, ORG_A, async () => {
          const { rows } = await app.query<{ org_id: string }>(
            `select * from ${table}`,
          );
          return rows.map((row) => row.org_id);
        });
        expect(orgs.length, table).toBeGreaterThan(0);
        expect(new Set(orgs), table).toEqual(new Set([ORG_A]));
      }
    },
  );

  dbTest(
    'invariant 1: a reference to an org-B row from org A fails with 23503',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        [
          "a membership in org B's group",
          insertMembership(ORG_B_GROUPS.board, A_TENOR),
        ],
        [
          "a membership for org B's person",
          insertMembership(G.board, B_SOPRANO),
        ],
        [
          "a holder of org B's position",
          insertHolder(ORG_B_POSITIONS.president, A_TENOR),
        ],
        [
          "a holder who is org B's person",
          insertHolder(P.sectionLeader, B_SOPRANO),
        ],
        ["a role for org B's person", insertRole(B_SOPRANO, 'librarian')],
        [
          "a role scoped to org B's group",
          insertRole(A_TENOR, 'librarian', { group: ORG_B_GROUPS.sopranos }),
        ],
        [
          "a role for org B's production",
          insertRole(A_TENOR, 'production_manager', {
            production: ORG_B_PRODUCTIONS.winter,
          }),
        ],
        [
          "org A's help position set to org B's position",
          [
            'update org_settings set help_position_id = $1',
            [ORG_B_POSITIONS.president],
          ],
        ],
      ];
      for (const [label, [text, params]] of cases) {
        expect((await errorOf(app, ORG_A, text, params))?.code, label).toBe(
          FOREIGN_KEY_VIOLATION,
        );
      }
      // Org A's own position is fine, and getOrgSettings() returns it.
      expect(
        await asApp(app, ORG_A, async (db) => {
          await app.query('update org_settings set help_position_id = $1', [
            P.president,
          ]);
          return (await getOrgSettings(db)).helpPositionId;
        }),
      ).toBe(P.president);
    },
  );

  dbTest('each list check allows exactly its domain list', async ({ db }) => {
    const { rows } = await db.query<{ name: string; definition: string }>(
      `select k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k
         where k.contype = 'c' and k.conname = any($1::text[])`,
      [
        [
          'person_group_kind_check',
          'role_assignment_role_check',
          'audience_refresh_status_check',
          'pipeline_section_emphasis_check',
          'pipeline_section_preset_key_check',
        ],
      ],
    );
    expect(
      Object.fromEntries(
        rows.map(({ name, definition }) => [name, listed(definition)]),
      ),
    ).toEqual({
      person_group_kind_check: [...GROUP_KINDS],
      role_assignment_role_check: [...ORG_ROLES],
      pipeline_section_emphasis_check: [...PIPELINE_EMPHASES],
      pipeline_section_preset_key_check: [...PIPELINE_PRESET_KEYS],
      audience_refresh_status_check: [...AUDIENCE_REFRESH_STATUSES],
    });
  });

  dbTest(
    'scope_key is the scope group, the production, or the nil UUID, and is never written directly',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const keys = await asApp(app, ORG_A, async () => {
        const { rows } = await app.query<{
          role: string;
          scope_group_id: string | null;
          production_id: string | null;
          scope_key: string;
        }>(
          'select role, scope_group_id, production_id, scope_key from role_assignment',
        );
        return rows;
      });
      expect(keys.length).toBeGreaterThan(0);
      for (const row of keys) {
        expect(row.scope_key, row.role).toBe(
          row.scope_group_id ?? row.production_id ?? NIL_UUID,
        );
      }
      expect(new Set(keys.map((r) => r.scope_key))).toEqual(
        new Set([NIL_UUID, G.sopranos, ORG_A_PRODUCTIONS.winter]),
      );
      const [, params] = insertRole(A_TENOR, 'librarian');
      for (const [text, values] of [
        [
          `insert into role_assignment (org_id, id, org_person_id, role, scope_group_id, production_id, valid_during, scope_key)
           values ($1, $2, $3, $4, $5, $6, $7::tstzrange, $8)`,
          [...params, G.board],
        ],
        ['update role_assignment set scope_key = $1', [G.board]],
      ] as const) {
        expect((await errorOf(app, ORG_A, text, [...values]))?.code).toBe(
          GENERATED_ALWAYS,
        );
      }
    },
  );
});

describe('constraints', () => {
  dbTest(
    'memberships are for manual groups only: 23503 by default, 23514 if group_kind says expression',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(
        await errorOf(app, ORG_A, ...insertMembership(G.expression, A_TENOR)),
      ).toEqual(
        expect.objectContaining({
          code: FOREIGN_KEY_VIOLATION,
          constraint: 'group_membership_group_fkey',
        }),
      );
      expect(
        await errorOf(
          app,
          ORG_A,
          ...insertMembership(G.expression, A_TENOR, 'expression'),
        ),
      ).toEqual(
        expect.objectContaining({
          code: CHECK_VIOLATION,
          constraint: 'group_membership_group_kind_check',
        }),
      );
      expect(
        await errorOf(app, ORG_A, ...insertMembership(G.socialEmails, A_TENOR)),
      ).toBeUndefined();
    },
  );

  dbTest(
    "changing a group's kind to expression while it has memberships fails with 23503",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const toExpression = `update person_group set kind = 'expression', expression = $2 where id = $1`;
      const expression = JSON.stringify(PLACEHOLDER_EXPRESSION);
      expect(
        (await errorOf(app, ORG_A, toExpression, [G.board, expression]))?.code,
      ).toBe(FOREIGN_KEY_VIOLATION);
      // A manual group without memberships can change (#40's commands decide whether it may).
      expect(
        await asApp(app, ORG_A, async () => {
          await app.query(
            `insert into person_group (org_id, id, name, kind) values ($1, $2, 'Synthetic', 'manual')`,
            [ORG_A, NEW_ID],
          );
          return app.query(toExpression, [NEW_ID, expression]).then(() => 'ok');
        }),
      ).toBe('ok');
    },
  );

  dbTest(
    'each check rejects a direct insert that violates it, with 23514',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        ['person_group_kind_check', insertGroup('saved', null)],
        ['person_group_expression_check', insertGroup('expression', null)],
        [
          'person_group_expression_check',
          insertGroup('manual', PLACEHOLDER_EXPRESSION),
        ],
        [
          'position_max_holders_check',
          [
            `insert into position (org_id, id, name, max_holders) values ($1, $2, 'Synthetic', 0)`,
            [ORG_A, NEW_ID],
          ],
        ],
        ['role_assignment_role_check', insertRole(A_TENOR, 'treasurer')],
        [
          'role_assignment_production_check',
          insertRole(A_TENOR, 'production_manager'),
        ],
        [
          'role_assignment_production_check',
          insertRole(A_TENOR, 'librarian', {
            production: ORG_A_PRODUCTIONS.winter,
          }),
        ],
        [
          'role_assignment_scope_check',
          insertRole(A_TENOR, 'org_admin', { group: G.sopranos }),
        ],
        [
          'role_assignment_scope_check',
          insertRole(A_TENOR, 'member', { group: G.sopranos }),
        ],
        [
          'role_assignment_scope_check',
          insertRole(A_TENOR, 'production_manager', {
            group: G.sopranos,
            production: ORG_A_PRODUCTIONS.winter,
          }),
        ],
      ];
      for (const [constraint, [text, params]] of cases) {
        expect(await errorOf(app, ORG_A, text, params), constraint).toEqual(
          expect.objectContaining({ code: CHECK_VIOLATION, constraint }),
        );
      }
      for (const [text, params] of [
        insertGroup('expression', PLACEHOLDER_EXPRESSION),
        insertRole(A_TENOR, 'librarian', { group: G.expression }),
        insertRole(A_TENOR, 'production_manager', {
          production: ORG_A_PRODUCTIONS.gig,
        }),
      ]) {
        expect(await errorOf(app, ORG_A, text, params)).toBeUndefined();
      }
    },
  );
});

describeNoOverlap('group_membership', {
  table: 'group_membership',
  setup: (migrator) => seedTaxonomy(migrator),
  // "Social emails" has no fixture memberships for these people.
  keys: [
    { group_id: G.socialEmails, org_person_id: A_LIN },
    { group_id: G.socialEmails, org_person_id: A_TENOR },
  ],
  otherOrgKey: { group_id: ORG_B_GROUPS.socialEmails, org_person_id: B_LIN },
  async insert(app, row) {
    await drizzle({ client: app })
      .insert(schema.groupMembership)
      .values({
        orgId: row.orgId,
        id: row.id,
        groupId: row.key['group_id'] as string,
        orgPersonId: row.key['org_person_id'] as string,
        validDuring: row.validDuring,
      });
  },
});

describeNoOverlap('position_holder', {
  table: 'position_holder',
  setup: (migrator) => seedTaxonomy(migrator),
  // "Section Coordinator" has no fixture holders but the bass.
  keys: [
    { position_id: P.sectionCoordinator, org_person_id: A_LIN },
    { position_id: P.sectionCoordinator, org_person_id: A_ALTO },
  ],
  otherOrgKey: {
    position_id: ORG_B_POSITIONS.sectionCoordinator,
    org_person_id: B_LIN,
  },
  async insert(app, row) {
    await drizzle({ client: app })
      .insert(schema.positionHolder)
      .values({
        orgId: row.orgId,
        id: row.id,
        positionId: row.key['position_id'] as string,
        orgPersonId: row.key['org_person_id'] as string,
        validDuring: row.validDuring,
      });
  },
});

describeNoOverlap('role_assignment', {
  table: 'role_assignment',
  setup: (migrator) => seedTaxonomy(migrator),
  // No fixture librarians or membership coordinators.
  keys: [
    { org_person_id: A_ALTO, role: 'librarian' },
    { org_person_id: A_ALTO, role: 'membership_coordinator' },
  ],
  otherOrgKey: { org_person_id: B_SOPRANO, role: 'librarian' },
  async insert(app, row) {
    await drizzle({ client: app })
      .insert(schema.roleAssignment)
      .values({
        orgId: row.orgId,
        id: row.id,
        orgPersonId: row.key['org_person_id'] as string,
        role: row.key['role'] as string,
        validDuring: row.validDuring,
      });
  },
});

describe('invariant 3: role assignments', () => {
  dbTest(
    'two concurrent section-leader grants for one person and group: the second fails with 23P01',
    async ({ freshDb }) => {
      await seeded(freshDb);
      const [first, second] = [await freshDb.app(), await freshDb.app()];
      const grant = (client: Client, id: string) =>
        client.query(
          `insert into role_assignment (org_id, id, org_person_id, role, scope_group_id, valid_during)
           values ($1, $2, $3, 'section_leader', $4, $5::tstzrange)`,
          [ORG_A, id, A_ALTO, G.board, OPEN],
        );
      await begin(first, ORG_A);
      await begin(second, ORG_A);
      await grant(first, NEW_ID);
      // Blocks on the first transaction's uncommitted row, then conflicts once it commits.
      const pending = grant(
        second,
        '01920000-0000-7000-8000-000000000ef2',
      ).then(
        () => undefined,
        (error: unknown) => error as { code?: string },
      );
      await first.query('commit');
      expect((await pending)?.code).toBe(EXCLUSION_VIOLATION);
      await second.query('rollback');
    },
  );

  dbTest(
    'one person may lead two groups at once, and be section_leader and librarian at once',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asApp(app, ORG_A, async () => {
        let n = 0;
        for (const [role, group] of [
          ['section_leader', G.board],
          ['section_leader', G.socialEmails],
          ['librarian', G.board],
          ['librarian', null],
        ] as const) {
          n += 1;
          await app.query(
            `insert into role_assignment (org_id, id, org_person_id, role, scope_group_id, valid_during)
             values ($1, $2, $3, $4, $5, $6::tstzrange)`,
            [
              ORG_A,
              `01920000-0000-7000-8000-000000000ee${String(n)}`,
              A_ALTO,
              role,
              group,
              OPEN,
            ],
          );
        }
      });
    },
  );
});

describe('the read shape for #38 and #118', () => {
  const PAST = Temporal.Instant.from('2025-12-01T00:00:00Z');
  const LATER = Temporal.Instant.from('2027-10-01T00:00:00Z');

  dbTest(
    'activeAt() on each fact table returns the right people in 2025-26, now, and after the ranges end',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const at = (instant: Temporal.Instant) =>
        asApp(app, ORG_A, async (db) => {
          const people = async (
            table:
              | typeof schema.groupMembership
              | typeof schema.positionHolder
              | typeof schema.roleAssignment,
            where: SQL | undefined,
          ) =>
            (
              await db
                .select({ id: table.orgPersonId })
                .from(table)
                .where(and(where, activeAt(table.validDuring, instant)))
            )
              .map((r) => r.id)
              .sort();
          return {
            chorusEmails: await people(
              schema.groupMembership,
              eq(schema.groupMembership.groupId, G.chorusEmails),
            ),
            board: await people(
              schema.groupMembership,
              eq(schema.groupMembership.groupId, G.board),
            ),
            sectionLeaders: await people(
              schema.positionHolder,
              eq(schema.positionHolder.positionId, P.sectionLeader),
            ),
            president: await people(
              schema.positionHolder,
              eq(schema.positionHolder.positionId, P.president),
            ),
            admins: await people(
              schema.roleAssignment,
              eq(schema.roleAssignment.role, 'org_admin'),
            ),
            productionManagers: await people(
              schema.roleAssignment,
              eq(schema.roleAssignment.role, 'production_manager'),
            ),
          };
        });
      const sorted = (...ids: string[]) => ids.sort();
      expect(await at(PAST)).toEqual({
        chorusEmails: sorted(A_LIN, A_ALTO),
        board: [],
        sectionLeaders: sorted(A_LIN, A_TENOR),
        president: [A_BASS],
        admins: [A_LIN],
        productionManagers: [],
      });
      expect(await at(SYNTHETIC_NOW)).toEqual({
        chorusEmails: sorted(A_LIN, A_ALTO, A_TENOR, A_BASS),
        board: sorted(A_LIN, A_BASS),
        sectionLeaders: sorted(A_ALTO, A_TENOR),
        president: [A_BASS],
        admins: [A_LIN],
        productionManagers: [A_TENOR],
      });
      expect(await at(LATER)).toEqual({
        chorusEmails: [],
        board: sorted(A_LIN, A_BASS),
        sectionLeaders: [],
        president: [A_BASS],
        admins: [A_LIN],
        productionManagers: [A_TENOR],
      });
    },
  );
});

describe('seedTaxonomy()', () => {
  dbTest('is idempotent, and writes what it exports', async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedTaxonomy(migrator);
    await seedTaxonomy(migrator);
    const db = drizzle({ client: migrator, schema });
    for (const orgId of [ORG_A, ORG_B]) {
      const own = <R extends { orgId: string; id: string }>(
        rows: readonly R[],
      ) =>
        rows
          .filter((row) => row.orgId === orgId)
          .sort((a, b) => (a.id < b.id ? -1 : 1));
      const read = await asTenant(migrator, orgId, async () => ({
        groups: await db
          .select()
          .from(schema.personGroup)
          .orderBy(schema.personGroup.id),
        memberships: await db
          .select()
          .from(schema.groupMembership)
          .orderBy(schema.groupMembership.id),
        positions: await db
          .select()
          .from(schema.position)
          .orderBy(schema.position.id),
        holders: await db
          .select()
          .from(schema.positionHolder)
          .orderBy(schema.positionHolder.id),
        roles: await db
          .select({
            orgId: schema.roleAssignment.orgId,
            id: schema.roleAssignment.id,
            orgPersonId: schema.roleAssignment.orgPersonId,
            role: schema.roleAssignment.role,
            scopeGroupId: schema.roleAssignment.scopeGroupId,
            productionId: schema.roleAssignment.productionId,
            validDuring: schema.roleAssignment.validDuring,
          })
          .from(schema.roleAssignment)
          .orderBy(schema.roleAssignment.id),
      }));
      expect(read.groups).toEqual(own(SYNTHETIC_GROUPS));
      expect(read.memberships).toEqual(own(SYNTHETIC_GROUP_MEMBERSHIPS));
      expect(read.positions).toEqual(own(SYNTHETIC_POSITIONS));
      expect(read.holders).toEqual(own(SYNTHETIC_POSITION_HOLDERS));
      expect(read.roles).toEqual(own(SYNTHETIC_ROLE_ASSIGNMENTS));
    }
  });

  test("the season-ranged facts are where seasonRange() puts org A's seasons", () => {
    const range = seasonRange(
      {
        startsOn: Temporal.PlainDate.from('2025-09-01'),
        endsOn: Temporal.PlainDate.from('2026-08-31'),
      },
      'America/New_York',
    );
    expect(range.from.equals(ORG_A_SEASON_STARTS['2025-26'])).toBe(true);
    expect(range.to.equals(ORG_A_SEASON_STARTS['2026-27'])).toBe(true);
    const leaders2025 = SYNTHETIC_POSITION_HOLDERS.filter(
      (h) =>
        h.positionId === P.sectionLeader &&
        h.validDuring.from.equals(range.from),
    );
    expect(leaders2025.every((h) => h.validDuring.to?.equals(range.to))).toBe(
      true,
    );
    expect(leaders2025).toHaveLength(2);
  });
});
