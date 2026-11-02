import { FixedClock, Temporal } from '@tactus/clock';
import { schema, sectionSubtree } from '@tactus/db';
import {
  CUSTOM_FIELD_TYPES,
  type CustomFieldTest,
  type CustomFieldType,
  type Expr,
} from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, vi } from 'vitest';
import {
  evaluateAudience,
  isAudienceMember,
  isInExpressionGroup,
  loadAudienceCatalog,
} from './evaluate.ts';
import {
  fieldId,
  EVAL_NOW,
  memberExpression,
  mid,
  peopleIds,
  seedMembership,
  storedCustom,
  T1,
  T2,
} from './fixtures/membership.ts';
import { customTests } from './fixtures/compiler.ts';

const clock = new FixedClock(EVAL_NOW);
const ctx = (orgId = ORG_A, now = clock.now()) => ({ orgId, now });
async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedMembership(migrator);
  return { migrator, app: await freshDb.app() };
}
const ids = peopleIds(ORG_A);
const rootSection: Expr = { kind: 'inSection', section: mid(ORG_A, 10) };
const manual: Expr = { kind: 'inGroup', group: mid(ORG_A, 20) };
const operands: Expr[] = [
  { kind: 'people', ids: [ids[0] ?? '', ids[1] ?? ''] },
  rootSection,
  manual,
  { kind: 'inGroup', group: mid(ORG_A, 22) },
  { kind: 'holdsPosition', position: mid(ORG_A, 30) },
  { kind: 'hasRole', role: 'section_leader' },
];

