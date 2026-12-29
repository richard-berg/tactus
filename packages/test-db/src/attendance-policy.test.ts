// The attendance policy tables and SQL builders (#62): coverage, isolation, invariant 1, the checks,
// the value list, `policyScopeEvents()`, `policyFacts()`, and `getAttendancePolicy()`.
import { Temporal } from '@tactus/clock';
import {
  attendanceScoreEvents,
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  countedAttendance,
  effectiveRosterCategory,
  effectiveRosterStatuses,
  effectiveSection,
  effectiveSections,
  encodeInstant,
  getAttendancePolicy,
  policyFacts,
  policyScopeEvents,
  policyScores,
  schema,
} from '@tactus/db';
import { ESCALATION_SCOPES } from '@tactus/domain';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_B_ENSEMBLES,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PEOPLE,
  POLICY_PRODUCTIONS,
  seedPolicyScenarios,
  SYNTHETIC_NOW,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';

const LADDER = '01920000-0000-7000-8000-00000000e001';
const LADDER_B = '01920000-0000-7000-8000-00000000e002';
const STEP = '01920000-0000-7000-8000-00000000e011';

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedPolicyScenarios(migrator);
  return { migrator, app: await freshDb.app() };
}

const insertLadder = (
  client: Client,
  values: Partial<typeof schema.escalationLadder.$inferInsert> = {},
) =>
  drizzle({ client })
    .insert(schema.escalationLadder)
    .values({
      orgId: ORG_A,
      id: LADDER,
      ensembleId: POLICY_ENSEMBLE,
      name: 'Synthetic ladder',
      scope: 'production',
      ...values,
    });

const insertStep = (
  client: Client,
  values: Partial<typeof schema.escalationStep.$inferInsert> = {},
) =>
  drizzle({ client })
    .insert(schema.escalationStep)
    .values({
      orgId: ORG_A,
      id: STEP,
      ladderId: LADDER,
      position: 1,
      threshold: '2',
      name: 'Synthetic step',
      guidance: '',
      ...values,
    });

const fails = (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toMatchObject({ cause: { code } });

describe('escalation_ladder and escalation_step', () => {
  dbTest('pass the schema, RLS, and audit checks', async ({ freshDb }) => {
    const { migrator } = await seeded(freshDb);
    expect(checkSchema(schema)).toEqual([]);
    expect(await checkRlsCoverage(migrator)).toEqual([]);
    expect(await checkAuditCoverage(migrator)).toEqual([]);
  });

  dbTest('invariant 1 and isolation', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await fails(
      asTenant(app, ORG_A, () =>
        insertLadder(app, { ensembleId: ORG_B_ENSEMBLES.chorus }),
      ),
      FOREIGN_KEY_VIOLATION,
    );
    await asTenant(app, ORG_B, () =>
      insertLadder(app, {
        orgId: ORG_B,
        id: LADDER_B,
        ensembleId: ORG_B_ENSEMBLES.chorus,
      }),
    );
    await fails(
      asTenant(app, ORG_A, () => insertStep(app, { ladderId: LADDER_B })),
      FOREIGN_KEY_VIOLATION,
    );
    await asTenant(app, ORG_A, async () => {
      await insertLadder(app);
      await insertStep(app);
    });
    for (const [orgId, ladders, steps] of [
      [ORG_A, [LADDER], [STEP]],
      [ORG_B, [LADDER_B], []],
    ] as const) {
      await asTenant(app, orgId, async () => {
        const db = drizzle({ client: app });
        const rows = await db.select().from(schema.escalationLadder);
        expect(rows.map((r) => r.id)).toEqual(ladders);
        const stepRows = await db.select().from(schema.escalationStep);
        expect(stepRows.map((r) => r.id)).toEqual(steps);
      });
    }
    // Another org's ensemble reads as having no ladder.
    await asTenant(app, ORG_B, async () => {
      const db = drizzle({ client: app });
      expect(await getAttendancePolicy(db, POLICY_ENSEMBLE)).toBeNull();
    });
  });

  dbTest('the checks and unique keys', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    const ladder = (
      values: Parameters<typeof insertLadder>[1],
      code = CHECK_VIOLATION,
    ) =>
      fails(
        asTenant(app, ORG_A, () => insertLadder(app, values)),
        code,
      );
    await ladder({ scope: 'year' });
    await ladder({ windowDays: 7 });
    await ladder({ scope: 'rolling_window' });
    await ladder({ scope: 'rolling_window', windowDays: 0 });
    await ladder({ scope: 'rolling_window', windowDays: 367 });
    await ladder({ atRiskThreshold: '0' });
    await ladder({ atRiskThreshold: '-1' });
    await asTenant(app, ORG_A, () =>
      insertLadder(app, { scope: 'rolling_window', windowDays: 366 }),
    );
    await ladder({ id: LADDER_B }, UNIQUE_VIOLATION);
    await fails(
      asTenant(app, ORG_A, () => insertStep(app, { threshold: '0' })),
      CHECK_VIOLATION,
    );
    await fails(
      asTenant(app, ORG_A, () => insertStep(app, { threshold: '-2' })),
      CHECK_VIOLATION,
    );
    await asTenant(app, ORG_A, () => insertStep(app));
    await fails(
      asTenant(app, ORG_A, () => insertStep(app, { id: LADDER_B })),
      UNIQUE_VIOLATION,
    );
  });

  dbTest('the scope check lists ESCALATION_SCOPES', async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    const { rows } = await migrator.query<{ def: string }>(
      `select pg_get_constraintdef(oid) as def from pg_constraint
         where conname = 'escalation_ladder_scope_check'`,
    );
    expect(
      [...(rows[0]?.def ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]),
    ).toEqual([...ESCALATION_SCOPES]);
  });
});

