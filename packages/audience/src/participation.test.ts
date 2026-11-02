import { FixedClock, Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import {
  parseAudienceExpression,
  RSVP_VALUES,
  type Expr,
} from '@tactus/domain';
import { expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, vi } from 'vitest';
import { compileAudience } from './compile.ts';
import { evaluateAudience, loadAudienceCatalog } from './evaluate.ts';
import { resolveAudience } from './resolve.ts';
import { validateAudience } from './validate.ts';
import {
  EVAL_NOW,
  memberExpression,
  mid,
  peopleIds,
} from './fixtures/membership.ts';
import { noteCanaries, seedParticipation } from './fixtures/participation.ts';
import { pipelinePresets } from './fixtures/pipeline.ts';

const clock = new FixedClock(EVAL_NOW);
const now = clock.now();
const id = (n: number) => mid(ORG_A, n);
const expected = (...indices: number[]) =>
  indices
    .map((i) => {
      const person = peopleIds(ORG_A)[i];
      if (!person) throw new Error('Missing fixture person');
      return person;
    })
    .toSorted();
const ctx = { orgId: ORG_A, now };
async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedParticipation(migrator);
  return { migrator, app: await freshDb.app() };
}
const roster = (kind: 'current' | 'next' | 'previous' = 'current'): Expr => ({
  kind: 'roster',
  production: kind === 'previous' ? { kind, n: 1 } : { kind },
  state: { category: 'on_roster' },
});

