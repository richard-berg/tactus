// Auditions (#36): the tables' coverage, isolation, and constraints, invariant 1's composite foreign
// keys, one audition per (person, ensemble, season), the same-ensemble voice part, the category list,
// `auditionStages()`, and `seedAuditions()`.
import {
  auditionStages,
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  schema,
  sensitiveColumns,
  setSessionContext,
} from '@tactus/db';
import { AUDITION_CATEGORIES } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_A_APPLICANT,
  ORG_A_AUDITION_STAGES,
  ORG_A_AUDITIONS,
  ORG_A_ENSEMBLES,
  ORG_A_PEOPLE,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B,
  ORG_B_AUDITION_STAGES,
  ORG_B_ENSEMBLES,
  ORG_B_PEOPLE,
  ORG_B_SEASONS,
  ORG_B_SECTIONS,
  seedAuditions,
  SYNTHETIC_ACTOR,
  SYNTHETIC_AUDITION_STAGES,
  SYNTHETIC_AUDITIONS,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

const AUDITION_TABLES = ['audition', 'audition_stage_def'] as const;
const [A_LIN] = ORG_A_PEOPLE.map((p) => p.id) as [string];
const B_SOPRANO = ORG_B_PEOPLE[1]?.id ?? '';
const NEW_ID = '01920000-0000-7000-8000-0000000024f1';
const S = ORG_A_AUDITION_STAGES;
const SEASON = ORG_A_SEASONS['2026-27'];

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedAuditions(migrator);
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

type PgError = { code?: string; constraint?: string };

/** Runs `text` as the app in a rolled-back transaction and returns its error, if any. */
async function errorOf(
  app: Client,
  orgId: string,
  text: string,
  params: unknown[] = [],
): Promise<PgError | undefined> {
  return asApp(app, orgId, () =>
    app.query(text, params).then(
      () => undefined,
      (error: unknown) => error as PgError,
    ),
  );
}

const insertAudition = (
  orgId: string,
  fields: {
    orgPersonId: string;
    ensembleId: string;
    seasonId: string;
    stageId: string;
    sectionId?: string;
  },
): [string, unknown[]] => [
  `insert into audition (org_id, id, org_person_id, ensemble_id, season_id, audition_stage_def_id, section_id)
   values ($1, $2, $3, $4, $5, $6, $7)`,
  [
    orgId,
    NEW_ID,
    fields.orgPersonId,
    fields.ensembleId,
    fields.seasonId,
    fields.stageId,
    fields.sectionId ?? null,
  ],
];

/** Lin (a member, not yet auditioning) in org A's chorus for 2026-27, at Inquiry. */
const LIN = {
  orgPersonId: A_LIN,
  ensembleId: ORG_A_ENSEMBLES.chorus,
  seasonId: SEASON,
  stageId: S.inquiry,
};

const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

