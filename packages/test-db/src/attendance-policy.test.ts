// The attendance policy tables and SQL builders (#62): coverage, isolation, invariant 1, the checks,
// the value list, `policyScopeEvents()`, `policyFacts()`, and `getAttendancePolicy()`.
import { Temporal } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  encodeInstant,
  getAttendancePolicy,
  policyFacts,
  policyScopeEvents,
  schema,
} from '@tactus/db';
import { ESCALATION_SCOPES } from '@tactus/domain';
import { sql } from 'drizzle-orm';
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
