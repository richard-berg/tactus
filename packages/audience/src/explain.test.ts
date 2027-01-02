import { FixedClock } from '@tactus/clock';
import type { Expr } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { explainAudience, isAudienceMember } from './evaluate.ts';
import { seedHistory } from './fixtures/history.ts';
import {
  EVAL_NOW,
  fieldId,
  memberExpression,
  mid,
  peopleIds,
  T1,
  T2,
} from './fixtures/membership.ts';
import { MARKED_LATE, PRODUCTIONS, seedScores } from './fixtures/scores.ts';

const clock = new FixedClock(EVAL_NOW);
const id = (n: number) => mid(ORG_A, n);
const ctx = (person: number, now = clock.now()) => ({
  orgId: ORG_A,
  orgPersonId: peopleIds(ORG_A)[person] ?? '',
  now,
});
const expected = (matched: boolean, ...leaves: boolean[]) => ({
  matched,
  leaves: leaves.map((matched) => ({ matched })),
});

dbTest(
  'why in or out at each membership boundary, without exposing group internals or field values',
  async ({ freshDb }) => {
    await seedScores(await freshDb.migrator());
    const app = await freshDb.app();
    const expr = memberExpression({
      kind: 'and',
      of: [
        {
          kind: 'or',
          of: [
            { kind: 'inGroup', group: id(22) },
            { kind: 'inGroup', group: id(20) },
          ],
        },
        { kind: 'not', of: { kind: 'inSection', section: id(13) } },
        {
          kind: 'customField',
          field: fieldId(ORG_A, 'text'),
          test: { op: 'eq', value: 'Alpha%_Beta' },
        },
      ],
    });

    await asTenant(app, ORG_B, async () => {
      await expect(explainAudience(app, expr, ctx(0))).rejects.toMatchObject({
        code: 'tenantMismatch',
      });
    });
    await asTenant(app, ORG_A, async () => {
      const other = { ...ctx(0), orgPersonId: peopleIds(ORG_B)[0] ?? '' };
      expect(await explainAudience(app, expr, other)).toBeNull();
      await expect(
        explainAudience(
          app,
          memberExpression({ kind: 'inGroup', group: mid(ORG_B, 22) }),
          ctx(0),
        ),
      ).rejects.toMatchObject({ code: 'unknownReference' });
      // Person 0 belongs to the soprano subtree and manual group on [T1,T2),
      // then moves to alto. Both group answers are shown even when the first wins.
      for (const [at, result] of [
        [
          T1.subtract({ microseconds: 1 }),
          expected(false, false, false, false, true),
        ],
        [T1, expected(true, true, true, false, true)],
        [
          T2.subtract({ microseconds: 1 }),
          expected(true, true, true, false, true),
        ],
        [T2, expected(false, false, false, true, true)],
      ] as const) {
        expect(await explainAudience(app, expr, ctx(0, at))).toEqual(result);
        expect(await isAudienceMember(app, expr, ctx(0, at))).toBe(
          result.matched,
        );
      }
    });
  },
);

dbTest(
  'rates, attendance categories and the exact recorded-at boundary use live scored facts',
  async ({ freshDb }) => {
    await seedScores(await freshDb.migrator());
    const app = await freshDb.app();
    const db = drizzle({ client: app });
    const rate: Expr = {
      kind: 'attendanceScore',
      scope: {
        kind: 'production',
        production: { kind: 'id', id: id(PRODUCTIONS.current) },
      },
      measure: 'rate',
      op: 'gte',
      n: 0.4,
    };
    const partial: Expr = {
      kind: 'attended',
      event: id(801),
      values: { categories: ['partial'] },
    };
    const present = memberExpression({
      kind: 'attended',
      event: id(800),
      values: { categories: ['present'] },
    });
    await asTenant(app, ORG_A, async () => {
      // Weighted credit 2.5/7 falls short. Unweighted credit 2/5 reaches 40%.
      const expr = memberExpression({
        kind: 'or',
        of: [rate, { ...rate, weighted: false }, partial],
      });
      expect(await explainAudience(db, expr, ctx(0))).toEqual(
        expected(true, false, true, true),
      );
      expect(
        await explainAudience(
          db,
          present,
          ctx(6, MARKED_LATE.subtract({ microseconds: 1 })),
        ),
      ).toEqual(expected(false, false));
      expect(await explainAudience(db, present, ctx(6, MARKED_LATE))).toEqual(
        expected(true, true),
      );
    });
  },
);

dbTest(
  'performed.where stays correlated to each production and explains one operand',
  async ({ freshDb }) => {
    await seedHistory(await freshDb.migrator());
    const app = await freshDb.app();
    const expr = memberExpression({
      kind: 'performed',
      within: { kind: 'last', n: 5, unit: 'year' },
      op: 'eq',
      n: 1,
      where: {
        kind: 'and',
        of: [
          { kind: 'inSection', section: id(10) },
          { kind: 'not', of: { kind: 'inSection', section: id(13) } },
        ],
      },
    });
    await asTenant(app, ORG_A, async () => {
      // Person 2 was a soprano in one production and an alto in the other.
      // Person 3 was a soprano in all three.
      expect(await explainAudience(app, expr, ctx(2))).toEqual(
        expected(true, true),
      );
      expect(await explainAudience(app, expr, ctx(3))).toEqual(
        expected(false, false),
      );
    });
  },
);
