// Structure (#31): the tables' isolation and constraints, invariant 1's composite foreign keys,
// invariant 45 (same ensemble, no cycles), invariants 3 and 42 for section_assignment, invariant 13
// (seasons don't overlap), the SQL builders, and `seedStructure()`.
import { Temporal } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkTimeRangeCoverage,
  ROLES,
  schema,
  seasonContaining,
  sectionSubtree,
  setSessionContext,
} from '@tactus/db';
import { seasonRange } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_PEOPLE,
  ORG_A_SEASON_STARTS,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B,
  ORG_B_ENSEMBLES,
  ORG_B_PEOPLE,
  ORG_B_SEASON_STARTS,
  ORG_B_SECTIONS,
  seedStructure,
  SYNTHETIC_ACTOR,
  SYNTHETIC_ENSEMBLES,
  SYNTHETIC_NOW,
  SYNTHETIC_ORGS,
  SYNTHETIC_REQUEST_ID,
  SYNTHETIC_SEASONS,
  SYNTHETIC_SECTION_ASSIGNMENTS,
  SYNTHETIC_SECTIONS,
} from './fixtures/index.ts';
import { dbTest, describeNoOverlap, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const EXCLUSION_VIOLATION = '23P01';
const RAISE_EXCEPTION = 'P0001';
const CYCLE_MESSAGE = 'tactus_section: hierarchy cycle';

const STRUCTURE_TABLES = [
  'ensemble',
  'section',
  'section_assignment',
  'season',
] as const;

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const B_SOPRANO = ORG_B_PEOPLE[1]?.id ?? '';
const NEW_ID = '01920000-0000-7000-8000-0000000006f1';
const NEW_ID_2 = '01920000-0000-7000-8000-0000000006f2';
const NEW_ID_3 = '01920000-0000-7000-8000-0000000006f3';
const S = ORG_A_SECTIONS;

async function seeded(freshDb: FreshDb, options?: { assignments?: boolean }) {
  const migrator = await freshDb.migrator();
  await seedStructure(migrator, options);
  return { migrator, app: await freshDb.app() };
}

/** Runs `fn` as the app in a transaction with `orgId` as the tenant, then rolls back. */
async function asApp<T>(
  app: Client,
  orgId: string,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
): Promise<T> {
  await app.query('begin');
  try {
    await setSessionContext(app, {
      orgId,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    });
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
): Promise<{ code?: string; message?: string; detail?: string } | undefined> {
  return asApp(app, orgId, () =>
    app.query(text, params).then(
      () => undefined,
      (error: unknown) =>
        error as { code?: string; message?: string; detail?: string },
    ),
  );
}

const insertSection = (
  orgId: string,
  id: string,
  ensembleId: string,
  parentId: string | null = null,
  color = '#123456',
) =>
  [
    `insert into section (org_id, id, ensemble_id, name, color, sort_order, parent_section_id)
     values ($1, $2::uuid, $3, $2::text, $4, 1, $5)`,
    [orgId, id, ensembleId, color, parentId],
  ] as [string, unknown[]];

const insertAssignment = (
  orgId: string,
  id: string,
  orgPersonId: string,
  ensembleId: string,
  sectionId: string,
  range = '[2027-01-01 00:00:00+00,)',
) =>
  [
    `insert into section_assignment (org_id, id, org_person_id, ensemble_id, section_id, valid_during)
     values ($1, $2, $3, $4, $5, $6::tstzrange)`,
    [orgId, id, orgPersonId, ensembleId, sectionId, range],
  ] as [string, unknown[]];

const insertSeason = (
  orgId: string,
  id: string,
  startsOn: string,
  endsOn: string,
) =>
  [
    `insert into season (org_id, id, name, starts_on, ends_on) values ($1, $2::uuid, $2::text, $3, $4)`,
    [orgId, id, startsOn, endsOn],
  ] as [string, unknown[]];

const setParent = (id: string, parentId: string | null) =>
  [
    'update section set parent_section_id = $2 where id = $1',
    [id, parentId],
  ] as [string, unknown[]];

describe('the structure tables', () => {
  dbTest(
    'are forced, audited, and covered on the migrated template; section_assignment has the fact recipe',
    async ({ db }) => {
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
        [[...STRUCTURE_TABLES]],
      );
      expect(rows).toEqual([
        {
          table: 'ensemble',
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
        },
        {
          table: 'season',
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
        },
        {
          table: 'section',
          forced: true,
          triggers: ['audit', 'audit_no_truncate', 'section_no_cycle'],
        },
        {
          table: 'section_assignment',
          forced: true,
          triggers: ['audit', 'audit_no_truncate', 'fact_guard'],
        },
      ]);
    },
  );

  dbTest(
    "with org A's tenant set, select * returns only org A's rows",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const table of STRUCTURE_TABLES) {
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
      const cases: [string, readonly [string, readonly unknown[]]][] = [
        [
          "a section in org B's ensemble",
          insertSection(ORG_A, NEW_ID, ORG_B_ENSEMBLES.chorus),
        ],
        [
          "an assignment for org B's person",
          insertAssignment(
            ORG_A,
            NEW_ID,
            B_SOPRANO,
            ORG_A_ENSEMBLES.chorus,
            S.s1,
          ),
        ],
        [
          "an assignment to org B's section",
          insertAssignment(
            ORG_A,
            NEW_ID,
            A_TENOR,
            ORG_A_ENSEMBLES.chamber,
            ORG_B_SECTIONS.s1,
          ),
        ],
      ];
      for (const [label, [text, params]] of cases) {
        expect(
          (await errorOf(app, ORG_A, text, [...params]))?.code,
          label,
        ).toBe(FOREIGN_KEY_VIOLATION);
      }
    },
  );

  dbTest(
    'the check constraints: lower-case hex colors, no self-parent, ends_on >= starts_on',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const [text, params] of [
        insertSection(ORG_A, NEW_ID, ORG_A_ENSEMBLES.chorus, null, '#ABCDEF'),
        insertSection(ORG_A, NEW_ID, ORG_A_ENSEMBLES.chorus, null, 'red'),
        setParent(S.s1, S.s1),
        insertSection(ORG_A, NEW_ID, ORG_A_ENSEMBLES.chorus, NEW_ID),
        insertSeason(ORG_A, NEW_ID, '2030-09-01', '2030-08-31'),
      ]) {
        expect((await errorOf(app, ORG_A, text, [...params]))?.code).toBe(
          CHECK_VIOLATION,
        );
      }
      const [text, params] = insertSeason(
        ORG_A,
        NEW_ID,
        '2030-09-01',
        '2030-09-01',
      );
      expect(await errorOf(app, ORG_A, text, [...params])).toBeUndefined();
    },
  );

  dbTest(
    'names are unique per org (ensembles, seasons) and per ensemble (sections)',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const [text, params] of [
        [
          'insert into ensemble (org_id, id, name) values ($1, $2, $3)',
          [ORG_A, NEW_ID, 'Synthetic Chamber'],
        ],
        [
          `insert into season (org_id, id, name, starts_on, ends_on)
           values ($1, $2, '2025-26', '2030-09-01', '2031-08-31')`,
          [ORG_A, NEW_ID],
        ],
        [
          `insert into section (org_id, id, ensemble_id, name, color, sort_order)
           values ($1, $2, $3, 'Soprano', '#123456', 9)`,
          [ORG_A, NEW_ID, ORG_A_ENSEMBLES.chorus],
        ],
      ] as const) {
        expect((await errorOf(app, ORG_A, text, [...params]))?.code).toBe(
          UNIQUE_VIOLATION,
        );
      }
      // The same section name in another ensemble is fine.
      expect(
        await errorOf(
          app,
          ORG_A,
          `insert into section (org_id, id, ensemble_id, name, color, sort_order)
           values ($1, $2, $3, 'Soprano', '#123456', 9)`,
          [ORG_A, NEW_ID, ORG_A_ENSEMBLES.chamber],
        ),
      ).toBeUndefined();
    },
  );

  dbTest(
    'at most one default ensemble per org: a second default fails with 23505',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const insert = (isDefault: boolean) =>
        errorOf(
          app,
          ORG_A,
          'insert into ensemble (org_id, id, name, is_default) values ($1, $2, $3, $4)',
          [ORG_A, NEW_ID, 'Synthetic Youth', isDefault],
        );
      expect((await insert(true))?.code).toBe(UNIQUE_VIOLATION);
      expect(await insert(false)).toBeUndefined();
    },
  );
});