describe('the audition tables', () => {
  dbTest(
    'conform to the schema conventions, and are forced, audited, and covered on the migrated template',
    async ({ db }) => {
      expect(checkSchema(schema)).toEqual([]);
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(db)).toEqual([]);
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
        [[...AUDITION_TABLES]],
      );
      expect(rows).toEqual(
        AUDITION_TABLES.map((table) => ({
          table,
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
        })),
      );
    },
  );

  test('audition_notes is the only sensitive column, and the stage, voice part, and dates are directory', () => {
    expect(
      sensitiveColumns(schema).filter((c) => c.table.startsWith('audition')),
    ).toEqual([
      { table: 'audition', key: 'auditionNotes', name: 'audition_notes' },
    ]);
  });

  dbTest(
    "with org A's tenant set, select * returns only org A's rows",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const table of AUDITION_TABLES) {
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
      const cases: [string, Partial<typeof LIN> & { sectionId?: string }][] = [
        ["org B's person", { orgPersonId: B_SOPRANO }],
        ["org B's ensemble", { ensembleId: ORG_B_ENSEMBLES.chorus }],
        ["org B's season", { seasonId: ORG_B_SEASONS['2026-27'] }],
        ["org B's stage", { stageId: ORG_B_AUDITION_STAGES.inquiry }],
        ["org B's section", { sectionId: ORG_B_SECTIONS.s1 }],
      ];
      for (const [label, fields] of cases) {
        const [text, params] = insertAudition(ORG_A, { ...LIN, ...fields });
        expect((await errorOf(app, ORG_A, text, params))?.code, label).toBe(
          FOREIGN_KEY_VIOLATION,
        );
      }
      // The same row with org A's references goes in.
      expect(
        await errorOf(app, ORG_A, ...insertAudition(ORG_A, LIN)),
      ).toBeUndefined();
    },
  );

  dbTest(
    'one audition per (person, ensemble, season): a second fails with 23505; another season succeeds',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const applicant = {
        ...LIN,
        orgPersonId: ORG_A_APPLICANT.id,
      };
      expect(
        await errorOf(app, ORG_A, ...insertAudition(ORG_A, applicant)),
      ).toEqual(
        expect.objectContaining({
          code: UNIQUE_VIOLATION,
          constraint: 'audition_key',
        }),
      );
      expect(
        await errorOf(
          app,
          ORG_A,
          ...insertAudition(ORG_A, {
            ...applicant,
            seasonId: ORG_A_SEASONS['2025-26'],
            ensembleId: ORG_A_ENSEMBLES.chamber,
          }),
        ),
      ).toBeUndefined();
    },
  );

  dbTest(
    "a voice part from another ensemble fails with 23503; one in the audition's ensemble succeeds",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(
        await errorOf(
          app,
          ORG_A,
          ...insertAudition(ORG_A, { ...LIN, sectionId: ORG_A_SECTIONS.upper }),
        ),
      ).toEqual(
        expect.objectContaining({
          code: FOREIGN_KEY_VIOLATION,
          constraint: 'audition_section_fkey',
        }),
      );
      expect(
        await errorOf(
          app,
          ORG_A,
          ...insertAudition(ORG_A, { ...LIN, sectionId: ORG_A_SECTIONS.s1 }),
        ),
      ).toBeUndefined();
    },
  );

  dbTest(
    'a bad category fails with 23514; the list check allows exactly AUDITION_CATEGORIES',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(
        await errorOf(
          app,
          ORG_A,
          `insert into audition_stage_def (org_id, id, name, sort_order, category)
           values ($1, $2, 'Membership Offered', 9, 'offered')`,
          [ORG_A, NEW_ID],
        ),
      ).toEqual(
        expect.objectContaining({
          code: CHECK_VIOLATION,
          constraint: 'audition_stage_def_category_check',
        }),
      );
      const definition = await asApp(app, ORG_A, async () => {
        const { rows } = await app.query<{ definition: string }>(
          `select pg_get_constraintdef(oid) as definition from pg_constraint
           where conname = 'audition_stage_def_category_check'`,
        );
        return rows[0]?.definition ?? '';
      });
      expect(listed(definition)).toEqual([...AUDITION_CATEGORIES]);
      expect(
        await errorOf(
          app,
          ORG_A,
          `insert into audition_stage_def (org_id, id, name, sort_order, category)
           values ($1, $2, 'Inquiry', 9, 'inquiry')`,
          [ORG_A, NEW_ID],
        ),
      ).toEqual(expect.objectContaining({ code: UNIQUE_VIOLATION }));
    },
  );

  dbTest(
    'seedAuditions() writes every fixture row, and is idempotent',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await seedAuditions(migrator);
      for (const orgId of [ORG_A, ORG_B]) {
        const counts = await asTenant(migrator, orgId, async () => {
          const { rows } = await migrator.query<{
            stages: number;
            auditions: number;
          }>(
            `select (select count(*)::int from audition_stage_def) as stages,
               (select count(*)::int from audition) as auditions`,
          );
          return rows[0];
        });
        expect(counts).toEqual({
          stages: SYNTHETIC_AUDITION_STAGES.filter((r) => r.orgId === orgId)
            .length,
          auditions: SYNTHETIC_AUDITIONS.filter((r) => r.orgId === orgId)
            .length,
        });
      }
    },
  );
});

describe('auditionStages()', () => {
  dbTest(
    "returns each audition's current category for the season only",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const read = (opts: Parameters<typeof auditionStages>[0]) =>
        asApp(app, ORG_A, async (db) => {
          const { rows } = await db.execute<{
            audition_id: string;
            season_id: string;
            category: string;
          }>(
            sql`select s.audition_id, s.season_id, s.category
                from ${auditionStages(opts)} s order by s.audition_id`,
          );
          return rows;
        });
      const current = await read({ seasonId: SEASON });
      expect(new Set(current.map((r) => r.season_id))).toEqual(
        new Set([SEASON]),
      );
      expect(current.map((r) => r.category).sort()).toEqual(
        [...AUDITION_CATEGORIES].sort(),
      );
      expect(current.map((r) => r.audition_id)).not.toContain(
        ORG_A_AUDITIONS.applicantChorusLastSeason,
      );
      expect(await read({ seasonId: ORG_A_SEASONS['2025-26'] })).toEqual([
        {
          audition_id: ORG_A_AUDITIONS.applicantChorusLastSeason,
          season_id: ORG_A_SEASONS['2025-26'],
          category: 'withdrawn',
        },
      ]);
      // The ensemble filter, and both filters as column expressions.
      expect(
        (
          await read({ seasonId: SEASON, ensembleId: ORG_A_ENSEMBLES.chamber })
        ).map((r) => r.category),
      ).toEqual(['auditioned', 'declined', 'withdrawn']);
      const viaColumns = await asApp(app, ORG_A, async (db) => {
        const { rows } = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from season se
              join lateral ${auditionStages({ seasonId: sql`se.id` })} s on true`,
        );
        return rows[0]?.n;
      });
      expect(viaColumns).toBe(
        SYNTHETIC_AUDITIONS.filter((r) => r.orgId === ORG_A).length,
      );
    },
  );

  test('its SQL never mentions audition_notes', () => {
    const dialect = new PgDialect();
    for (const opts of [{}, { seasonId: SEASON, ensembleId: NEW_ID }]) {
      const { sql: text } = dialect.sqlToQuery(auditionStages(opts));
      expect(text).toContain('audition');
      expect(text).not.toContain('audition_notes');
      expect(text).not.toContain('*');
    }
  });
});