describe('policy SQL builders', () => {
  dbTest(
    'policyFacts() reads marks and RSVPs as of its instant, which may be a column',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const scopeEvents = policyScopeEvents({
        scope: 'production',
        anchorEventId: POLICY_EVENTS.marked.r1,
        at: SYNTHETIC_NOW,
        windowDays: null,
      });
      const at = (s: string) => Temporal.Instant.from(s);
      const facts = (when: Temporal.Instant) =>
        asTenant(app, ORG_A, async () => {
          const bound = policyFacts({
            scopeEvents,
            at: when,
            rounding: 'floor',
          });
          const column = sql`(select ${encodeInstant(when)}::timestamptz as t) as clock
            cross join lateral ${policyFacts({
              scopeEvents,
              at: sql`clock.t`,
              rounding: sql`'floor'::text`,
            })}`;
          const db = drizzle({ client: app });
          const where = sql`where f.org_person_id = ${POLICY_PEOPLE.soprano5}
            and f.event_id = ${POLICY_EVENTS.marked.r2}`;
          const columns = sql`f.expected, f.phase, f.rsvp_value, f.rsvp_prior,
            f.mark_points`;
          const a = await db.execute(
            sql`select ${columns} from ${bound} f ${where}`,
          );
          const b = await db.execute(
            sql`select ${columns} from ${column} as f ${where}`,
          );
          expect(b.rows).toEqual(a.rows);
          return a.rows;
        });
      expect(await facts(at('2026-09-30T00:00:00Z'))).toEqual([
        {
          expected: true,
          phase: 'future',
          rsvp_value: null,
          rsvp_prior: false,
          mark_points: null,
        },
      ]);
      expect(await facts(at('2026-10-15T23:00:00Z'))).toEqual([
        {
          expected: true,
          phase: 'in_progress',
          rsvp_value: 'no',
          rsvp_prior: true,
          mark_points: null,
        },
      ]);
      expect((await facts(at('2026-10-16T02:00:00Z')))[0]).toMatchObject({
        phase: 'past',
      });
    },
  );

  dbTest('see only the tenant’s rows', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await asTenant(app, ORG_B, async () => {
      const { rows } = await drizzle({ client: app }).execute(
        sql`select * from ${policyScopeEvents({
          scope: 'season',
          anchorEventId: POLICY_EVENTS.marked.r1,
          at: SYNTHETIC_NOW,
          windowDays: null,
        })} s`,
      );
      expect(rows).toEqual([]);
    });
  });
});

/** Rows of a builder, in the current tenant. */
const rowsFrom = async (app: Client, from: SQL) =>
  (await drizzle({ client: app }).execute(sql`select * from ${from} r`)).rows;

/** Rows in a stable order, for comparing two queries. */
const sorted = (rows: Record<string, unknown>[]) =>
  rows.map((row) => JSON.stringify(row)).toSorted();