describe('invariant 45: same ensemble, and no cycles in the section hierarchy', () => {
  dbTest(
    'a parent in another ensemble of the same org fails with 23503',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const [text, params] of [
        insertSection(ORG_A, NEW_ID, ORG_A_ENSEMBLES.chamber, S.soprano),
        setParent(S.upper, S.soprano),
      ]) {
        expect((await errorOf(app, ORG_A, text, [...params]))?.code).toBe(
          FOREIGN_KEY_VIOLATION,
        );
      }
    },
  );

  dbTest(
    "an assignment whose section isn't in its ensemble fails with 23503",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const [text, params] = insertAssignment(
        ORG_A,
        NEW_ID,
        A_TENOR,
        ORG_A_ENSEMBLES.chamber,
        S.s1,
      );
      expect((await errorOf(app, ORG_A, text, [...params]))?.code).toBe(
        FOREIGN_KEY_VIOLATION,
      );
    },
  );

  dbTest(
    'two- and three-step cycles fail with P0001 and a literal message; the hierarchy is unchanged',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const parentOf = (id: string) =>
        asApp(app, ORG_A, async () => {
          const { rows } = await app.query<{ parent: string | null }>(
            'select parent_section_id as parent from section where id = $1',
            [id],
          );
          return rows[0]?.parent;
        });
      // Two steps: S1 is under Soprano, so Soprano can't go under S1.
      // Three steps: a grandchild under S1, then Soprano under it.
      const cycles: [string, string[][]][] = [
        ['two steps', [[S.soprano, S.s1]]],
        [
          'three steps',
          [
            ['insert', NEW_ID, S.s1],
            [S.soprano, NEW_ID],
          ],
        ],
        [
          'a top-level move',
          [
            [S.upper, S.lower],
            [S.lower, S.upper],
          ],
        ],
      ];
      for (const [label, steps] of cycles) {
        const error = await asApp(app, ORG_A, async () => {
          for (const step of steps.slice(0, -1)) {
            const [text, params] =
              step[0] === 'insert'
                ? insertSection(
                    ORG_A,
                    step[1] ?? '',
                    ORG_A_ENSEMBLES.chorus,
                    step[2],
                  )
                : setParent(step[0] ?? '', step[1] ?? null);
            await app.query(text, [...params]);
          }
          const last = steps.at(-1) ?? [];
          const [text, params] = setParent(last[0] ?? '', last[1] ?? null);
          return app.query(text, [...params]).then(
            () => undefined,
            (e: unknown) => e as Record<string, unknown>,
          );
        });
        expect(error, label).toMatchObject({
          code: RAISE_EXCEPTION,
          message: CYCLE_MESSAGE,
        });
        // No values anywhere in the error.
        const text = JSON.stringify({
          message: error?.['message'],
          detail: error?.['detail'],
          hint: error?.['hint'],
          where: error?.['where'],
        });
        for (const id of [S.soprano, S.s1, S.upper, S.lower, NEW_ID]) {
          expect(text).not.toContain(id);
        }
      }
      expect(await parentOf(S.soprano)).toBeNull();
      expect(await parentOf(S.upper)).toBeNull();
      expect(await parentOf(S.s1)).toBe(S.soprano);
    },
  );

  dbTest(
    'moving a section elsewhere in its tree, or to the top level, is fine',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const [id, parent] of [
        [S.s2, S.s1],
        [S.s1, null],
        [S.upper, S.lower],
      ] as const) {
        const [text, params] = setParent(id, parent);
        expect(await errorOf(app, ORG_A, text, [...params])).toBeUndefined();
      }
    },
  );

  dbTest(
    'two concurrent re-parentings (A under B, B under A) on separate connections cannot both commit',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      const [first, second] = [await freshDb.app(), await freshDb.app()];
      const begin = async (client: Client) => {
        await client.query('begin');
        await setSessionContext(client, {
          orgId: ORG_A,
          actor: { kind: 'person', id: SYNTHETIC_ACTOR },
          requestId: SYNTHETIC_REQUEST_ID,
          now: SYNTHETIC_NOW,
        });
      };
      await begin(first);
      await begin(second);
      await first.query(...setParent(S.upper, S.lower));
      // Blocks on the ensemble lock until the first commits, then sees its change.
      const blocked = second.query(...setParent(S.lower, S.upper)).then(
        () => undefined,
        (e: unknown) => e,
      );
      const waiting = async () => {
        const { rows } = await migrator.query<{ n: number }>(
          'select count(*)::int as n from pg_locks where not granted',
        );
        return rows[0]?.n ?? 0;
      };
      for (let i = 0; i < 100 && (await waiting()) === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await waiting()).toBeGreaterThan(0);
      await first.query('commit');
      const error = await blocked;
      expect(error).toMatchObject({
        code: RAISE_EXCEPTION,
        message: CYCLE_MESSAGE,
      });
      await second.query('rollback');
      const parents = await asTenant(migrator, ORG_A, async () => {
        const { rows: sections } = await migrator.query<{
          id: string;
          parent: string | null;
        }>(
          'select id, parent_section_id as parent from section where id = any($1::uuid[]) order by id',
          [[S.upper, S.lower]],
        );
        return sections;
      });
      expect(parents).toEqual([
        { id: S.upper, parent: S.lower },
        { id: S.lower, parent: null },
      ]);
    },
  );

  dbTest(
    'tactus_section_no_cycle() is SECURITY INVOKER with a pinned search_path, and nobody can execute it',
    async ({ db }) => {
      const { rows } = await db.query<{
        definer: boolean;
        config: string[] | null;
        public_execute: boolean;
        app_execute: boolean;
      }>(
        `select p.prosecdef as definer, p.proconfig as config,
           exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute,
           has_function_privilege($1, p.oid, 'EXECUTE') as app_execute
         from pg_proc p where p.oid = to_regprocedure('public.tactus_section_no_cycle()')`,
        [ROLES.app],
      );
      expect(rows).toEqual([
        {
          definer: false,
          config: ['search_path=""'],
          public_execute: false,
          app_execute: false,
        },
      ]);
    },
  );
});

