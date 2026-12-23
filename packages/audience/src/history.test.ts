// `performed` and `AtFact` (#119) against the dataset in `fixtures/history.ts`.
import { Temporal } from '@tactus/clock';
import type { Expr, Range } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import { evaluateAudience } from './evaluate.ts';
import { E, G, OLD_ANCHOR, P, seedHistory } from './fixtures/history.ts';
import {
  EVAL_NOW,
  memberExpression,
  mid,
  peopleIds,
} from './fixtures/membership.ts';

const id = (n: number) => mid(ORG_A, n);
const people = peopleIds(ORG_A);
const numbers = (ids: readonly string[], org = ORG_A) =>
  ids.map((person) => peopleIds(org).indexOf(person)).sort((a, b) => a - b);

async function seeded(freshDb: FreshDb) {
  await seedHistory(await freshDb.migrator());
  return freshDb.app();
}
/** The fixture indexes of the expression's members in org A. */
async function members(app: Client, root: Expr, now = EVAL_NOW) {
  return numbers(
    await evaluateAudience(app, memberExpression(root), { orgId: ORG_A, now }),
  );
}
const lastFive: Range = { kind: 'last', n: 5, unit: 'year' };
function performed(
  where?: Expr,
  op: 'lt' | 'lte' | 'eq' | 'gte' | 'gt' = 'gte',
  n = 1,
  within: Range = lastFive,
): Expr {
  return { kind: 'performed', within, ...(where ? { where } : {}), op, n };
}
/** Each person's `performed` count, for the people with a count above zero. */
async function counts(app: Client, where?: Expr, within: Range = lastFive) {
  const result: Record<number, number> = {};
  for (let n = 1; n <= 4; n++)
    for (const person of await members(app, performed(where, 'eq', n, within)))
      result[person] = n;
  return result;
}
const inSection = (n: number): Expr => ({ kind: 'inSection', section: id(n) });
const inGroup = (n: number): Expr => ({ kind: 'inGroup', group: id(n) });
const SOPRANO = 10;
const ALTO = 13;
const everyone = Array.from({ length: people.length }, (_, i) => i);

describe('performed', () => {
  dbTest(
    'counts non-cancelled productions with a past anchor the person was on roster for',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(await counts(app)).toEqual({
          2: 2, // old, autumn (anchored on the show before its cancelled event)
          3: 3, // never the cancelled, future, or eventless one
          4: 2,
          5: 1,
          6: 1,
          // 7: off roster for the autumn show by an event override.
          8: 1, // candidate until two days before the winter show
          // 9: entry ended before the winter show.
          10: 2,
          11: 2,
        });
        expect(await members(app, performed(undefined, 'lt', 1))).toEqual([
          0, 1, 7, 9,
        ]);
      });
    },
  );

  dbTest(
    'within: inclusive from, exclusive to, dates through, and another production’s span',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        // The old anchor is exactly five years before now, then a microsecond more.
        expect(EVAL_NOW.since(OLD_ANCHOR).total('hours')).toBeGreaterThan(0);
        expect(await members(app, performed(undefined, 'eq', 3))).toEqual([3]);
        const later = EVAL_NOW.add({ microseconds: 1 });
        expect(
          await members(app, performed(undefined, 'eq', 3), later),
        ).toEqual([]);
        expect(
          await members(app, performed(undefined, 'eq', 2), later),
        ).toEqual([3, 4, 10, 11]);

        const autumnDay: Range = {
          kind: 'dates',
          from: '2026-10-01',
          through: '2026-10-01',
        };
        expect(await counts(app, undefined, autumnDay)).toEqual({
          2: 1,
          3: 1,
          4: 1,
          5: 1,
          10: 1,
          11: 1,
        });
        const winterSpan: Range = {
          kind: 'productionDates',
          production: { kind: 'id', id: id(P.winter) },
        };
        expect(await counts(app, undefined, winterSpan)).toEqual({
          3: 1,
          4: 1,
          6: 1,
          8: 1,
          10: 1,
          11: 1,
        });
        // An empty range counts nothing.
        const nothing: Range = {
          kind: 'productionDates',
          production: { kind: 'id', id: id(P.empty) },
        };
        expect(
          await members(app, performed(undefined, 'eq', 0, nothing)),
        ).toEqual(everyone);
      });
    },
  );

  dbTest('only performances that have happened count', async ({ freshDb }) => {
    const app = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      const always: Range = {
        kind: 'dates',
        from: '2020-01-01',
        through: null,
      };
      const show = Temporal.Instant.from('2026-11-01T23:00:00Z');
      const count = async (now: Temporal.Instant) =>
        (await members(app, performed(undefined, 'eq', 3, always), now)).length;
      expect(await count(show.subtract({ microseconds: 1 }))).toBe(0);
      expect(await count(show)).toBe(1);
      expect(await counts(app, undefined, always)).toMatchObject({ 3: 3 });
    });
  });
});