describe('the builders #119 composes', () => {
  const orgA = sql`${ORG_A}::uuid`;
  const orgB = sql`${ORG_B}::uuid`;
  const marked = POLICY_EVENTS.marked;

  dbTest(
    'attendanceScoreEvents() takes a production’s or a range’s counted events that have started',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const events = async (
          scope: Parameters<typeof attendanceScoreEvents>[0]['scope'],
          orgId = orgA,
        ) =>
          (
            await rowsFrom(
              app,
              attendanceScoreEvents({ scope, at: SYNTHETIC_NOW, orgId }),
            )
          )
            .map((row) => row['event_id'])
            .toSorted();
        const production = { production: POLICY_PRODUCTIONS.marked };
        // Not the future one; the one in progress has started.
        expect(await events(production)).toEqual(
          [marked.r1, marked.r2, marked.now].toSorted(),
        );
        const from = Temporal.Instant.from('2026-10-08T23:00:00Z');
        const to = Temporal.Instant.from('2026-10-10T14:00:00Z');
        // `from` is included and `to` isn't.
        expect(await events({ range: { from, to } })).toContain(marked.r1);
        expect(await events({ range: { from, to } })).not.toContain(
          POLICY_EVENTS.retreat.retreat,
        );
        expect(await events({ range: null })).toEqual([]);
        expect(await events({ production: null })).toEqual([]);
        expect(await events(production, orgB)).toEqual([]);
      });
    },
  );

  dbTest(
    'production and range scores and counted marks share the production cancellation cutoff',
    async ({ freshDb }) => {
      const { app, migrator } = await seeded(freshDb);
      const production = POLICY_PRODUCTIONS.marked;
      const from = Temporal.Instant.from('2026-10-08T23:00:00Z');
      await asTenant(migrator, ORG_A, () =>
        migrator.query(
          `update production set state = 'cancelled', cancelled_at = '2026-10-15T23:00:00Z'
        where org_id = $1 and id = $2`,
          [ORG_A, production],
        ),
      );
      await asTenant(app, ORG_A, async () => {
        for (const scope of [
          { production },
          { range: { from, to: SYNTHETIC_NOW } },
        ]) {
          const events = await rowsFrom(
            app,
            attendanceScoreEvents({ scope, at: SYNTHETIC_NOW, orgId: orgA }),
          );
          expect(
            events
              .filter((e) => e['production_id'] === production)
              .map((e) => e['event_id']),
          ).toEqual([marked.r1]);
        }
        const marks = await rowsFrom(
          app,
          countedAttendance({
            orgId: orgA,
            orgPersonId: POLICY_PEOPLE.soprano1,
          }),
        );
        expect(marks.map((m) => m['event_id'])).toEqual([marked.r1]);
      });
    },
  );

  dbTest(
    'policyScores() scores marks and unmarked past absences',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const scopeEvents = attendanceScoreEvents({
          scope: { production: POLICY_PRODUCTIONS.marked },
          at: SYNTHETIC_NOW,
          orgId: orgA,
        });
        const scores = (orgPersonId: string, orgId = orgA) =>
          rowsFrom(
            app,
            policyScores({
              scopeEvents,
              at: SYNTHETIC_NOW,
              rounding: 'none',
              orgPersonId,
              orgId,
            }),
          );
        // No marks: absent at both past rehearsals, nothing for the one in progress.
        const unmarked = await scores(POLICY_PEOPLE.soprano5);
        expect(unmarked.map((row) => row['event_id']).toSorted()).toEqual(
          [marked.r1, marked.r2].toSorted(),
        );
        for (const row of unmarked) {
          expect(Number(row['credit'])).toBe(0);
          expect(Number(row['points'])).toBe(1);
        }
        const present = await scores(POLICY_PEOPLE.partial1);
        expect(present).toHaveLength(1);
        expect(Number(present[0]?.['credit'])).toBe(1);
        expect(await scores(POLICY_PEOPLE.soprano5, orgB)).toEqual([]);
      });
    },
  );

  dbTest(
    'an orgId filter changes no rows in the tenant and finds none of another’s',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const scopeEvents = attendanceScoreEvents({
          scope: { production: POLICY_PRODUCTIONS.marked },
          at: SYNTHETIC_NOW,
          orgId: orgA,
        });
        const facts = { scopeEvents, at: SYNTHETIC_NOW };
        for (const build of [
          (orgId?: SQL) =>
            effectiveRosterStatuses(orgId === undefined ? {} : { orgId }),
          (orgId?: SQL) =>
            effectiveSections(orgId === undefined ? {} : { orgId }),
          (orgId?: SQL) =>
            countedAttendance(orgId === undefined ? {} : { orgId }),
          (orgId?: SQL) =>
            policyFacts({
              ...facts,
              rounding: 'floor',
              ...(orgId === undefined ? {} : { orgId }),
            }),
        ]) {
          const all = await rowsFrom(app, build());
          expect(all.length).toBeGreaterThan(0);
          expect(sorted(await rowsFrom(app, build(orgA)))).toEqual(sorted(all));
          expect(await rowsFrom(app, build(orgB))).toEqual([]);
        }
        // `orgPersonId` keeps exactly that person's rows.
        const own = (
          await rowsFrom(app, policyFacts({ ...facts, rounding: 'floor' }))
        ).filter((row) => row['org_person_id'] === POLICY_PEOPLE.soprano1);
        const filtered = await rowsFrom(
          app,
          policyFacts({
            ...facts,
            rounding: 'floor',
            orgPersonId: POLICY_PEOPLE.soprano1,
          }),
        );
        expect(own.length).toBeGreaterThan(0);
        expect(sorted(filtered)).toEqual(sorted(own));
        const category = async (orgId: SQL) =>
          (
            await drizzle({ client: app }).execute(
              sql`select ${effectiveRosterCategory(POLICY_PEOPLE.soprano1, marked.r1, undefined, orgId)} as category,
                ${effectiveSection(POLICY_PEOPLE.soprano1, POLICY_PRODUCTIONS.marked, orgId)} as section`,
            )
          ).rows[0];
        expect(await category(orgA)).toMatchObject({ category: 'on_roster' });
        expect(await category(orgB)).toEqual({ category: null, section: null });
      });
    },
  );
});