describe('sectionSubtree()', () => {
  const subtree = (app: Client, root: string) =>
    asApp(app, ORG_A, async (db) => {
      const rows = await db.execute<{ id: string }>(
        sql`select id from ${sectionSubtree(root)} as sub order by id`,
      );
      return rows.rows.map((row) => row.id);
    });

  dbTest(
    'returns the section and everything under it, retired ones included',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(await subtree(app, S.soprano)).toEqual(
        [S.soprano, S.s1, S.s2, S.s3].sort(),
      );
      expect(await subtree(app, S.s1)).toEqual([S.s1]);
      expect(await subtree(app, S.upper)).toEqual([S.upper]);
      // Another org's section isn't visible.
      expect(await subtree(app, ORG_B_SECTIONS.soprano)).toEqual([]);
    },
  );

  dbTest('returns every level of a deeper tree', async ({ freshDb }) => {
    const { app, migrator } = await seeded(freshDb);
    await asTenant(migrator, ORG_A, async () => {
      await migrator.query(
        ...insertSection(ORG_A, NEW_ID, ORG_A_ENSEMBLES.chorus, S.s1),
      );
      await migrator.query(
        ...insertSection(ORG_A, NEW_ID_2, ORG_A_ENSEMBLES.chorus, NEW_ID),
      );
    });
    expect(await subtree(app, S.soprano)).toEqual(
      [S.soprano, S.s1, S.s2, S.s3, NEW_ID, NEW_ID_2].sort(),
    );
    expect(await subtree(app, S.s1)).toEqual([S.s1, NEW_ID, NEW_ID_2].sort());
  });

  dbTest(
    "takes a column expression: the sections whose subtree holds S1, and who's in Soprano",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asApp(app, ORG_A, async (db) => {
        const ancestors = await db
          .select({ id: schema.section.id })
          .from(schema.section)
          .where(sql`${S.s1}::uuid in ${sectionSubtree(schema.section.id)}`)
          .orderBy(schema.section.id);
        expect(ancestors.map((r) => r.id)).toEqual([S.soprano, S.s1]);
        const sopranos = await db
          .select({ person: schema.sectionAssignment.orgPersonId })
          .from(schema.sectionAssignment)
          .where(
            sql`${schema.sectionAssignment.sectionId} in ${sectionSubtree(S.soprano)}`,
          );
        expect(sopranos.map((r) => r.person)).toEqual([A_LIN, A_LIN]);
      });
    },
  );
});

