// `attendanceScore` (#119) against the dataset in `fixtures/scores.ts`. Agreement with #62's policy
// engine is tested in @tactus/commands.
import { Temporal } from '@tactus/clock';
import type { COMPARISON_OPS, Expr } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import { evaluateAudience } from './evaluate.ts';
import {
  EVAL_NOW,
  memberExpression,
  mid,
  peopleIds,
} from './fixtures/membership.ts';
import { MARKED_LATE, PRODUCTIONS, seedScores } from './fixtures/scores.ts';

type Score = Extract<Expr, { kind: 'attendanceScore' }>;
type Op = (typeof COMPARISON_OPS)[number];

async function seeded(freshDb: FreshDb) {
  await seedScores(await freshDb.migrator());
  return freshDb.app();
}
const production = (org = ORG_A): Score['scope'] => ({
  kind: 'production',
  production: { kind: 'id', id: mid(org, PRODUCTIONS.current) },
});
function score(
  measure: Score['measure'],
  op: Op,
  n: number,
  extra: Partial<Score> = {},
  org = ORG_A,
): Score {
  return {
    kind: 'attendanceScore',
    scope: production(org),
    measure,
    op,
    n,
    ...extra,
  };
}
/** The fixture indexes of the members. */
async function members(app: Client, root: Expr, org = ORG_A, now = EVAL_NOW) {
  const ids = await evaluateAudience(app, memberExpression(root), {
    orgId: org,
    now,
  });
  return ids
    .map((person) => peopleIds(org).indexOf(person))
    .sort((a, b) => a - b);
}
const has = async (
  app: Client,
  person: number,
  root: Expr,
  org = ORG_A,
  now = EVAL_NOW,
) => (await members(app, root, org, now)).includes(person);
/** Which comparisons with `n` hold for person 0. */
async function holds(
  app: Client,
  measure: Score['measure'],
  n: number,
  extra: Partial<Score> = {},
  org = ORG_A,
) {
  const result: Op[] = [];
  for (const op of ['lt', 'lte', 'eq', 'gte', 'gt'] as const)
    if (await has(app, 0, score(measure, op, n, extra, org), org))
      result.push(op);
  return result;
}
const EQUAL = ['lte', 'eq', 'gte'];
const BELOW = ['lt', 'lte'];
const ABOVE = ['gte', 'gt'];
const everyone = Array.from({ length: peopleIds(ORG_A).length }, (_, i) => i);

