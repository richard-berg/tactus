// Import tables (#51): CHECKs and domain lists, tenant isolation, composite
// foreign keys, uniqueness, terminal run statuses, and audit protection.
import { FixedClock } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  schema,
  sensitiveColumns,
  uuidv7,
} from '@tactus/db';
import {
  ACTIVE_RUN_STATUSES,
  CONNECTION_STATUSES,
  CONNECTOR_KINDS,
  IMPORT_ERROR_CODES,
  IMPORT_RUN_MODES,
  IMPORT_RUN_STATUSES,
  PROFILE_PRESETS,
  REVIEW_ITEM_STATUSES,
} from '@tactus/domain';
import { and, eq, getTableName, sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_B,
  seedOrgs,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const {
  importProfile,
  importSource,
  importRun,
  importDecision,
  importReviewCluster,
  importReviewItem,
  externalRef,
} = schema;

const IMPORT_TABLES = [
  externalRef,
  importDecision,
  importProfile,
  importReviewCluster,
  importReviewItem,
  importRun,
  importSource,
];

const TABLE_NAMES = IMPORT_TABLES.map((table) => getTableName(table));

const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const INSUFFICIENT_PRIVILEGE = '42501';

const FINGERPRINT = '0123456789abcdef'.repeat(4);

type Db = NodePgDatabase<typeof schema>;

function fixture(orgId: string) {
  const clock = new FixedClock(SYNTHETIC_NOW);
  const nextId = () => uuidv7(clock);

  const profile = {
    orgId,
    id: nextId(),
    preset: 'generic',
  } as const;

  const source = {
    orgId,
    id: nextId(),
    profileId: profile.id,
    connector: 'choirgenius',
    label: 'Synthetic source',
    config: {},
    connectionStatus: 'untested',
  } as const;

  const run = {
    orgId,
    id: nextId(),
    profileId: profile.id,
    startedBy: SYNTHETIC_ACTOR,
    status: 'queued',
    mode: 'initial',
    autoCommit: false,
    startedAt: clock.now(),
    progress: sql`'{"phase":"fetching","done":0}'::jsonb`,
    counts: sql`'{"entities":{},"reviews":{}}'::jsonb`,
  } as const;

  const decision = {
    orgId,
    id: nextId(),
    profileId: profile.id,
    kind: 'fake.identity',
    subjectKey: 'fake/person/1',
    fingerprint: FINGERPRINT,
    value: { action: 'create' },
  };

  const review = {
    orgId,
    id: nextId(),
    runId: run.id,
    kind: decision.kind,
    subjectKey: decision.subjectKey,
    fingerprint: decision.fingerprint,
    blocking: true,
    status: 'pending',
    proposal: { label: 'Synthetic proposal' },
    defaultValue: decision.value,
    sortKey: '0001',
  } as const;

  const cluster = {
    orgId,
    id: nextId(),
    runId: run.id,
    clusterRevision: FINGERPRINT,
    preview: {
      clusterKey: { sourceId: source.id, type: 'cg.account', id: '1' },
      displayName: 'Synthetic Example',
      context: 'Synthetic',
      emails: ['synthetic@example.test'],
    },
  };

  const ref = {
    orgId,
    id: nextId(),
    sourceId: source.id,
    externalType: 'cg.account',
    externalId: 'synthetic-1',
    entityType: 'org_person',
    entityId: nextId(),
  };

  return {
    profile,
    source,
    run,
    decision,
    review,
    cluster,
    ref,
    nextId,
    clock,
  };
}

type ImportFixture = ReturnType<typeof fixture>;

function tenant<T>(
  app: Client,
  orgId: string,
  work: (db: Db) => Promise<T>,
): Promise<T> {
  return asTenant(app, orgId, async () =>
    work(drizzle({ client: app, schema })),
  );
}

async function insertRows(db: Db, rows: ImportFixture) {
  await db.insert(importProfile).values(rows.profile);
  await db.insert(importSource).values(rows.source);
  await db.insert(importRun).values(rows.run);
  await db.insert(importDecision).values(rows.decision);
  await db.insert(importReviewItem).values(rows.review);
  await db.insert(importReviewCluster).values(rows.cluster);
  await db.insert(externalRef).values(rows.ref);
}

async function seeded(freshDb: FreshDb) {
  await seedOrgs(await freshDb.migrator());
  const app = await freshDb.app();
  const a = fixture(ORG_A);
  const b = fixture(ORG_B);
  await tenant(app, ORG_A, (db) => insertRows(db, a));
  return { app, a, b };
}

/** Each rejected statement gets its own transaction. */
async function expectViolation(
  app: Client,
  orgId: string,
  code: string,
  work: (db: Db) => Promise<unknown>,
  label: string,
  constraint?: string,
) {
  const cause = constraint === undefined ? { code } : { code, constraint };

  await expect(tenant(app, orgId, work), label).rejects.toMatchObject({
    cause,
  });
}

const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((match) =>
    (match[1] ?? '').replaceAll("''", "'"),
  );

const ENUM_CHECKS: {
  table: string;
  column: string;
  values: readonly string[];
}[] = [
  {
    table: 'import_profile',
    column: 'preset',
    values: PROFILE_PRESETS,
  },
  {
    table: 'import_source',
    column: 'connector',
    values: CONNECTOR_KINDS,
  },
  {
    table: 'import_source',
    column: 'connection_status',
    values: CONNECTION_STATUSES,
  },
  {
    table: 'import_run',
    column: 'status',
    values: IMPORT_RUN_STATUSES,
  },
  {
    table: 'import_run',
    column: 'mode',
    values: IMPORT_RUN_MODES,
  },
  {
    table: 'import_run',
    column: 'error_code',
    values: IMPORT_ERROR_CODES,
  },
  {
    table: 'import_review_item',
    column: 'status',
    values: REVIEW_ITEM_STATUSES,
  },
];

describe('the import tables', () => {
  dbTest(
    'conform to the schema conventions and have forced RLS and both audit triggers',
    async ({ db }) => {
      expect(checkSchema(schema)).toEqual([]);
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(db)).toEqual([]);

      const { rows } = await drizzle({ client: db, schema }).execute<{
        table_name: string;
        enabled: boolean;
        forced: boolean;
        triggers: string[];
        truncate_guard: boolean;
      }>(sql`
        select c.relname as table_name,
               c.relrowsecurity as enabled,
               c.relforcerowsecurity as forced,
               array(
                 select t.tgname::text
                 from pg_trigger t
                 where t.tgrelid = c.oid
                   and not t.tgisinternal
                   and t.tgenabled in ('O', 'A')
                 order by 1
               ) as triggers,
               exists (
                 select 1
                 from pg_trigger t
                 where t.tgrelid = c.oid
                   and t.tgname = 'audit_no_truncate'
                   and t.tgfoid = 'public.tactus_audit_immutable()'::regprocedure
                   and t.tgtype = 34
                   and t.tgenabled in ('O', 'A')
                   and not t.tgisinternal
               ) as truncate_guard
        from pg_class c
        where c.relnamespace = 'public'::regnamespace
          and c.relname = any(${sql.param(TABLE_NAMES)}::text[])
        order by 1
      `);

      // PostgreSQL tgtype 34 is BEFORE TRUNCATE FOR EACH STATEMENT.
      expect(rows).toEqual(
        TABLE_NAMES.map((table) => ({
          table_name: table,
          enabled: true,
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
          truncate_guard: true,
        })),
      );
    },
  );

  test('none of the import tables contains a sensitive column', () => {
    expect(
      sensitiveColumns(schema).filter((column) =>
        TABLE_NAMES.some((name) => name === column.table),
      ),
    ).toEqual([]);
  });

  dbTest(
    'the migrated enum CHECKs mirror their domain lists exactly',
    async ({ freshDb }) => {
      const app = await freshDb.app();

      await tenant(app, ORG_A, async (db) => {
        for (const { table, column, values } of ENUM_CHECKS) {
          const { rows } = await db.execute<{ definition: string }>(sql`
            select pg_get_constraintdef(k.oid) as definition
            from pg_constraint k
            join pg_class c on c.oid = k.conrelid
            join pg_attribute a
              on a.attrelid = c.oid and a.attnum = any(k.conkey)
            where c.relnamespace = 'public'::regnamespace
              and c.relname = ${table}
              and a.attname = ${column}
              and k.contype = 'c'
              and k.convalidated
          `);

          // A separate status/error consistency CHECK may mention both
          // columns. Compare the enum list itself in that case.
          const lists = rows.map(({ definition }) => {
            const array = /ARRAY\[([^\]]*)\]/.exec(definition);
            return listed(array?.[1] ?? definition);
          });

          expect(lists, `${table}.${column}`).toContainEqual([...values]);
        }
      });
    },
  );

  dbTest(
    'the active-run unique index mirrors ACTIVE_RUN_STATUSES exactly',
    async ({ freshDb }) => {
      const app = await freshDb.app();

      const rows = await tenant(app, ORG_A, async (db) => {
        const result = await db.execute<{
          predicate: string;
          is_unique: boolean;
          is_valid: boolean;
        }>(sql`
          select pg_get_expr(i.indpred, i.indrelid) as predicate,
                 i.indisunique as is_unique,
                 i.indisvalid as is_valid
          from pg_index i
          where i.indrelid = 'public.import_run'::regclass
            and i.indexrelid = 'public.import_run_active_idx'::regclass
        `);
        return result.rows;
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ is_unique: true, is_valid: true });
      expect(listed(rows[0]?.predicate ?? '')).toEqual([
        ...ACTIVE_RUN_STATUSES,
      ]);
      expect([...ACTIVE_RUN_STATUSES]).toEqual([
        'queued',
        'fetching',
        'mapping',
        'awaiting_review',
        'committing',
      ]);

      const active = new Set<string>(ACTIVE_RUN_STATUSES);
      expect(
        IMPORT_RUN_STATUSES.filter((status) => !active.has(status)),
      ).toEqual(['committed', 'failed', 'cancelled']);
    },
  );

  dbTest(
    'each enum CHECK rejects an unknown value with 23514',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);

      const cases: [string, SQL][] = [
        [
          'import_profile.preset',
          sql`update ${importProfile}
              set preset = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
        [
          'import_source.connector',
          sql`update ${importSource}
              set connector = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
        [
          'import_source.connection_status',
          sql`update ${importSource}
              set connection_status = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
        [
          'import_run.status',
          sql`update ${importRun}
              set status = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
        [
          'import_run.mode',
          sql`update ${importRun}
              set mode = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
        [
          'import_run.error_code on a failed run',
          sql`update ${importRun}
              set status = 'failed',
                  finished_at = started_at,
                  error_code = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
        [
          'import_review_item.status',
          sql`update ${importReviewItem}
              set status = ${'invalid'}
              where org_id = ${ORG_A}`,
        ],
      ];

      for (const [label, statement] of cases) {
        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) => db.execute(statement),
          label,
        );
      }
    },
  );

  dbTest(
    'error_code is NULL unless the run has failed',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const active = new Set<string>(ACTIVE_RUN_STATUSES);

      for (const status of IMPORT_RUN_STATUSES) {
        if (status === 'failed') continue;

        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) =>
            db
              .update(importRun)
              .set({
                status,
                finishedAt: active.has(status) ? null : SYNTHETIC_NOW,
                errorCode: 'internal',
              })
              .where(eq(importRun.orgId, ORG_A)),
          status,
        );
      }
    },
  );

  dbTest(
    'decision and review fingerprints require exactly 64 lowercase hex characters',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);

      for (const fingerprint of [
        'a'.repeat(63),
        'a'.repeat(65),
        'A'.repeat(64),
        'g'.repeat(64),
        `${'a'.repeat(63)}-`,
        '',
      ]) {
        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) =>
            db
              .update(importDecision)
              .set({ fingerprint })
              .where(eq(importDecision.orgId, ORG_A)),
          'import_decision.fingerprint',
        );

        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) =>
            db
              .update(importReviewItem)
              .set({ fingerprint })
              .where(eq(importReviewItem.orgId, ORG_A)),
          'import_review_item.fingerprint',
        );
        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) =>
            db
              .update(importReviewCluster)
              .set({ clusterRevision: fingerprint })
              .where(eq(importReviewCluster.orgId, ORG_A)),
          'import_review_cluster.cluster_revision',
        );
      }

      await tenant(app, ORG_A, async (db) => {
        const fingerprint = 'f'.repeat(64);

        expect(
          await db
            .update(importDecision)
            .set({ fingerprint })
            .where(eq(importDecision.orgId, ORG_A))
            .returning({ fingerprint: importDecision.fingerprint }),
        ).toEqual([{ fingerprint }]);

        expect(
          await db
            .update(importReviewItem)
            .set({ fingerprint })
            .where(eq(importReviewItem.orgId, ORG_A))
            .returning({ fingerprint: importReviewItem.fingerprint }),
        ).toEqual([{ fingerprint }]);
      });
    },
  );

  dbTest(
    'an import run has both mapping settings or neither on a legacy row',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);
      const target = and(
        eq(importRun.orgId, ORG_A),
        eq(importRun.id, a.run.id),
      );
      const orgName = 'Synthetic choir';
      const timeZone = 'UTC';
      for (const partial of [{ orgName }, { timeZone }])
        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) => db.update(importRun).set(partial).where(target),
          'incomplete org snapshot',
          'import_run_org_snapshot_check',
        );
      await tenant(app, ORG_A, (db) =>
        db.update(importRun).set({ orgName, timeZone }).where(target),
      );
    },
  );

  dbTest(
    'external IDs preserve 512 characters and reject 513 without truncation',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);

      // Multibyte characters distinguish character length from byte length.
      const externalId = '界'.repeat(512);

      await tenant(app, ORG_A, async (db) => {
        await db
          .update(externalRef)
          .set({ externalId })
          .where(
            and(eq(externalRef.orgId, ORG_A), eq(externalRef.id, a.ref.id)),
          );
      });

      for (const tooLong of ['x'.repeat(513), `${externalId}界`]) {
        await expectViolation(
          app,
          ORG_A,
          CHECK_VIOLATION,
          (db) =>
            db
              .update(externalRef)
              .set({ externalId: tooLong })
              .where(
                and(eq(externalRef.orgId, ORG_A), eq(externalRef.id, a.ref.id)),
              ),
          'external_ref.external_id',
        );
      }

      const stored = await tenant(app, ORG_A, (db) =>
        db
          .select({ externalId: externalRef.externalId })
          .from(externalRef)
          .where(
            and(eq(externalRef.orgId, ORG_A), eq(externalRef.id, a.ref.id)),
          ),
      );
      expect(stored).toEqual([{ externalId }]);
    },
  );
});