describeNoOverlap('section_assignment', {
  table: 'section_assignment',
  async setup(migrator) {
    await seedStructure(migrator, { assignments: false });
  },
  keys: [
    { org_person_id: A_ALTO, ensemble_id: ORG_A_ENSEMBLES.chorus },
    { org_person_id: A_TENOR, ensemble_id: ORG_A_ENSEMBLES.chorus },
  ],
  otherOrgKey: {
    org_person_id: B_SOPRANO,
    ensemble_id: ORG_B_ENSEMBLES.chorus,
  },
  async insert(app, row) {
    await drizzle({ client: app })
      .insert(schema.sectionAssignment)
      .values({
        orgId: row.orgId,
        id: row.id,
        orgPersonId: row.key['org_person_id'] as string,
        ensembleId: row.key['ensemble_id'] as string,
        sectionId: row.orgId === ORG_A ? S.s1 : ORG_B_SECTIONS.s1,
        validDuring: row.validDuring,
      });
  },
  otherColumn: { name: 'section_id', value: S.s2 },
});

describe('section assignments', () => {
  dbTest(
    'overlap for one (person, ensemble) fails with 23P01; adjacent ranges and other ensembles succeed',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const insert = (
        id: string,
        ensembleId: string,
        sectionId: string,
        range: string,
      ) => {
        const [text, params] = insertAssignment(
          ORG_A,
          id,
          A_BASS,
          ensembleId,
          sectionId,
          range,
        );
        return errorOf(app, ORG_A, text, [...params]);
      };
      // The seeds hold Bass from 2025-09-01 onward.
      expect(
        (
          await insert(
            NEW_ID,
            ORG_A_ENSEMBLES.chorus,
            S.b1,
            '[2026-01-01 00:00:00+00,2026-02-01 00:00:00+00)',
          )
        )?.code,
      ).toBe(EXCLUSION_VIOLATION);
      expect(
        await insert(
          NEW_ID,
          ORG_A_ENSEMBLES.chamber,
          S.lower,
          '[2026-01-01 00:00:00+00,)',
        ),
      ).toBeUndefined();
      expect(
        await insert(
          NEW_ID,
          ORG_A_ENSEMBLES.chorus,
          S.b1,
          '[2025-08-01 00:00:00+00,2025-09-01 04:00:00+00)',
        ),
      ).toBeUndefined();
    },
  );
});