describe('attendanceScore', () => {
  dbTest(
    'credit, absence points under each rounding, and rate, at each comparison',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(await holds(app, 'credit', 2.5)).toEqual(EQUAL);
        expect(await holds(app, 'credit', 2.4)).toEqual(ABOVE);
        expect(await holds(app, 'credit', 2.6)).toEqual(BELOW);
        const unweighted = { weighted: false };
        expect(await holds(app, 'credit', 2, unweighted)).toEqual(EQUAL);
        // `floor`: a late at weight 1 costs nothing, a partial at a retreat costs 1.
        expect(await holds(app, 'absencePoints', 4)).toEqual(EQUAL);
        // 2.5 / 7 = 0.357142…
        expect(await holds(app, 'rate', 0.357)).toEqual(ABOVE);
        expect(await holds(app, 'rate', 0.358)).toEqual(BELOW);
        // 2 / 5: excused is in neither sum.
        expect(await holds(app, 'rate', 0.4, unweighted)).toEqual(EQUAL);
      });
      await asTenant(app, ORG_B, async () => {
        const points = (n: number) => holds(app, 'absencePoints', n, {}, ORG_B);
        expect(await points(4.5)).toEqual(EQUAL);
        expect(await points(4.4)).toEqual(ABOVE);
        expect(await points(4.6)).toEqual(BELOW);
      });
    },
  );

  dbTest('only counted events in the scope count', async ({ freshDb }) => {
    const app = await seeded(freshDb);
    await asTenant(app, ORG_B, async () => {
      const points = (scope: Score['scope'], n: number) =>
        has(app, 0, score('absencePoints', 'eq', n, { scope }, ORG_B), ORG_B);
      // Production scope leaves out the other production's absence; a season includes it, and
      // neither counts the untracked, cancelled, standalone, or future ones.
      expect(await points(production(ORG_B), 4.5)).toBe(true);
      expect(
        await points(
          { kind: 'season', season: { kind: 'id', id: mid(ORG_B, 450) } },
          5.5,
        ),
      ).toBe(true);
      // From 2026-10-04T16:00Z: the fourth rehearsal (excused), the retreats, and the other.
      expect(await points({ kind: 'last', n: 6, unit: 'week' }, 4)).toBe(true);
      expect(
        await points(
          // 10-07 only adds the untracked event, in any time zone.
          { kind: 'dates', from: '2026-10-05', through: '2026-10-07' },
          3,
        ),
      ).toBe(true);
      // An empty scope counts nothing.
      expect(
        await points(
          { kind: 'productionDates', production: { kind: 'next' } },
          0,
        ),
      ).toBe(true);
      expect(
        await points(
          { kind: 'production', production: { kind: 'previous', n: 9 } },
          0,
        ),
      ).toBe(true);
    });
  });

  dbTest(
    'a person with no facts scores 0 and has no rate',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(await has(app, 1, score('credit', 'gte', 0))).toBe(true);
        expect(await has(app, 1, score('absencePoints', 'lt', 1))).toBe(true);
        for (const op of ['lt', 'lte', 'eq', 'gte', 'gt'] as const) {
          const rate = score('rate', op, 0.5);
          expect(await has(app, 1, rate)).toBe(false);
          expect(await has(app, 1, { kind: 'not', of: rate })).toBe(true);
        }
      });
    },
  );

  dbTest('unmarked absences', async ({ freshDb }) => {
    const app = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      // Expected and unmarked at a past rehearsal: 1 point, credit 0, rate 0 of 1.
      expect(await has(app, 2, score('absencePoints', 'eq', 1))).toBe(true);
      expect(await has(app, 2, score('credit', 'eq', 0))).toBe(true);
      expect(await has(app, 2, score('rate', 'eq', 0))).toBe(true);
      // In progress (3), a candidate (4), and off roster for the date (5): nothing.
      for (const person of [3, 4, 5]) {
        expect(await has(app, person, score('absencePoints', 'eq', 0))).toBe(
          true,
        );
        expect(await has(app, person, score('rate', 'gte', 0))).toBe(false);
      }
      // Once the in-progress rehearsal has ended, it's an absence.
      const ended = EVAL_NOW.add({ hours: 1 });
      expect(
        await has(app, 3, score('absencePoints', 'eq', 1), ORG_A, ended),
      ).toBe(true);
      // A mark recorded later is invisible until its `recorded_at`.
      const before = MARKED_LATE.subtract({ microseconds: 1 });
      expect(await has(app, 6, score('credit', 'eq', 0), ORG_A, before)).toBe(
        true,
      );
      expect(
        await has(app, 6, score('credit', 'eq', 1), ORG_A, MARKED_LATE),
      ).toBe(true);
      // A mark counts where the person wasn't expected.
      expect(await has(app, 7, score('absencePoints', 'eq', 1))).toBe(true);
      expect(await has(app, 7, score('rate', 'eq', 0))).toBe(true);
    });
  });

  dbTest(
    'complements partition the org, and org B reads only its own marks',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        for (const measure of ['credit', 'absencePoints', 'rate'] as const) {
          const root = score(measure, 'gte', 0.5);
          const yes = await members(app, root);
          const no = await members(app, { kind: 'not', of: root });
          expect([...yes, ...no].sort((a, b) => a - b)).toEqual(everyone);
          expect(yes.filter((person) => no.includes(person))).toEqual([]);
        }
        await expect(
          members(app, score('credit', 'gte', 0, {}, ORG_B)),
        ).rejects.toMatchObject({ code: 'unknownReference' });
      });
      await asTenant(app, ORG_B, async () => {
        // Org A's ids would come back as -1.
        expect(
          await members(app, score('credit', 'gte', 0, {}, ORG_B), ORG_B),
        ).toEqual(everyone);
      });
      expect(Temporal.Instant.compare(MARKED_LATE, EVAL_NOW)).toBe(1);
    },
  );
});
