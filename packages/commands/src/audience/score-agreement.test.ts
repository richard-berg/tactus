// `attendanceScore` (#119) agrees with #62's attendance policy: the audience of people with exactly N
// absence points is the people the policy engine reports with N points so far.
import { evaluateAudience } from '@tactus/audience';
import { FixedClock } from '@tactus/clock';
import { schema, type Actor } from '@tactus/db';
import {
  ABSENCE_ROUNDING,
  ATTENDANCE_POLICY_PRESETS,
  PolicyEvaluation,
  type Expr,
} from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_EVENT_TYPES,
  ORG_A_SEASONS,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PEOPLE,
  POLICY_PRODUCTIONS,
  seedPolicyScenarios,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect } from 'vitest';
import {
  configureAttendancePolicyCommand,
  evaluateAttendancePolicy,
} from '../attendance/index.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import { context } from '../testing/fixtures.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const STANDALONE = '01920000-0000-7000-8000-00000000d901';
const clock = new FixedClock(SYNTHETIC_NOW);
const inOrg = () => context({ orgId: ORG_A, actor: OPERATOR, clock });
const people = Object.values(POLICY_PEOPLE);

describe('attendanceScore and the attendance policy', () => {
  for (const rounding of ABSENCE_ROUNDING)
    for (const scope of ['production', 'season'] as const)
      dbTest(
        `absence points match the ${scope} scope, rounding ${rounding}`,
        async ({ freshDb }) => {
          const migrator = await freshDb.migrator();
          await seedPolicyScenarios(migrator);
          await asTenant(migrator, ORG_A, async () => {
            const db = drizzle({ client: migrator });
            await db
              .update(schema.orgSettings)
              .set({ absenceRounding: rounding })
              .where(eq(schema.orgSettings.orgId, ORG_A));
            // A tracked standalone event with an absence, which neither counts.
            await db.insert(schema.event).values({
              orgId: ORG_A,
              id: STANDALONE,
              productionId: null,
              eventTypeId: ORG_A_EVENT_TYPES.rehearsal,
              title: 'Synthetic standalone',
              startsAt: SYNTHETIC_NOW.subtract({ hours: 48 }),
              endsAt: SYNTHETIC_NOW.subtract({ hours: 46 }),
              timeZone: 'America/New_York',
              status: 'scheduled',
            });
            await db.insert(schema.attendance).values({
              orgId: ORG_A,
              id: '01920000-0000-7000-8000-00000000d902',
              orgPersonId: POLICY_PEOPLE.soprano5,
              eventId: STANDALONE,
              attendanceValueDefId: ORG_A_ATTENDANCE_VALUES.absent,
              source: 'admin',
              recordedAt: SYNTHETIC_NOW.subtract({ hours: 45 }),
            });
          });
          const pool = freshDb.appPool();
          await runCommand(pool, inOrg(), configureAttendancePolicyCommand, {
            ...ATTENDANCE_POLICY_PRESETS.cantori,
            ensembleId: POLICY_ENSEMBLE,
            scope,
          });
          await withReadTransaction(pool, inOrg(), async (tx) => {
            const policy = PolicyEvaluation.parse(
              await evaluateAttendancePolicy(
                tx,
                { clock, timeTravel: null, orgId: ORG_A },
                {
                  anchorEventId: POLICY_EVENTS.marked.r2,
                  override: { atRiskCountsProjected: false },
                  conditions: [
                    { kind: 'rate', op: 'lt', n: '0.4' },
                    { kind: 'rate', weighted: false, op: 'lt', n: '0.4' },
                  ],
                },
              ),
            );
            expect(policy.scope.kind).toBe(scope);
            const soFar = new Map(
              policy.people.map((p) => [p.orgPersonId, p.pointsSoFar]),
            );
            expect(soFar.get(POLICY_PEOPLE.soprano5)).toBeDefined();
            const scoreScope: Extract<
              Expr,
              { kind: 'attendanceScore' }
            >['scope'] =
              scope === 'production'
                ? {
                    kind: 'production',
                    production: { kind: 'id', id: POLICY_PRODUCTIONS.marked },
                  }
                : {
                    kind: 'season',
                    season: { kind: 'id', id: ORG_A_SEASONS['2026-27'] },
                  };
            for (const [index, weighted] of [true, false].entries()) {
              const members = await evaluateAudience(
                tx,
                {
                  version: 1,
                  root: {
                    kind: 'attendanceScore',
                    scope: scoreScope,
                    measure: 'rate',
                    weighted,
                    op: 'lt',
                    n: 0.4,
                  },
                },
                { orgId: ORG_A, now: SYNTHETIC_NOW },
              );
              const matches = policy.people
                .filter((p) => p.conditions?.results[index]?.matched)
                .map((p) => p.orgPersonId);
              expect(people.filter((p) => members.includes(p))).toEqual(
                people.filter((p) => matches.includes(p)),
              );
            }
            const points = new Set(people.map((p) => soFar.get(p) ?? '0'));
            // More than one distinct score, or the comparison shows little.
            expect(points.size).toBeGreaterThan(1);
            for (const n of points) {
              const members = await evaluateAudience(
                tx,
                {
                  version: 1,
                  root: {
                    kind: 'attendanceScore',
                    scope: scoreScope,
                    measure: 'absencePoints',
                    op: 'eq',
                    n: Number(n),
                  },
                },
                { orgId: ORG_A, now: SYNTHETIC_NOW },
              );
              expect(
                people.filter((p) => members.includes(p)),
                `${n} points`,
              ).toEqual(
                people.filter((p) => Number(soFar.get(p) ?? '0') === Number(n)),
              );
            }
          });
        },
      );
});