function reference(
  value: unknown,
  type: CustomFieldType,
  test: CustomFieldTest,
): boolean {
  const set =
    value !== undefined &&
    value !== null &&
    value !== '' &&
    !(Array.isArray(value) && value.length === 0);
  if (test.op === 'isSet') return set;
  if (test.op === 'isNotSet') return !set;
  if ('values' in test) {
    if (test.op === 'in')
      return typeof value === 'string' && test.values.includes(value);
    if (!Array.isArray(value)) return false;
    return test.op === 'hasAny'
      ? test.values.some((v) => value.includes(v))
      : test.values.every((v) => value.includes(v));
  }
  if (!('value' in test)) throw new Error('Expected scalar test');
  if (type === 'number' && typeof value !== 'number') return false;
  if (type === 'boolean' && typeof value !== 'boolean') return false;
  if (type !== 'number' && type !== 'boolean' && typeof value !== 'string')
    return false;
  if (
    type === 'date' &&
    (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
  )
    return false;
  switch (test.op) {
    case 'eq':
      return value === test.value;
    case 'neq':
      return set && value !== test.value;
    case 'contains':
      return (
        typeof value === 'string' &&
        value.toLowerCase().includes(test.value.toLowerCase())
      );
    case 'lt':
      return (
        (typeof value === 'number' || typeof value === 'string') &&
        value < test.value
      );
    case 'lte':
      return (
        (typeof value === 'number' || typeof value === 'string') &&
        value <= test.value
      );
    case 'gt':
      return (
        (typeof value === 'number' || typeof value === 'string') &&
        value > test.value
      );
    case 'gte':
      return (
        (typeof value === 'number' || typeof value === 'string') &&
        value >= test.value
      );
  }
}

describe('live tenant-local membership', () => {
  dbTest(
    'each membership operand, complements, distinct order and singleton checks',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const expected = [
          [ids[0], ids[1]],
          [ids[1]],
          [ids[1]],
          [ids[1]],
          [ids[0]],
          [ids[0]],
        ];
        for (const [i, root] of operands.entries()) {
          const expr = memberExpression(root);
          const members = await evaluateAudience(app, expr, ctx());
          expect(members).toEqual(expected[i]?.toSorted());
          const inverse = await evaluateAudience(
            app,
            memberExpression({ kind: 'not', of: root }),
            ctx(),
          );
          expect([...members, ...inverse].toSorted()).toEqual(ids.toSorted());
          expect(inverse.filter((id) => members.includes(id))).toEqual([]);
          for (const orgPersonId of [...ids, ...peopleIds(ORG_B)])
            expect(
              await isAudienceMember(app, expr, { ...ctx(), orgPersonId }),
            ).toBe(members.includes(orgPersonId));
        }
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'or',
              of: [operands[0] ?? rootSection, operands[0] ?? rootSection],
            }),
            ctx(),
          ),
        ).toEqual([ids[0], ids[1]].toSorted());
        const loaded = await loadAudienceCatalog(app, {
          orgId: ORG_A,
          expr: memberExpression({ kind: 'inGroup', group: mid(ORG_A, 22) }),
        });
        expect(loaded.groups.map((g) => g.id).toSorted()).toEqual(
          [mid(ORG_A, 21), mid(ORG_A, 22)].toSorted(),
        );
        expect(loaded.orgId).toBe(ORG_A);
      });
    },
  );
  dbTest(
    'time boundaries, history, overlap touching endpoints, and open ranges',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        for (const root of [rootSection, manual]) {
          expect(
            await evaluateAudience(
              app,
              memberExpression(root),
              ctx(ORG_A, T1.subtract({ microseconds: 1 })),
            ),
          ).toEqual([]);
          expect(
            await evaluateAudience(app, memberExpression(root), ctx(ORG_A, T1)),
          ).toEqual([ids[0], ids[1]].toSorted());
          expect(
            await evaluateAudience(app, memberExpression(root), ctx(ORG_A, T2)),
          ).toEqual([ids[1]]);
          expect(
            await evaluateAudience(
              app,
              memberExpression(root),
              ctx(ORG_A, Temporal.Instant.from('2099-01-01T00:00:00Z')),
            ),
          ).toEqual([ids[1]]);
        }
        for (const kind of ['inSection', 'inGroup'] as const) {
          const root: Expr =
            kind === 'inSection'
              ? {
                  kind,
                  section: mid(ORG_A, 10),
                  at: {
                    kind: 'during',
                    range: {
                      kind: 'dates',
                      from: '2026-11-01',
                      through: '2026-11-01',
                    },
                  },
                }
              : {
                  kind,
                  group: mid(ORG_A, 20),
                  at: {
                    kind: 'during',
                    range: {
                      kind: 'dates',
                      from: '2026-11-01',
                      through: '2026-11-01',
                    },
                  },
                };
          expect(
            await evaluateAudience(app, memberExpression(root), ctx()),
          ).toEqual([ids[1]]);
        }
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'inGroup',
              group: mid(ORG_A, 20),
              at: { kind: 'asOf', date: '2026-10-01' },
            }),
            ctx(),
          ),
        ).toEqual([ids[0], ids[1]].toSorted());
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'inGroup',
              group: mid(ORG_A, 22),
              at: { kind: 'asOf', date: '2026-10-01' },
            }),
            ctx(),
          ),
        ).toEqual([ids[0], ids[1]].toSorted());
        expect(
          await evaluateAudience(
            app,
            memberExpression({ kind: 'inGroup', group: mid(ORG_A, 22) }),
            ctx(),
          ),
        ).toEqual([ids[1]]);
        const empty: Expr = {
          kind: 'inGroup',
          group: mid(ORG_A, 20),
          at: {
            kind: 'during',
            range: { kind: 'season', season: { kind: 'current' } },
          },
        };
        expect(
          await evaluateAudience(app, memberExpression(empty), ctx()),
        ).toEqual([]);
        expect(
          await evaluateAudience(
            app,
            memberExpression({ kind: 'not', of: empty }),
            ctx(),
          ),
        ).toEqual(ids.toSorted());
      });
    },
  );
  dbTest(
    'shared subtree builder has explicit tenant filters without changing existing callers',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const db = drizzle({ client: app });
        const query = sql`select id from ${sectionSubtree(mid(ORG_A, 10), sql`${ORG_A}::uuid`)} descendants order by id`;
        expect(
          (await db.execute<{ id: string }>(query)).rows.map((r) => r.id),
        ).toEqual([10, 11, 12].map((n) => mid(ORG_A, n)));
        expect(
          (
            await db.execute(
              sectionSubtree(mid(ORG_A, 10), sql`${ORG_B}::uuid`),
            )
          ).rows,
        ).toEqual([]);
      });
    },
  );
  dbTest(
    'maximum boolean width and depth work, including singleton restrictions',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'and',
              of: Array.from({ length: 50 }, () => rootSection),
            }),
            ctx(),
          ),
        ).toEqual([ids[1]]);
        let root: Expr = { kind: 'people', ids: [ids[0] ?? ''] };
        for (let i = 1; i < 12; i++) root = { kind: 'not', of: root };
        expect(
          await isAudienceMember(app, memberExpression(root), {
            ...ctx(),
            orgPersonId: ids[1] ?? '',
          }),
        ).toBe(true);
        expect(
          await isAudienceMember(app, memberExpression(root), {
            ...ctx(),
            orgPersonId: ids[0] ?? '',
          }),
        ).toBe(false);
      });
    },
  );
  dbTest(
    'cross-tenant literals never return people and foreign definitions fail closed',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await evaluateAudience(
            app,
            memberExpression({ kind: 'people', ids: peopleIds(ORG_B) }),
            ctx(),
          ),
        ).toEqual([]);
        for (const root of [
          { kind: 'inSection', section: mid(ORG_B, 10) },
          { kind: 'inGroup', group: mid(ORG_B, 20) },
          {
            kind: 'customField',
            field: fieldId(ORG_B, 'text'),
            test: { op: 'isSet' },
          },
        ] satisfies Expr[])
          await expect(
            evaluateAudience(app, memberExpression(root), ctx()),
          ).rejects.toMatchObject({ code: 'unknownReference' });
      });
    },
  );
  dbTest(
    'tenant mismatches run no catalog or membership query',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const calls = vi.spyOn(app, 'query');
      await expect(
        evaluateAudience(app, memberExpression(rootSection), ctx()),
      ).rejects.toMatchObject({ code: 'tenantMismatch' });
      expect(calls).toHaveBeenCalledTimes(1);
      calls.mockClear();
      await asTenant(app, ORG_B, async () => {
        calls.mockClear();
        await expect(
          evaluateAudience(app, memberExpression(rootSection), ctx()),
        ).rejects.toMatchObject({ code: 'tenantMismatch' });
        expect(calls).toHaveBeenCalledTimes(1);
        calls.mockClear();
        await expect(
          loadAudienceCatalog(drizzle({ client: app }), {
            orgId: ORG_A,
            expr: memberExpression(rootSection),
          }),
        ).rejects.toMatchObject({ code: 'tenantMismatch' });
        expect(calls).toHaveBeenCalledTimes(1);
      });
      calls.mockRestore();
    },
  );
  dbTest(
    'live expression-group checks and dangling references',
    async ({ freshDb }) => {
      const { app, migrator } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await isInExpressionGroup(app, {
            orgId: ORG_A,
            groupId: mid(ORG_A, 22),
            orgPersonId: ids[0] ?? '',
            at: T1,
          }),
        ).toBe(true);
        expect(
          await isInExpressionGroup(app, {
            orgId: ORG_A,
            groupId: mid(ORG_A, 22),
            orgPersonId: ids[0] ?? '',
            at: EVAL_NOW,
          }),
        ).toBe(false);
        for (const groupId of [mid(ORG_A, 20), mid(ORG_A, 999), mid(ORG_B, 22)])
          expect(
            await isInExpressionGroup(app, {
              orgId: ORG_A,
              groupId,
              orgPersonId: ids[1] ?? '',
              at: EVAL_NOW,
            }),
          ).toBe(false);
      });
      await asTenant(migrator, ORG_A, async () => {
        await drizzle({ client: migrator })
          .update(schema.personGroup)
          .set({
            expression: memberExpression({
              kind: 'inGroup',
              group: mid(ORG_A, 999),
            }),
          })
          .where(eq(schema.personGroup.id, mid(ORG_A, 21)));
      });
      await asTenant(app, ORG_A, async () => {
        await expect(
          evaluateAudience(
            app,
            memberExpression({
              kind: 'not',
              of: { kind: 'inGroup', group: mid(ORG_A, 22) },
            }),
            ctx(),
          ),
        ).rejects.toMatchObject({ code: 'unknownReference' });
        await expect(
          isInExpressionGroup(app, {
            orgId: ORG_A,
            groupId: mid(ORG_A, 22),
            orgPersonId: ids[0] ?? '',
            at: EVAL_NOW,
          }),
        ).rejects.toMatchObject({ code: 'unknownReference' });
      });
    },
  );
  for (const type of CUSTOM_FIELD_TYPES)
    dbTest(
      `custom ${type}: every op, wrong types, complements and live singleton checks`,
      async ({ freshDb }) => {
        const { app } = await seeded(freshDb);
        await asTenant(app, ORG_A, async () => {
          for (const inputTest of customTests[type]) {
            const test =
              type === 'person_ref' && 'value' in inputTest
                ? { ...inputTest, value: ids[0] ?? '' }
                : inputTest;
            const root: Expr = {
              kind: 'customField',
              field: fieldId(ORG_A, type),
              test,
            };
            const expected = ids
              .filter((_id, i) =>
                reference(storedCustom(ORG_A, i)[type], type, test),
              )
              .toSorted();
            const members = await evaluateAudience(
              app,
              memberExpression(root),
              ctx(),
            );
            expect(members, `${type}:${test.op}`).toEqual(expected);
            const inverse = await evaluateAudience(
              app,
              memberExpression({ kind: 'not', of: root }),
              ctx(),
            );
            expect([...members, ...inverse].toSorted()).toEqual(ids.toSorted());
            expect(inverse.filter((id) => members.includes(id))).toEqual([]);
            for (const orgPersonId of ids)
              expect(
                await isAudienceMember(app, memberExpression(root), {
                  ...ctx(),
                  orgPersonId,
                }),
              ).toBe(expected.includes(orgPersonId));
          }
        });
      },
    );
});