describe('invariant 13: seasons', () => {
  dbTest(
    'an overlapping season fails with 23P01, including one inside another and one sharing a boundary day',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const [startsOn, endsOn] of [
        ['2026-01-01', '2026-03-31'],
        ['2026-08-31', '2026-09-30'],
        ['2027-08-31', '2028-08-31'],
        ['2024-09-01', '2025-09-01'],
        ['2024-01-01', '2030-01-01'],
      ] as const) {
        const [text, params] = insertSeason(ORG_A, NEW_ID, startsOn, endsOn);
        const error = await errorOf(app, ORG_A, text, [...params]);
        expect(error, `${startsOn}..${endsOn}`).toMatchObject({
          code: EXCLUSION_VIOLATION,
        });
        expect(error?.message).toContain('season_no_overlap');
      }
    },
  );

  dbTest(
    "adjacent seasons succeed, and orgs never conflict (both orgs' seeds share dates)",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const [text, params] = insertSeason(
        ORG_A,
        NEW_ID,
        '2027-09-01',
        '2028-08-31',
      );
      expect(await errorOf(app, ORG_A, text, [...params])).toBeUndefined();
      const [before, beforeParams] = insertSeason(
        ORG_A,
        NEW_ID_3,
        '2024-09-01',
        '2025-08-31',
      );
      expect(
        await errorOf(app, ORG_A, before, [...beforeParams]),
      ).toBeUndefined();
      expect(
        SYNTHETIC_SEASONS.filter((s) => s.orgId === ORG_B).map((s) =>
          s.startsOn.toString(),
        ),
      ).toEqual(
        SYNTHETIC_SEASONS.filter((s) => s.orgId === ORG_A).map((s) =>
          s.startsOn.toString(),
        ),
      );
    },
  );

  dbTest(
    'seasonContaining() returns the season for its first, last, and a middle day, and nothing in a gap',
    async ({ freshDb }) => {
      const { app, migrator } = await seeded(freshDb);
      // A gap: a season starting a week after 2026-27 ends.
      await asTenant(migrator, ORG_A, () =>
        migrator.query(
          ...insertSeason(ORG_A, NEW_ID, '2027-09-08', '2028-08-31'),
        ),
      );
      const containing = (date: string) =>
        asApp(app, ORG_A, async (db) => {
          const { rows } = await db.execute<{ id: string }>(
            sql`select id from ${seasonContaining(Temporal.PlainDate.from(date))} as s`,
          );
          return rows.map((row) => row.id);
        });
      const y2026 = ORG_A_SEASONS['2026-27'];
      expect(await containing('2026-09-01')).toEqual([y2026]);
      expect(await containing('2027-01-15')).toEqual([y2026]);
      expect(await containing('2027-08-31')).toEqual([y2026]);
      expect(await containing('2026-08-31')).toEqual([
        ORG_A_SEASONS['2025-26'],
      ]);
      expect(await containing('2027-09-01')).toEqual([]);
      expect(await containing('2027-09-08')).toEqual([NEW_ID]);
      // An SQL expression works too.
      await asApp(app, ORG_A, async (db) => {
        const { rows } = await db.execute<{ id: string }>(
          sql`select id from ${seasonContaining(sql`'2027-08-31'::date`)} as s`,
        );
        expect(rows).toEqual([{ id: y2026 }]);
      });
    },
  );
});