describe('import uniqueness', () => {
  dbTest(
    'a target revision identifies just one picker row within a run and can recur in later runs',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);
      await expectViolation(
        app,
        ORG_A,
        UNIQUE_VIOLATION,
        (db) =>
          db
            .insert(importReviewCluster)
            .values({ ...a.cluster, id: a.nextId() }),
        'one revision per run',
        'import_review_cluster_revision_idx',
      );
      const runId = a.nextId();
      await tenant(app, ORG_A, async (db) => {
        await db
          .insert(importRun)
          .values({ ...a.run, id: runId, status: 'cancelled' });
        await db
          .insert(importReviewCluster)
          .values({ ...a.cluster, id: a.nextId(), runId });
      });
    },
  );

  dbTest(
    'a second profile for the same org fails with 23505 even with a different preset',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);

      await expectViolation(
        app,
        ORG_A,
        UNIQUE_VIOLATION,
        (db) =>
          db.insert(importProfile).values({
            ...a.profile,
            id: a.nextId(),
            preset: 'cantori',
          }),
        'one profile per org',
        'import_profile_org_idx',
      );
    },
  );

  dbTest(
    'a second source with the same connector fails with 23505 and another connector succeeds',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);

      await expectViolation(
        app,
        ORG_A,
        UNIQUE_VIOLATION,
        (db) =>
          db.insert(importSource).values({
            ...a.source,
            id: a.nextId(),
            label: 'Another synthetic source',
          }),
        'one source per connector per org',
      );

      await tenant(app, ORG_A, async (db) => {
        await db.insert(importSource).values({
          ...a.source,
          id: a.nextId(),
          connector: 'monday',
        });

        const rows = await db
          .select({ connector: importSource.connector })
          .from(importSource)
          .where(eq(importSource.orgId, ORG_A));

        expect(rows.map((row) => row.connector).sort()).toEqual([
          'choirgenius',
          'monday',
        ]);
      });
    },
  );

  dbTest(
    'every active run status excludes a second active run with 23505',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);

      for (const status of ACTIVE_RUN_STATUSES) {
        await tenant(app, ORG_A, async (db) => {
          const updated = await db
            .update(importRun)
            .set({ status })
            .where(and(eq(importRun.orgId, ORG_A), eq(importRun.id, a.run.id)))
            .returning({ status: importRun.status });

          expect(updated).toEqual([{ status }]);
        });

        await expectViolation(
          app,
          ORG_A,
          UNIQUE_VIOLATION,
          (db) =>
            db.insert(importRun).values({
              ...a.run,
              id: a.nextId(),
              status: 'queued',
              mode: 'replay',
            }),
          status,
          'import_run_active_idx',
        );
      }
    },
  );

  for (const terminal of ['committed', 'failed', 'cancelled'] as const) {
    dbTest(
      `a ${terminal} run releases the active slot and remains readable`,
      async ({ freshDb }) => {
        const { app, a } = await seeded(freshDb);
        const nextRunId = a.nextId();

        await tenant(app, ORG_A, async (db) => {
          await db
            .update(importRun)
            .set({
              status: terminal,
              finishedAt: a.clock.now(),
              errorCode: terminal === 'failed' ? 'internal' : null,
            })
            .where(and(eq(importRun.orgId, ORG_A), eq(importRun.id, a.run.id)));

          await db.insert(importRun).values({
            ...a.run,
            id: nextRunId,
            mode: 'replay',
          });

          const rows = await db
            .select({
              id: importRun.id,
              status: importRun.status,
              errorCode: importRun.errorCode,
            })
            .from(importRun)
            .where(eq(importRun.orgId, ORG_A));

          expect(rows).toHaveLength(2);
          expect(rows).toContainEqual({
            id: a.run.id,
            status: terminal,
            errorCode: terminal === 'failed' ? 'internal' : null,
          });
          expect(rows).toContainEqual({
            id: nextRunId,
            status: 'queued',
            errorCode: null,
          });
        });
      },
    );
  }

  dbTest(
    'only a person key can be primary and the preference is unique within its tenant',
    async ({ freshDb }) => {
      const { app, a, b } = await seeded(freshDb);
      await tenant(app, ORG_A, async (db) => {
        const [original] = await db
          .update(externalRef)
          .set({ personPrimary: true })
          .where(
            and(eq(externalRef.orgId, ORG_A), eq(externalRef.id, a.ref.id)),
          )
          .returning({ primary: externalRef.personPrimary });
        expect(original?.primary).toBe(true);
      });
      const extra = {
        ...a.ref,
        id: a.nextId(),
        externalId: 'second',
        personPrimary: true,
      };
      await expectViolation(
        app,
        ORG_A,
        UNIQUE_VIOLATION,
        (db) => db.insert(externalRef).values(extra),
        'two preferred person keys',
        'external_ref_person_primary_idx',
      );
      await expectViolation(
        app,
        ORG_A,
        CHECK_VIOLATION,
        (db) =>
          db
            .insert(externalRef)
            .values({ ...extra, entityType: 'section', entityId: a.nextId() }),
        'preferred non-person key',
        'external_ref_person_primary_check',
      );
      await tenant(app, ORG_B, (db) => insertRows(db, b));
      await tenant(app, ORG_B, (db) =>
        db.insert(externalRef).values({
          ...b.ref,
          id: b.nextId(),
          externalId: 'second',
          entityId: a.ref.entityId,
          personPrimary: true,
        }),
      );
    },
  );

  dbTest(
    'external_ref is unique per org, source, external type, and external ID',
    async ({ freshDb }) => {
      const { app, a } = await seeded(freshDb);

      await expectViolation(
        app,
        ORG_A,
        UNIQUE_VIOLATION,
        (db) =>
          db.insert(externalRef).values({
            ...a.ref,
            id: a.nextId(),
            entityId: a.nextId(),
          }),
        'duplicate external key with a different target',
        'external_ref_key_idx',
      );

      await tenant(app, ORG_A, async (db) => {
        const otherSourceId = a.nextId();

        await db.insert(importSource).values({
          ...a.source,
          id: otherSourceId,
          connector: 'monday',
        });

        // Different external keys may alias the same polymorphic target.
        await db.insert(externalRef).values([
          {
            ...a.ref,
            id: a.nextId(),
            sourceId: otherSourceId,
          },
          {
            ...a.ref,
            id: a.nextId(),
            externalType: 'cg.person',
          },
          {
            ...a.ref,
            id: a.nextId(),
            externalId: 'synthetic-2',
          },
        ]);

        const rows = await db
          .select({ entityId: externalRef.entityId })
          .from(externalRef)
          .where(eq(externalRef.orgId, ORG_A));

        expect(rows).toHaveLength(4);
        expect(new Set(rows.map((row) => row.entityId))).toEqual(
          new Set([a.ref.entityId]),
        );
      });
    },
  );
});

