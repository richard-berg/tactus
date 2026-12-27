import { FixedClock, type Temporal } from '@tactus/clock';
import * as fc from 'fast-check';
import type { Client } from 'pg';
import { eq, sql } from 'drizzle-orm';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { compileAudience } from './compile.ts';
import { type AudienceCatalog, AudienceError } from './types.ts';
import { type AudienceWorld } from './testing/reference.ts';
import type { Overlay } from './testing/overlay.ts';
import { schema, setSessionContext } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { arbitraryInstant } from './testing/instants.ts';
import {
  arbitraryCase,
  HOSTILE_STRINGS,
  arbitraryExpression,
} from './testing/arbitraries.ts';
import { settings } from './testing/settings.ts';
import { pipelinePresets } from './fixtures/pipeline.ts';
import { type AudienceExpression, type Expr } from '@tactus/domain';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import {
  generateOrg,
  seedSyntheticOrgs,
  SYNTHETIC_ANCHOR,
} from '@tactus/synthetic';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { evaluateAudience, loadAudienceCatalog } from './evaluate.ts';
import { resolveAudience } from './resolve.ts';
import { addOverlay } from './testing/overlay.ts';
import { referenceEvaluate } from './testing/reference.ts';
import { worldFromSynthetic } from './testing/world.ts';

dbTest(
  'P4–P7. Equivalence, bound values, tenant isolation and complements',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const app = await freshDb.app();
    const orgs = await seedSyntheticOrgs(
      pool,
      [ORG_A, ORG_B].map((orgId, i) =>
        generateOrg({
          seed: i === 0 ? 'audience-a' : 'audience-b',
          orgId,
          shape: 'tiny',
          anchor: SYNTHETIC_ANCHOR,
        }),
      ),
    );
    const mark = canary('audience');
    const fixtures: Fixture[] = [];
    for (const [i, org] of orgs.entries()) {
      const { orgId } = org;
      const overlay = await addOverlay(
        pool,
        org,
        i === 0 ? 'floor' : 'none',
        mark,
      );
      const world = worldFromSynthetic(org, overlay);
      const now = new FixedClock(org.anchor).now();
      const refs: Expr[] = [
        ...Object.values(overlay.groups).map((group): Expr => ({
          kind: 'inGroup',
          group,
        })),
        ...[...overlay.fieldIds.values()].map((field): Expr => ({
          kind: 'customField',
          field,
          test: { op: 'isSet' },
        })),
      ];
      const expr: AudienceExpression = {
        version: 1,
        root: { kind: 'or', of: refs },
      };
      await asTenant(
        app,
        orgId,
        async () => {
          const raw = await loadAudienceCatalog(app, { orgId, expr });
          const catalog = {
            ...raw,
            events: world.tables.event.map(({ id }) => ({ id })),
            people: world.tables.orgPerson.map(({ id }) => ({ id })),
          };
          fixtures.push({ world, overlay, catalog });
          expect(catalog.absenceRounding).toBe(world.absenceRounding);
          const db = drizzle({ client: app });
          for (const key of Object.keys(
            world.tables,
          ) as (keyof typeof world.tables)[]) {
            const rows = await db
              .select()
              .from(schema[key])
              .where(eq(schema[key].orgId, orgId));
            const stable = (items: readonly unknown[]) =>
              items.map((item) => JSON.stringify(item)).sort();
            expect(stable(rows), key).toEqual(stable(world.tables[key]));
          }
          const check = async (
            expression: AudienceExpression,
            at: Temporal.Instant,
            subject?: { productionId: string },
          ) => {
            const ctx = {
              orgId,
              now: new FixedClock(at).now(),
              ...(subject ? { subject } : {}),
            };
            const resolved = resolveAudience(expression, { ...ctx, catalog });
            const actual = (
              await evaluateAudience(app, expression, ctx)
            ).sort();
            expect(actual).toEqual(referenceEvaluate(resolved, world, at));
            return actual;
          };
          for (const expression of Object.values(overlay.expressions))
            await check(expression, now);
          const times = arbitraryInstant(world);
          const counts = new Map<string, number>();
          let partial = 0;
          const observe = (node: unknown) => {
            if (typeof node !== 'object' || !node) return;
            for (const [k, v] of Object.entries(node)) {
              if ((k === 'kind' || k === 'measure') && typeof v === 'string')
                counts.set(v, (counts.get(v) ?? 0) + 1);
              observe(v);
            }
          };
          const config = settings(300);
          await fc.assert(
            fc.asyncProperty(
              arbitraryCase(catalog),
              times,
              async ({ expression, subject }, at) => {
                const actual = await check(expression, at, subject);
                if (
                  actual.length &&
                  actual.length < world.tables.orgPerson.length
                )
                  partial++;
                observe(expression);
              },
            ),
            config,
          );
          const section: Expr = {
            kind: 'inSection',
            section: overlay.sectionId,
          };
          const performed: Expr = {
            kind: 'performed',
            within: { kind: 'last', unit: 'year', n: 5 },
            op: 'gte',
            n: 1,
          };
          const examples: AudienceExpression[] = [
            ...Object.values(pipelinePresets),
            { version: 1, root: { ...performed, where: section } },
            { version: 1, root: { kind: 'and', of: [section, performed] } },
          ];
          for (const at of fc.sample(times, { seed: config.seed, numRuns: 20 }))
            for (const expression of examples) await check(expression, at);
          const report = JSON.stringify({
            partial,
            counts: Object.fromEntries(counts),
          });
          expect(partial, report).toBeGreaterThanOrEqual(config.numRuns * 0.3);
          for (const key of [
            'people',
            'inSection',
            'holdsPosition',
            'hasRole',
            'inGroup',
            'roster',
            'rsvp',
            'notResponded',
            'attended',
            'attendanceScore',
            'performed',
            'auditionStage',
            'customField',
            'now',
            'asOf',
            'during',
            'atFact',
            'credit',
            'absencePoints',
            'rate',
          ])
            expect(counts.get(key) ?? 0, report).toBeGreaterThanOrEqual(10);
        },
        now,
      );
    }
    const [a, b] = fixtures;
    if (!a || !b) throw new Error('Expected two worlds');
    await checkProperties(app, await freshDb.migrator(), a, b, mark);
  },
  process.env.AUDIENCE_FUZZ_RUNS ? 1_800_000 : 180_000,
);