describe('seedStructure()', () => {
  dbTest('is idempotent, and writes what it exports', async ({ freshDb }) => {
    const { migrator } = await seeded(freshDb);
    await seedStructure(migrator);
    const read = drizzle({ client: migrator, schema });
    for (const orgId of [ORG_A, ORG_B]) {
      const own = <T extends { orgId: string }>(rows: readonly T[]) =>
        rows.filter((row) => row.orgId === orgId);
      const byId = <T extends { id: string }>(rows: readonly T[]) =>
        [...rows].sort((a, b) => a.id.localeCompare(b.id));
      await asTenant(migrator, orgId, async () => {
        expect(await read.select().from(schema.ensemble)).toEqual(
          byId(own(SYNTHETIC_ENSEMBLES)),
        );
        expect(byId(await read.select().from(schema.section))).toEqual(
          byId(own(SYNTHETIC_SECTIONS)),
        );
        expect(byId(await read.select().from(schema.season))).toEqual(
          byId(own(SYNTHETIC_SEASONS)),
        );
        expect(
          byId(await read.select().from(schema.sectionAssignment)),
        ).toEqual(byId(own(SYNTHETIC_SECTION_ASSIGNMENTS)));
      });
    }
  });

  test("the assignments start where seasonRange() puts each org's seasons", () => {
    for (const [orgId, starts] of [
      [ORG_A, ORG_A_SEASON_STARTS],
      [ORG_B, ORG_B_SEASON_STARTS],
    ] as const) {
      const timeZone =
        SYNTHETIC_ORGS.find((o) => o.id === orgId)?.timeZone ?? '';
      const [y2025, y2026] = SYNTHETIC_SEASONS.filter(
        (s) => s.orgId === orgId,
      ).map((s) => seasonRange(s, timeZone));
      expect(y2025?.from.equals(starts['2025-26'])).toBe(true);
      expect(y2026?.from.equals(starts['2026-27'])).toBe(true);
      expect(y2026?.to.equals(starts['2027-28'])).toBe(true);
    }
    expect(
      SYNTHETIC_SECTIONS.filter((s) => s.retiredAt !== null).map((s) => s.id),
    ).toEqual([S.s3]);
    expect(
      SYNTHETIC_SECTION_ASSIGNMENTS.filter((a) => a.orgPersonId === A_LIN),
    ).toHaveLength(2);
  });
});