describe('import tenant isolation', () => {
  dbTest(
    "invariant 38: org B cannot read org A's rows in any import table",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);

      for (const table of IMPORT_TABLES) {
        const name = getTableName(table);

        const own = await tenant(app, ORG_A, (db) =>
          db
            .select({ orgId: table.orgId, id: table.id })
            .from(table)
            .where(eq(table.orgId, ORG_A)),
        );

        expect(own, name).toHaveLength(1);

        // Deliberately request A's rows under B's session to exercise RLS
        // independently of the application's normal tenant predicate.
        const foreign = await tenant(app, ORG_B, (db) =>
          db
            .select({ orgId: table.orgId, id: table.id })
            .from(table)
            .where(eq(table.orgId, ORG_A)),
        );

        expect(foreign, name).toEqual([]);
      }
    },
  );

  dbTest(
    'the same business keys coexist across orgs and each tenant reads only its own rows',
    async ({ freshDb }) => {
      const { app, b } = await seeded(freshDb);

      await tenant(app, ORG_B, (db) => insertRows(db, b));

      for (const orgId of [ORG_A, ORG_B]) {
        await tenant(app, orgId, async (db) => {
          for (const table of IMPORT_TABLES) {
            // Deliberately include both orgs so the predicate cannot mask
            // an absent or permissive RLS policy.
            const rows = await db
              .select({ orgId: table.orgId })
              .from(table)
              .where(sql`${table.orgId} in (${ORG_A}, ${ORG_B})`);

            expect(rows, getTableName(table)).toEqual([{ orgId }]);
          }
        });
      }
    },
  );

  dbTest(
    "invariant 1: org B cannot reference org A's profile, run, or source through any import foreign key",
    async ({ freshDb }) => {
      const { app, a, b } = await seeded(freshDb);

      const cases: [string, (db: Db) => Promise<unknown>][] = [
        [
          'import_source.profile_id',
          (db) =>
            db.insert(importSource).values({
              ...b.source,
              profileId: a.profile.id,
            }),
        ],
        [
          'import_run.profile_id',
          (db) =>
            db.insert(importRun).values({
              ...b.run,
              profileId: a.profile.id,
            }),
        ],
        [
          'import_decision.profile_id',
          (db) =>
            db.insert(importDecision).values({
              ...b.decision,
              profileId: a.profile.id,
            }),
        ],
        [
          'import_review_item.run_id',
          (db) =>
            db.insert(importReviewItem).values({
              ...b.review,
              runId: a.run.id,
            }),
        ],
        [
          'import_review_cluster.run_id',
          (db) =>
            db.insert(importReviewCluster).values({
              ...b.cluster,
              runId: a.run.id,
            }),
        ],
        [
          'external_ref.source_id',
          (db) =>
            db.insert(externalRef).values({
              ...b.ref,
              sourceId: a.source.id,
            }),
        ],
      ];

      for (const [label, work] of cases) {
        await expectViolation(app, ORG_B, FOREIGN_KEY_VIOLATION, work, label);
      }

      // The same child rows succeed with B's own parents.
      await tenant(app, ORG_B, (db) => insertRows(db, b));
      const bind = (createdInRunId: string) => (db: Db) =>
        db
          .update(externalRef)
          .set({ createdInRunId })
          .where(
            and(eq(externalRef.orgId, ORG_B), eq(externalRef.id, b.ref.id)),
          )
          .returning({ runId: externalRef.createdInRunId });
      await expectViolation(
        app,
        ORG_B,
        FOREIGN_KEY_VIOLATION,
        bind(a.run.id),
        'external_ref.created_in_run_id',
        'external_ref_created_in_run_id_fkey',
      );
      expect(await tenant(app, ORG_B, bind(b.run.id))).toEqual([
        { runId: b.run.id },
      ]);
    },
  );

  dbTest(
    "RLS refuses inserts carrying another tenant's org_id on every import table",
    async ({ freshDb }) => {
      const { app, b } = await seeded(freshDb);

      const cases: [string, (db: Db) => Promise<unknown>][] = [
        ['import_profile', (db) => db.insert(importProfile).values(b.profile)],
        ['import_source', (db) => db.insert(importSource).values(b.source)],
        ['import_run', (db) => db.insert(importRun).values(b.run)],
        [
          'import_decision',
          (db) => db.insert(importDecision).values(b.decision),
        ],
        [
          'import_review_item',
          (db) => db.insert(importReviewItem).values(b.review),
        ],
        [
          'import_review_cluster',
          (db) => db.insert(importReviewCluster).values(b.cluster),
        ],
        ['external_ref', (db) => db.insert(externalRef).values(b.ref)],
      ];

      for (const [label, work] of cases) {
        await expectViolation(app, ORG_A, INSUFFICIENT_PRIVILEGE, work, label);
      }

      await tenant(app, ORG_B, (db) => insertRows(db, b));
    },
  );
});