describe('AtFact', () => {
  dbTest(
    'sections are the effective section in each production',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        // 2 changed section between productions; 4 has an override on the autumn one; 5 is in
        // another ensemble; 6 changed in the middle of the winter cycle.
        expect(await counts(app, inSection(SOPRANO))).toEqual({
          2: 1,
          3: 3,
          4: 1,
        });
        expect(await counts(app, inSection(ALTO))).toEqual({
          2: 1,
          4: 1,
          6: 1,
        });
        expect(await counts(app, inSection(15))).toEqual({});
        expect(await members(app, inSection(15))).toEqual([5]);
      });
    },
  );

  dbTest(
    'positions, roles, manual groups, and rosters hold at the anchor, not elsewhere in the cycle',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const facts: Expr[] = [
          { kind: 'holdsPosition', position: id(31) },
          { kind: 'hasRole', role: 'section_leader' },
          inGroup(20),
        ];
        for (const where of facts)
          expect(await counts(app, where), where.kind).toEqual({ 10: 1 });
        expect(
          await counts(app, {
            kind: 'roster',
            production: { kind: 'id', id: id(P.future) },
            state: { category: 'on_roster' },
          }),
        ).toEqual({ 3: 3, 10: 1 });
      });
    },
  );

  dbTest(
    'an expression group is re-evaluated at each fact',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(await counts(app, inGroup(21))).toEqual(
          await counts(app, inSection(SOPRANO)),
        );
        // Recorded between the autumn and winter shows.
        expect(await counts(app, inGroup(G.rsvp))).toEqual({ 3: 1 });
        expect(await counts(app, inGroup(G.attended))).toEqual({ 3: 1 });
        // `upcoming` is after the anchor: the winter rehearsal (10-05) is upcoming at the autumn
        // show, not at the winter one.
        expect(await counts(app, inGroup(G.upcoming))).toEqual({ 4: 1 });
        // Written inline, the same operands are evaluated now, so every production counts.
        expect(
          await counts(app, {
            kind: 'rsvp',
            target: { event: id(E.autumnRehearsal) },
            values: ['yes'],
          }),
        ).toEqual({ 3: 3 });
        expect(
          await counts(app, {
            kind: 'attended',
            event: id(E.autumnRehearsal),
            values: { categories: ['present'] },
          }),
        ).toEqual({ 3: 3 });
      });
    },
  );

  dbTest(
    'explicit times inside where keep their instants',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await counts(app, {
            kind: 'inSection',
            section: id(SOPRANO),
            at: { kind: 'now' },
          }),
        ).toEqual({ 3: 3, 4: 2 });
        expect(
          await counts(app, {
            kind: 'inSection',
            section: id(SOPRANO),
            at: { kind: 'asOf', date: '2026-09-01' },
          }),
        ).toEqual({ 2: 2, 3: 3, 4: 2, 6: 1 });
        expect(
          await counts(app, {
            kind: 'inSection',
            section: id(SOPRANO),
            at: {
              kind: 'during',
              range: { kind: 'dates', from: '2026-09-01', through: null },
            },
          }),
        ).toEqual({ 2: 2, 3: 3, 4: 2, 6: 1 });
      });
    },
  );

  dbTest(
    'sopranos now who performed differ from those who performed as sopranos',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        // 2 was a soprano at the old show and is an alto now.
        expect(
          await members(app, {
            kind: 'and',
            of: [inSection(SOPRANO), performed()],
          }),
        ).toEqual([3, 4]);
        expect(await members(app, performed(inSection(SOPRANO)))).toEqual([
          2, 3, 4,
        ]);
      });
    },
  );

  dbTest(
    'complements partition the org, and org B only counts its own',
    async ({ freshDb }) => {
      const app = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        for (const root of [performed(), performed(inSection(SOPRANO))]) {
          const yes = await members(app, root);
          const no = await members(app, { kind: 'not', of: root });
          expect([...yes, ...no].sort((a, b) => a - b)).toEqual(everyone);
          expect(yes.filter((person) => no.includes(person))).toEqual([]);
        }
      });
      await asTenant(app, ORG_B, async () => {
        const inB = async (root: Expr) =>
          numbers(
            await evaluateAudience(app, memberExpression(root), {
              orgId: ORG_B,
              now: EVAL_NOW,
            }),
            ORG_B,
          );
        expect(await inB(performed())).toEqual([3]);
        expect(await inB(performed(undefined, 'eq', 1))).toEqual([3]);
        // Never an org A ID, which `numbers()` would give as -1.
        expect(await inB(performed(undefined, 'lt', 1))).toEqual(
          everyone.filter((person) => person !== 3),
        );
        await expect(
          inB(
            performed(undefined, 'gte', 1, {
              kind: 'productionDates',
              production: { kind: 'id', id: id(P.winter) },
            }),
          ),
        ).rejects.toMatchObject({ code: 'unknownReference' });
      });
    },
  );
});