type Fixture = {
  world: AudienceWorld;
  overlay: Overlay;
  catalog: AudienceCatalog & { people: { id: string }[] };
};

async function counts(migrator: Client) {
  const result: Record<string, string> = {};
  const db = drizzle({ client: migrator });
  const tables = await db.execute<{ tablename: string; tenant: boolean }>(sql`
  select tablename, exists(select 1 from information_schema.columns where table_schema='public' and table_name=tablename and column_name='org_id') as tenant
  from pg_tables where schemaname='public' order by tablename`);
  for (const orgId of [ORG_A, ORG_B])
    await asTenant(migrator, orgId, async () => {
      for (const { tablename, tenant } of tables.rows) {
        const filter = tenant
          ? sql`where org_id = ${orgId}`
          : tablename === 'org'
            ? sql`where id = ${orgId}`
            : sql.empty();
        const rows = await db.execute<{ n: string }>(
          sql`select count(*) as n from public.${sql.identifier(tablename)} ${filter}`,
        );
        result[orgId + '/' + tablename] = rows.rows[0]?.n ?? 'missing';
      }
    });
  expect(
    tables.rows.some((t) => t.tablename === 'org_person' && t.tenant),
  ).toBe(true);
  return result;
}

async function checkProperties(
  app: Client,
  migrator: Client,
  a: Fixture,
  b: Fixture,
  mark: string,
) {
  const { world, catalog, overlay } = a;
  const { orgId, anchor } = world;
  const clock = new FixedClock(anchor);
  const now = clock.now();
  const fieldId = (key: Parameters<Overlay['fieldIds']['get']>[0]) => {
    const id = overlay.fieldIds.get(key);
    if (!id) throw new Error('Missing overlay field');
    return id;
  };
  const text = fieldId('text');
  const number = fieldId('number');
  const select = fieldId('select');
  const multi = fieldId('multi_select');
  const logs = captureLogs();
  const log = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  const secrets = [
    mark,
    overlay.people.admin,
    b.world.orgId,
    b.overlay.sectionId,
    ...Object.values(b.overlay.groups),
    ...b.overlay.fieldIds.values(),
    ...b.catalog.people.map((p) => p.id),
    '2000-02-29',
    'alto',
    'tenor',
    ...HOSTILE_STRINGS.filter((s) => s.length > 2),
  ];
  const inspect = (error: unknown) => {
    expect(error).toBeInstanceOf(AudienceError);
    expectNoCanaries(error, secrets);
    log.warn({ err: error }, 'Audience rejected');
  };
  const before = await counts(migrator);
  await app.query('begin read only');
  try {
    await setSessionContext(app, {
      orgId,
      now,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      requestId: SYNTHETIC_REQUEST_ID,
    });
    const hostile = fc.constantFrom(...HOSTILE_STRINGS);
    const tests = fc.oneof(
      fc.record({
        field: fc.constant(text),
        test: fc.record({
          op: fc.constantFrom(
            'eq' as const,
            'neq' as const,
            'contains' as const,
          ),
          value: hostile,
        }),
      }),
      // Choice values must also be declared option keys.
      fc.constant({
        field: select,
        test: { op: 'in' as const, values: ['true'] },
      }),
      fc.constant({
        field: multi,
        test: { op: 'hasAny' as const, values: ['true'] },
      }),
      fc.constant({
        field: multi,
        test: { op: 'hasAll' as const, values: ['true', 'alto'] },
      }),
    );
    await fc.assert(
      fc.asyncProperty(tests, async ({ field, test }) => {
        const expr: AudienceExpression = {
          version: 1,
          root: {
            kind: 'customField',
            field,
            test:
              'values' in test
                ? { op: test.op, values: [...test.values] }
                : test,
          },
        };
        const expected = referenceEvaluate(
          resolveAudience(expr, { catalog, now }),
          world,
          now,
        );
        await app.query('savepoint literal');
        try {
          const actual = await evaluateAudience(app, expr, { orgId, now });
          expect(actual.sort()).toEqual(expected);
        } finally {
          await app.query('rollback to savepoint literal');
          await app.query('release savepoint literal');
        }
      }),
      {
        ...settings(300),
        examples: HOSTILE_STRINGS.flatMap((value) =>
          (['eq', 'neq', 'contains'] as const).map(
            (
              op,
            ): [{ field: string; test: { op: typeof op; value: string } }] => [
              { field: text, test: { op, value } },
            ],
          ),
        ),
      },
    );
    for (const value of [...HOSTILE_STRINGS, mark]) {
      const root = {
        kind: 'customField' as const,
        field: number,
        test: { op: 'contains' as const, value },
      };
      let caught = 0;
      try {
        compileAudience(
          { version: 1, root: { ...root, type: 'number', key: 'f_number' } },
          { now, orgId },
        );
      } catch (error) {
        inspect(error);
        caught++;
      }
      try {
        await evaluateAudience(app, { version: 1, root }, { now, orgId });
      } catch (error) {
        inspect(error);
        caught++;
      }
      expect(caught).toBe(2);
    }
  } finally {
    await app.query('rollback');
  }
  expect(await counts(migrator)).toEqual(before);

  const people = catalog.people.map((p) => p.id).sort();
  const times = arbitraryInstant(world);
  await asTenant(
    app,
    orgId,
    async () => {
      const references: Expr[] = [
        { kind: 'inSection', section: b.overlay.sectionId },
        ...Object.values(b.overlay.groups).map((group): Expr => ({
          kind: 'inGroup',
          group,
        })),
        ...[...b.overlay.fieldIds.values()].map((field): Expr => ({
          kind: 'customField',
          field,
          test: { op: 'isSet' },
        })),
      ];
      for (const root of references) {
        try {
          await evaluateAudience(app, { version: 1, root }, { orgId, now });
        } catch (error) {
          inspect(error);
          expect(error).toMatchObject({ code: 'unknownReference' });
          continue;
        }
        throw new Error('Foreign reference resolved');
      }
      await fc.assert(
        fc.asyncProperty(
          arbitraryCase(catalog),
          arbitraryExpression(b.catalog, { maxDepth: 3 }),
          fc.constantFrom(...b.catalog.people),
          times,
          async ({ expression, subject }, other, foreign, at) => {
            const ctx = {
              orgId,
              now: new FixedClock(at).now(),
              ...(subject ? { subject } : {}),
            };
            const ids = await evaluateAudience(app, expression, ctx);
            expect(ids.every((id) => people.includes(id))).toBe(true);
            expect(
              await evaluateAudience(
                app,
                { version: 1, root: { kind: 'people', ids: [foreign.id] } },
                ctx,
              ),
            ).toEqual([]);
            const ref: Expr = {
              kind: 'inSection',
              section: b.overlay.sectionId,
            };
            const expr: AudienceExpression = {
              version: 1,
              root: { kind: 'or', of: [ref, other.root] },
            };
            try {
              await evaluateAudience(app, expr, ctx);
            } catch (error) {
              inspect(error);
              expect(error).toMatchObject({ code: 'unknownReference' });
              return;
            }
            throw new Error('Foreign section resolved');
          },
        ),
        settings(200),
      );

      await fc.assert(
        fc.asyncProperty(
          arbitraryCase(catalog),
          times,
          async ({ expression, subject }, at) => {
            const ctx = {
              orgId,
              now: new FixedClock(at).now(),
              ...(subject ? { subject } : {}),
            };
            const ids = await evaluateAudience(app, expression, ctx);
            const other = await evaluateAudience(
              app,
              { version: 1, root: { kind: 'not', of: expression.root } },
              ctx,
            );
            expect(other.sort()).toEqual(
              people.filter((id) => !ids.includes(id)),
            );
          },
        ),
        settings(200),
      );
    },
    now,
  );
  expect(logs.records().length).toBeGreaterThan(0);
  expectNoCanaries(logs.records(), secrets);
}