describe('production and event audiences', () => {
  dbTest(
    'roster categories, state defs, times, real anchors and empty relative results',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await evaluateAudience(app, memberExpression(roster()), ctx),
        ).toEqual(expected(0, 6, 7, 9));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'roster',
              production: { kind: 'current' },
              state: { stateDef: id(600) },
            }),
            ctx,
          ),
        ).toEqual(expected(0, 7, 9));
        expect(
          await evaluateAudience(app, memberExpression(roster('next')), ctx),
        ).toEqual(expected(2, 3, 8, 9));
        expect(
          await evaluateAudience(
            app,
            memberExpression(roster('previous')),
            ctx,
          ),
        ).toEqual(expected(10));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'roster',
              production: { kind: 'current' },
              state: { category: 'candidate' },
              at: { kind: 'asOf', date: '2026-10-15' },
            }),
            ctx,
          ),
        ).toEqual(expected(7));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'roster',
              production: { kind: 'current' },
              state: { category: 'candidate' },
              at: {
                kind: 'during',
                range: {
                  kind: 'dates',
                  from: '2026-10-01',
                  through: '2026-10-31',
                },
              },
            }),
            ctx,
          ),
        ).toEqual(expected(7));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'roster',
              production: { kind: 'current' },
              state: { category: 'candidate' },
            }),
            ctx,
          ),
        ).toEqual([]);
        const catalog = await loadAudienceCatalog(app, {
          orgId: ORG_A,
          expr: memberExpression(roster()),
        });
        expect(
          catalog.productions.find((p) => p.id === id(500))?.anchor?.eventId,
        ).toBe(id(804));
        expect(
          catalog.productions
            .find((p) => p.id === id(500))
            ?.span?.to?.toString(),
        ).toBe('2026-12-30T22:00:00Z');
        expect(
          await evaluateAudience(app, memberExpression(roster('next')), {
            ...ctx,
            now: Temporal.Instant.from('2030-01-01T00:00:00Z'),
          }),
        ).toEqual([]);
        expect(
          await evaluateAudience(
            app,
            memberExpression({ kind: 'not', of: roster('next') }),
            { ...ctx, now: Temporal.Instant.from('2030-01-01T00:00:00Z') },
          ),
        ).toEqual(peopleIds(ORG_A).toSorted());
      });
    },
  );
  dbTest(
    'event RSVPs, values, cancellations, imported alias visibility and time travel',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const rows = [[0, 8, 9], [2], [5], [6], [7]];
        for (const [i, value] of RSVP_VALUES.entries()) {
          expect(
            await evaluateAudience(
              app,
              memberExpression({
                kind: 'rsvp',
                target: { event: id(800) },
                values: [value],
              }),
              ctx,
            ),
          ).toEqual(expected(...(rows[i] ?? [])));
        }
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'rsvp',
              target: { event: id(803) },
              values: ['yes'],
            }),
            ctx,
          ),
        ).toEqual(expected(0));
        const late: Expr = {
          kind: 'rsvp',
          target: { event: id(802) },
          values: ['yes'],
        };
        expect(
          await evaluateAudience(app, memberExpression(late), ctx),
        ).toEqual(expected(0, 1, 4, 8, 9));
        expect(
          await evaluateAudience(app, memberExpression(late), {
            ...ctx,
            now: now.add({ hours: 25 }),
          }),
        ).toEqual(expected(0, 1, 3, 4, 8, 9));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'notResponded',
              target: { event: id(802) },
            }),
            ctx,
          ),
        ).toContain(expected(3)[0]);
        expect(
          await evaluateAudience(app, memberExpression(late), {
            ...ctx,
            now: Temporal.Instant.from('2020-01-01T00:00:00Z'),
          }),
        ).toEqual(expected(4));
      });
    },
  );
  dbTest(
    'production targets: all/any, effective modes, strict upcoming and empty sets',
    async ({ freshDb }) => {
      const { app, migrator } = await seeded(freshDb);
      const check = async () =>
        asTenant(app, ORG_A, async () => {
          for (const match of ['all', 'any'] as const)
            for (const upcoming of [false, true]) {
              const target = {
                production: { kind: 'id', id: id(500) } as const,
                match,
                upcoming,
              };
              const yes: Expr = { kind: 'rsvp', target, values: ['yes'] };
              const unanswered: Expr = { kind: 'notResponded', target };
              expect(
                await evaluateAudience(app, memberExpression(yes), ctx),
              ).toEqual(
                match === 'all' ? expected(0) : expected(0, 1, 4, 8, 9),
              );
              expect(
                await evaluateAudience(app, memberExpression(unanswered), ctx),
              ).toEqual(
                match === 'all'
                  ? upcoming
                    ? expected(3, 5, 6, 7, 10, 11)
                    : expected(3, 10, 11)
                  : expected(1, 3, 4, 5, 6, 7, 8, 10, 11),
              );
              const after = {
                ...ctx,
                now: Temporal.Instant.from('2030-01-01T00:00:00Z'),
              };
              if (upcoming) {
                expect(
                  await evaluateAudience(app, memberExpression(yes), after),
                ).toEqual([]);
                expect(
                  await evaluateAudience(
                    app,
                    memberExpression(unanswered),
                    after,
                  ),
                ).toEqual([]);
              }
            }
          // Exactly-at-now is not upcoming: person 2 answered no on the future events and person 0 yes.
          const exact: Expr = {
            kind: 'rsvp',
            target: {
              production: { kind: 'id', id: id(500) },
              match: 'all',
              upcoming: true,
            },
            values: ['yes'],
          };
          expect(
            await evaluateAudience(app, memberExpression(exact), {
              ...ctx,
              now: Temporal.Instant.from('2026-11-19T20:00:00Z'),
            }),
          ).toEqual(expected(0, 1, 3, 4, 8, 9));
        });
      await check();
      // With no production override the Social is still calendar_only via its type.
      await asTenant(migrator, ORG_A, async () => {
        await drizzle({ client: migrator })
          .update(schema.production)
          .set({ invitationModeOverride: null })
          .where(eq(schema.production.id, id(500)));
      });
      await check();
    },
  );
  dbTest(
    'attendance includes leave marks, respects recorded time, and supports both value variants',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        for (const [category, person] of [
          ['present', 0],
          ['partial', 1],
          ['excused', 2],
        ] as const) {
          expect(
            await evaluateAudience(
              app,
              memberExpression({
                kind: 'attended',
                event: id(800),
                values: { categories: [category] },
              }),
              ctx,
            ),
          ).toEqual(expected(person));
        }
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'attended',
              event: id(800),
              values: { valueDefs: [id(611)] },
            }),
            ctx,
          ),
        ).toEqual(expected(1));
        const absent: Expr = {
          kind: 'attended',
          event: id(800),
          values: { categories: ['absent'] },
        };
        expect(
          await evaluateAudience(app, memberExpression(absent), ctx),
        ).toEqual([]);
        expect(
          await evaluateAudience(app, memberExpression(absent), {
            ...ctx,
            now: now.add({ hours: 25 }),
          }),
        ).toEqual(expected(3));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'attended',
              event: id(840),
              values: { categories: ['present'] },
            }),
            ctx,
          ),
        ).toEqual([]);
      });
    },
  );
  dbTest(
    'audition categories and optional/relative seasons, including multiple auditions',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await evaluateAudience(
            app,
            memberExpression({ kind: 'auditionStage', category: 'accepted' }),
            ctx,
          ),
        ).toEqual(expected(3, 4, 5, 8));
        for (const [season, members] of [
          [{ kind: 'id', id: id(451) }, expected(3, 4, 5)],
          [{ kind: 'current' }, expected(3, 4, 5)],
          [{ kind: 'next' }, expected(8)],
          [{ kind: 'previous', n: 1 }, []],
        ] as const)
          expect(
            await evaluateAudience(
              app,
              memberExpression({
                kind: 'auditionStage',
                category: 'accepted',
                season,
              }),
              ctx,
            ),
          ).toEqual(members);
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'auditionStage',
              category: 'scheduled',
              season: { kind: 'previous', n: 1 },
            }),
            ctx,
          ),
        ).toEqual(expected(3));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'auditionStage',
              category: 'accepted',
              season: { kind: 'next' },
            }),
            { ...ctx, now: Temporal.Instant.from('2030-01-01T00:00:00Z') },
          ),
        ).toEqual([]);
      });
    },
  );
  dbTest(
    'expression groups re-evaluate RSVP visibility and relative productions at asOf',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'inGroup',
              group: id(640),
              at: { kind: 'asOf', date: '2026-11-17' },
            }),
            ctx,
          ),
        ).toEqual(expected(0, 1, 3, 4, 8, 9));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'inGroup',
              group: id(640),
              at: { kind: 'asOf', date: '2026-11-15' },
            }),
            ctx,
          ),
        ).toEqual(expected(0, 1, 4, 8, 9));
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'inGroup',
              group: id(641),
              at: { kind: 'asOf', date: '2026-10-01' },
            }),
            ctx,
          ),
        ).toEqual(expected(10));
      });
    },
  );
  dbTest(
    'new operands partition the tenant and foreign definitions fail closed',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        for (const root of [
          roster(),
          { kind: 'rsvp', target: { event: id(802) }, values: ['yes'] },
          { kind: 'notResponded', target: { event: id(802) } },
          {
            kind: 'attended',
            event: id(800),
            values: { categories: ['excused'] },
          },
          { kind: 'auditionStage', category: 'accepted' },
        ] satisfies Expr[]) {
          const members = await evaluateAudience(
            app,
            memberExpression(root),
            ctx,
          );
          const inverse = await evaluateAudience(
            app,
            memberExpression({ kind: 'not', of: root }),
            ctx,
          );
          expect([...members, ...inverse].toSorted()).toEqual(
            peopleIds(ORG_A).toSorted(),
          );
          expect(inverse.filter((id) => members.includes(id))).toEqual([]);
        }
      });
      await asTenant(app, ORG_B, async () => {
        const b = (n: number) => mid(ORG_B, n);
        expect(
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'roster',
              production: { kind: 'id', id: b(500) },
              state: { category: 'on_roster' },
            }),
            { ...ctx, orgId: ORG_B },
          ),
        ).toEqual([0, 6, 7, 9].map((i) => peopleIds(ORG_B)[i]).toSorted());
        for (const root of [
          roster(),
          { kind: 'rsvp', target: { event: id(802) }, values: ['yes'] },
          {
            kind: 'roster',
            production: { kind: 'id', id: b(500) },
            state: { stateDef: id(600) },
          },
          { kind: 'attended', event: b(800), values: { valueDefs: [id(610)] } },
        ] satisfies Expr[]) {
          // A relative ref uses B's catalog; use an explicit foreign production for this case.
          const foreign: Expr =
            root.kind === 'roster' && root.production.kind === 'current'
              ? { ...root, production: { kind: 'id', id: id(500) } }
              : root;
          await expect(
            evaluateAudience(app, memberExpression(foreign), {
              ...ctx,
              orgId: ORG_B,
            }),
          ).rejects.toMatchObject({ code: 'unknownReference' });
        }
      });
    },
  );
  dbTest(
    'all five pipeline presets parse, validate and distinguish near misses',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const members: Record<string, string[]> = {
          nextUndecided: expected(1, 5, 6),
          returners: expected(2, 8),
          joiningAuditionees: expected(3),
          uncommittedAuditionees: expected(4, 5),
          departures: expected(0, 7),
        };
        for (const [name, expr] of Object.entries(pipelinePresets)) {
          expect(parseAudienceExpression(expr).ok).toBe(true);
          const catalog = await loadAudienceCatalog(app, {
            orgId: ORG_A,
            expr,
          });
          expect(validateAudience(expr, catalog)).toEqual([]);
          expect(await evaluateAudience(app, expr, ctx), name).toEqual(
            members[name],
          );
        }
      });
    },
  );
  dbTest(
    'private note canaries never reach catalog, SQL, parameters, members or errors',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const queries = vi.spyOn(app, 'query');
        for (const root of [
          roster(),
          { kind: 'rsvp', target: { event: id(800) }, values: ['yes'] },
          {
            kind: 'attended',
            event: id(800),
            values: { categories: ['present'] },
          },
          { kind: 'auditionStage', category: 'accepted' },
        ] satisfies Expr[]) {
          const expr = memberExpression(root);
          const catalog = await loadAudienceCatalog(app, {
            orgId: ORG_A,
            expr,
          });
          const compiled = compileAudience(
            resolveAudience(expr, { catalog, now }),
            ctx,
          );
          const members = await evaluateAudience(app, expr, ctx);
          expectNoCanaries(
            { catalog, text: compiled.text, params: compiled.params, members },
            noteCanaries,
          );
        }
        try {
          await evaluateAudience(
            app,
            memberExpression({
              kind: 'rsvp',
              target: { event: id(9999) },
              values: ['yes'],
            }),
            ctx,
          );
        } catch (error) {
          expectNoCanaries(error, noteCanaries);
        }
        expectNoCanaries(queries.mock.calls, noteCanaries);
        queries.mockRestore();
      });
    },
  );
});
