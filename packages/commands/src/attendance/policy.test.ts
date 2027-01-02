// The attendance policy engine (#62): parity with cantori-attendance on synthetic scenarios,
// projections, scopes, time travel, exactness, `attendance_policy.configure`, and no leaks.
import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import {
  getAttendancePolicy,
  MIGRATIONS_FOLDER,
  schema,
  sensitiveColumns,
  uuidv7,
  type Actor,
} from '@tactus/db';
import {
  ATTENDANCE_POLICY_PRESETS,
  PolicyEvaluation,
  type AttendanceCondition,
  type AttendancePolicyInput,
} from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_ENSEMBLES,
  ORG_A_EVENT_TYPES,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_A_ROSTER_STATES,
  ORG_A_SEASON_STARTS,
  ORG_B,
  ORG_B_ENSEMBLES,
  ORG_B_EVENTS,
  PERSON_LINKED,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PEOPLE,
  POLICY_PRODUCTIONS,
  seedLeave,
  seedPolicyScenarios,
  SYNTHETIC_EVENTS,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_POLICY_EVENTS,
  withNow,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Client, Pool } from 'pg';
import { describe, expect, test, vi } from 'vitest';
import type { CommandContext } from '../context.ts';
import { defineCommand } from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
  TimeTravelActiveError,
} from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import {
  setEventStatusCommand,
  transitionProductionCommand,
} from '../schedule/index.ts';
import { context } from '../testing/fixtures.ts';
import {
  configureAttendancePolicyCommand,
  evaluateAttendancePolicy,
  recordRsvpCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const H = POLICY_PEOPLE;
const E = POLICY_EVENTS;
const V = ORG_A_ATTENDANCE_VALUES;
const CANTORI = ATTENDANCE_POLICY_PRESETS.cantori;
const WINTER = ORG_A_EVENTS.winter;
const [A_LIN] = ORG_A_PEOPLE.map((p) => p.id) as [string];

const at = (s: string) => Temporal.Instant.from(s);

const inOrg = (overrides: Partial<CommandContext> = {}): CommandContext =>
  context({ orgId: ORG_A, actor: OPERATOR, ...overrides });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedPolicyScenarios(migrator);
  return { migrator, pool: freshDb.appPool() };
}

const query = <T>(migrator: Client, text: string, params: unknown[] = []) =>
  asTenant(migrator, ORG_A, async () => {
    const { rows } = await migrator.query(text, params);
    return rows as T[];
  });

const configure = (
  pool: Pool,
  patch: Partial<AttendancePolicyInput> & {
    effectiveAt?: string;
    adoptProductionIds?: string[];
  } = {},
  ensembleId: string = POLICY_ENSEMBLE,
  ctx: CommandContext = inOrg(),
) =>
  runCommand(pool, ctx, configureAttendancePolicyCommand, {
    ...CANTORI,
    ensembleId,
    ...patch,
  });

async function evaluate(
  pool: Pool,
  anchorEventId: string,
  opts: {
    now?: Temporal.Instant;
    conditions?: readonly AttendanceCondition[];
    override?: {
      atRiskThreshold?: string | null;
      atRiskCountsProjected?: boolean;
    };
  } = {},
) {
  const time = timeContext(
    new FixedClock(SYNTHETIC_NOW),
    opts.now ? { instant: opts.now } : null,
  );
  const result = await withReadTransaction(pool, inOrg(time), (tx) =>
    evaluateAttendancePolicy(
      tx,
      { ...time, orgId: ORG_A },
      {
        anchorEventId,
        ...(opts.conditions ? { conditions: opts.conditions } : {}),
        ...(opts.override ? { override: opts.override } : {}),
      },
    ),
  );
  return PolicyEvaluation.parse(result);
}

const person = (result: PolicyEvaluation, orgPersonId: string) => {
  const found = result.people.find((p) => p.orgPersonId === orgPersonId);
  if (!found) throw new Error('person is not in the evaluation');
  return found;
};

const totals = (result: PolicyEvaluation, orgPersonId: string) => {
  const p = person(result, orgPersonId);
  return [p.pointsSoFar, p.pointsProjected, p.pointsTotal];
};

/** `[eventId, kind, unmarked, points, pointsAfter, stepPosition]` per absence. */
const absences = (result: PolicyEvaluation, orgPersonId: string) =>
  person(result, orgPersonId).absences.map((a) => [
    a.eventId,
    a.kind,
    a.unmarked,
    a.points,
    a.pointsAfter,
    a.stepPosition,
  ]);

/** Adds rows as the migrator: an event of the policy rehearsal shape. */
async function addEvent(
  migrator: Client,
  values: Partial<typeof schema.event.$inferInsert> & {
    id: string;
    startsAt: Temporal.Instant;
  },
) {
  const [base] = SYNTHETIC_POLICY_EVENTS;
  if (!base) throw new Error('no base event');
  await asTenant(migrator, ORG_A, () =>
    drizzle({ client: migrator })
      .insert(schema.event)
      .values({
        ...base,
        endsAt: values.startsAt.add({ hours: 2 }),
        ...values,
      }),
  );
}

const addMark = (
  migrator: Client,
  orgPersonId: string,
  eventId: string,
  attendanceValueDefId: string,
  recordedAt: Temporal.Instant = SYNTHETIC_NOW,
  attendanceNote: string | null = null,
) =>
  asTenant(migrator, ORG_A, () =>
    drizzle({ client: migrator })
      .insert(schema.attendance)
      .values({
        orgId: ORG_A,
        id: uuidv7(new FixedClock(SYNTHETIC_NOW)),
        orgPersonId,
        eventId,
        attendanceValueDefId,
        source: 'admin',
        attendanceNote,
        recordedAt,
      }),
  );

const addRsvp = (
  migrator: Client,
  orgPersonId: string,
  eventId: string,
  value: string,
  recordedAt: Temporal.Instant = at('2026-10-20T12:00:00Z'),
) =>
  asTenant(migrator, ORG_A, () =>
    drizzle({ client: migrator })
      .insert(schema.rsvp)
      .values({
        orgId: ORG_A,
        id: uuidv7(new FixedClock(SYNTHETIC_NOW)),
        orgPersonId,
        eventId,
        value,
        source: 'self',
        recordedAt,
      }),
  );

describe('parity with cantori-attendance', () => {
  dbTest(
    'Late is free, a future partial projects nothing, and a no projects 1',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await configure(pool);
      const result = await evaluate(pool, E.lateFree.r3);
      expect(totals(result, H.alto1)).toEqual(['2', '1', '3']);
      expect(person(result, H.alto1)).toMatchObject({
        flagged: [{ attendanceValueDefId: V.late, count: 1 }],
        stepPosition: 1,
        atRisk: true,
        expectedEventIds: [
          E.lateFree.r1,
          E.lateFree.r2,
          E.lateFree.r3,
          E.lateFree.f1,
          E.lateFree.f2,
        ],
      });
      expect(absences(result, H.alto1)).toEqual([
        [E.lateFree.r1, 'awol', false, '1', '1', null],
        [E.lateFree.r2, 'awol', false, '1', '2', 1],
      ]);
    },
  );

  dbTest(
    'the retreat weighs 2: Absent scores 2, Partial 1, and pointsAfter jumps by 2',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await configure(pool);
      const result = await evaluate(pool, E.retreat.retreat);
      expect(person(result, H.bass1).pointsSoFar).toBe('2');
      expect(person(result, H.bass2).pointsSoFar).toBe('1');
      expect(absences(result, H.bass3).map((a) => [a[3], a[4], a[5]])).toEqual([
        ['1', '1', null],
        ['2', '3', 2],
      ]);
      expect(result.events.map((e) => [e.eventId, e.weight, e.phase])).toEqual([
        [E.retreat.r1, expect.stringMatching(/^1(\.00)?$/), 'past'],
        [E.retreat.retreat, expect.stringMatching(/^2(\.00)?$/), 'past'],
      ]);
    },
  );

  dbTest(
    'at risk at 3: with and without projected absences',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await configure(pool);
      const five = [H.tenor1, H.tenor2, H.tenor3, H.tenor4, H.tenor5];
      const result = await evaluate(pool, E.atRisk.r4);
      expect(
        five.map((id) => {
          const p = person(result, id);
          return [p.pointsSoFar, p.pointsProjected, p.atRisk];
        }),
      ).toEqual([
        ['4', '0', true],
        ['2', '0', false],
        ['3', '0', true],
        ['1', '2', true],
        ['0', '2', false],
      ]);
      expect(result.atRisk).toEqual({
        threshold: '3',
        countsProjected: true,
      });

      const soFar = await evaluate(pool, E.atRisk.r4, {
        override: { atRiskCountsProjected: false },
      });
      expect(five.filter((id) => person(soFar, id).atRisk)).toEqual([
        H.tenor1,
        H.tenor3,
      ]);

      const higher = await evaluate(pool, E.atRisk.r4, {
        override: { atRiskThreshold: '4' },
      });
      expect(five.filter((id) => person(higher, id).atRisk)).toEqual([
        H.tenor1,
      ]);
      const none = await evaluate(pool, E.atRisk.r4, {
        override: { atRiskThreshold: null },
      });
      expect(none.people.filter((p) => p.atRisk)).toEqual([]);

      // The ladder's own flag applies when nothing overrides it.
      await configure(pool, {
        atRiskCountsProjected: false,
        adoptProductionIds: [POLICY_PRODUCTIONS.atRisk],
      });
      const ladder = await evaluate(pool, E.atRisk.r4);
      expect(five.filter((id) => person(ladder, id).atRisk)).toEqual([
        H.tenor1,
        H.tenor3,
      ]);
    },
  );

  dbTest('ordinal and step', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    await configure(pool);
    const result = await evaluate(pool, E.atRisk.r4);
    expect(absences(result, H.tenor1).map((a) => [a[4], a[5]])).toEqual([
      ['1', null],
      ['2', 1],
      ['3', 2],
      ['4', 3],
    ]);
    expect(person(result, H.tenor1).stepPosition).toBe(3);
  });

  dbTest(
    'marked vs. AWOL, and unmarked absences; an in-progress event scores nothing',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await configure(pool);
      const result = await evaluate(pool, E.marked.r2);
      const kinds = (id: string) =>
        absences(result, id).map((a) => [a[0], a[1], a[2], a[3]]);
      expect(kinds(H.soprano1)).toEqual([[E.marked.r1, 'marked', false, '1']]);
      expect(kinds(H.soprano2)).toEqual([[E.marked.r1, 'awol', false, '1']]);
      expect(kinds(H.soprano3)).toEqual([[E.marked.r1, 'awol', false, '1']]);
      expect(kinds(H.soprano4)).toEqual([[E.marked.r1, 'marked', false, '1']]);
      expect(kinds(H.soprano5)).toEqual([
        [E.marked.r1, 'awol', true, '1'],
        [E.marked.r2, 'marked', true, '1'],
      ]);
      expect(totals(result, H.soprano5)).toEqual(['2', '0', '2']);
      expect(person(result, H.soprano5).expectedEventIds).toContain(
        E.marked.now,
      );
      expect(result.events.map((e) => e.phase)).toEqual([
        'past',
        'past',
        'in_progress',
        'future',
      ]);
      expect(result.people.map((p) => p.orgPersonId)).toEqual(
        result.people.map((p) => p.orgPersonId).toSorted(),
      );
    },
  );

  for (const timeTravel of [null, { instant: at('2026-10-16T12:00:00Z') }]) {
    dbTest(
      `events and scores share a snapshot across cancellation${timeTravel ? ' under time travel' : ''}`,
      async ({ freshDb }) => {
        const { pool } = await seeded(freshDb);
        // Keep the policy active for both snapshot instants.
        await configure(pool, { effectiveAt: '2026-10-01T00:00:00Z' });
        const { r1, r2, now, f1 } = E.marked;
        const eventIds = [r1, r2, now, f1];
        const instant = timeTravel?.instant ?? SYNTHETIC_NOW;
        const time = timeContext(new FixedClock(SYNTHETIC_NOW), timeTravel);
        const before = await evaluate(pool, r2, { now: instant });
        const during = await withReadTransaction(pool, inOrg(time), (tx) => {
          // Drizzle executes lazily. Once either events or facts return r1,
          // commit its cancellation on a second connection before continuing.
          const execute = tx.execute.bind(tx);
          const spy = vi.spyOn(tx, 'execute');
          spy.mockImplementation((query) => {
            const statement = execute(query);
            const read = statement.execute;
            statement.execute = async () => {
              const result = await read();
              if (result.rows.some((row) => row.event_id === r1)) {
                spy.mockRestore();
                await runCommand(pool, inOrg(), setEventStatusCommand, {
                  eventId: r1,
                  status: 'cancelled',
                });
              }
              return result;
            };
            return statement;
          });
          return evaluateAttendancePolicy(
            tx,
            { ...time, orgId: ORG_A },
            { anchorEventId: r2 },
          );
        });

        const id = H.soprano5;
        expect(during.events.map((event) => event.eventId)).toEqual(eventIds);
        expect(person(during, id).expectedEventIds).toEqual(eventIds);
        expect(absences(during, id)).toEqual([
          [r1, 'awol', true, '1', '1', null],
          [r2, 'marked', true, '1', '2', 1],
        ]);
        expect(totals(during, id)).toEqual(['2', '0', '2']);
        expect(person(during, id).stepPosition).toBe(1);
        expect(during).toEqual(before);

        const after = await evaluate(pool, r2, { now: instant });
        expect(after.events.map((event) => event.eventId)).toEqual([
          r2,
          now,
          f1,
        ]);
        expect(person(after, id).expectedEventIds).toEqual([r2, now, f1]);
        expect(absences(after, id)).toEqual([
          [r2, 'marked', true, '1', '1', null],
        ]);
        expect(totals(after, id)).toEqual(['1', '0', '1']);
        expect(person(after, id).stepPosition).toBeNull();
      },
    );
  }

  dbTest(
    'an unmarked absence at the retreat scores the full weight',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await query(
        migrator,
        'delete from attendance where org_person_id = $1 and event_id = $2',
        [H.bass3, E.retreat.retreat],
      );
      const result = await evaluate(pool, E.retreat.retreat);
      expect(absences(result, H.bass3)[1]).toEqual([
        E.retreat.retreat,
        'awol',
        true,
        '2',
        '3',
        null,
      ]);
    },
  );

  dbTest(
    'a no recorded exactly at the start is prior; a microsecond later is not',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const start = SYNTHETIC_POLICY_EVENTS.find(
        (e) => e.id === E.marked.r1,
      )?.startsAt;
      if (!start) throw new Error('no event');
      await addRsvp(migrator, H.soprano2, E.marked.r1, 'no', start);
      const kind = async () =>
        absences(await evaluate(pool, E.marked.r2), H.soprano2)[0]?.[1];
      expect(await kind()).toBe('marked');
      await query(
        migrator,
        `update rsvp set recorded_at = recorded_at + interval '1 microsecond'
         where org_person_id = $1 and event_id = $2`,
        [H.soprano2, E.marked.r1],
      );
      expect(await kind()).toBe('awol');
    },
  );

  dbTest('a mark at an in-progress event scores', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await addMark(migrator, H.soprano2, E.marked.now, V.absent);
    const result = await evaluate(pool, E.marked.now);
    expect(person(result, H.soprano2).pointsSoFar).toBe('2');
  });

  dbTest(
    'Maybes are never expected or at risk, but their marks count',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await configure(pool);
      const result = await evaluate(pool, E.marked.r2, {
        override: { atRiskThreshold: '1' },
      });
      expect(person(result, H.maybe1)).toMatchObject({
        expectedEventIds: [],
        pointsSoFar: '2',
        atRisk: false,
      });
      expect(absences(result, H.maybe1).map((a) => [a[0], a[2]])).toEqual([
        [E.marked.r1, false],
        [E.marked.r2, false],
      ]);
      expect(person(result, H.soprano2).atRisk).toBe(true);
    },
  );

  dbTest('per-date casting removes one rehearsal', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const result = await evaluate(pool, E.marked.r2);
    expect(person(result, H.partial1)).toMatchObject({
      expectedEventIds: [E.marked.r1, E.marked.now, E.marked.f1],
      pointsSoFar: '0',
      absences: [],
    });
  });

  dbTest('a missing ladder still tallies', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const result = await evaluate(pool, E.atRisk.r4);
    expect(result.ladder).toBeNull();
    expect(result.scope).toMatchObject({
      kind: 'production',
      productionId: POLICY_PRODUCTIONS.atRisk,
    });
    expect(result.atRisk.threshold).toBeNull();
    expect(person(result, H.tenor1)).toMatchObject({
      pointsSoFar: '4',
      stepPosition: null,
      atRisk: false,
    });
    expect(result.asOf).toBe('2026-10-31 12:34:56.123456+00');
  });
});

describe('attendance conditions', () => {
  dbTest(
    'explains points, rates and mandatory absences on the same facts without changing the ladder',
    async ({ freshDb }) => {
      const { pool, migrator } = await seeded(freshDb);
      await configure(pool);
      const { r1, retreat } = E.retreat;
      await query(
        migrator,
        "update production set invitation_mode_override = 'must_attend' where org_id = $1 and id = $2",
        [ORG_A, POLICY_PRODUCTIONS.retreat],
      );
      await query(
        migrator,
        "update event set invitation_mode_override = 'rsvp' where org_id = $1 and id = $2",
        [ORG_A, r1],
      );
      const ordinary = await evaluate(pool, retreat);
      const conditions: AttendanceCondition[] = [
        {
          kind: 'and',
          of: [
            { kind: 'absencePoints', op: 'gte', n: '2' },
            { kind: 'rate', op: 'lt', n: '0.4' },
            {
              kind: 'absences',
              mandatoryOnly: true,
              category: 'awol',
              op: 'eq',
              n: 1,
            },
          ],
        },
        { kind: 'rate', weighted: false, op: 'lt', n: '0.4' },
        { kind: 'consecutiveAbsences', run: 'current', op: 'gte', n: 2 },
      ];
      const result = await evaluate(pool, retreat, { conditions });
      const singer = person(result, H.bass1);
      expect(singer.conditions?.results.map((r) => r.matched)).toEqual([
        true,
        false,
        false,
      ]);
      expect(singer.conditions?.evidence).toEqual([
        { numerator: '2', denominator: '1', eventIds: [retreat] },
        { numerator: '1', denominator: '3', eventIds: [r1, retreat] },
        { numerator: '1', denominator: '1', eventIds: [retreat] },
        { numerator: '1', denominator: '2', eventIds: [r1, retreat] },
        { numerator: '1', denominator: '1', eventIds: [retreat] },
      ]);
      expect(
        person(result, H.bass2).conditions?.results.map((r) => r.matched),
      ).toEqual([false, false, false]);
      expect(
        person(result, H.bass3).conditions?.results.map((r) => r.matched),
      ).toEqual([true, true, true]);
      for (const singer of result.people) delete singer.conditions;
      expect(result).toEqual(ordinary);
      await expect(
        evaluate(pool, ORG_B_EVENTS.winter.concert, { conditions }),
      ).rejects.toBeInstanceOf(CommandNotFound);
    },
  );

  dbTest(
    'returns a fixed validation error before recursing into a cycle',
    async ({ freshDb }) => {
      const cycle: AttendanceCondition = { kind: 'or', of: [] };
      cycle.of.push(cycle);
      await expect(
        evaluate(freshDb.appPool(), E.retreat.r1, { conditions: [cycle] }),
      ).rejects.toMatchObject({
        code: 'invalid_input',
        issues: [{ path: ['conditions'], code: 'invalid_conditions' }],
      });
    },
  );
});

describe('attendance scoring cutoffs', () => {
  const { r1, r2 } = E.marked;
  const productionId = POLICY_PRODUCTIONS.marked;
  const cancel = (pool: Pool, when: Temporal.Instant) =>
    runCommand(
      pool,
      inOrg({ clock: new FixedClock(when) }),
      transitionProductionCommand,
      {
        productionId,
        to: 'cancelled',
      },
    );
  const reopen = (pool: Pool, when: Temporal.Instant) =>
    runCommand(
      pool,
      inOrg({ clock: new FixedClock(when) }),
      transitionProductionCommand,
      {
        productionId,
        to: 'confirmed',
        backward: true,
      },
    );
  const answer = (
    pool: Pool,
    orgPersonId: string,
    value: 'yes' | 'no',
    recordedAt: string,
    note?: string,
  ) =>
    runCommand(pool, inOrg(), recordRsvpCommand, {
      orgPersonId,
      eventId: r1,
      value,
      recordedAt,
      note,
    });
  const kind = (result: PolicyEvaluation, id: string) =>
    person(result, id).absences.find((a) => a.eventId === r1)?.kind;
  const before = '2026-10-08T22:59:59Z';
  const after = '2026-10-27T12:00:00Z';

  dbTest(
    'explains notice, imported answers, unmarked streaks and the cancellation cutoff without notes',
    async ({ freshDb }) => {
      const { pool, migrator } = await seeded(freshDb);
      const note = canary('rsvp-note');
      const privateNote = canary('attendance-note');
      await query(
        migrator,
        'update attendance set attendance_note = $1 where org_id = $2 and event_id = $3',
        [privateNote, ORG_A, r1],
      );
      await answer(pool, H.soprano2, 'no', before);
      await answer(pool, H.soprano2, 'no', after, note);
      const conditions: AttendanceCondition[] = [
        { kind: 'absences', category: 'marked', op: 'gte', n: 1 },
        { kind: 'absences', category: 'unmarked', op: 'eq', n: 2 },
        { kind: 'consecutiveAbsences', run: 'current', op: 'gte', n: 2 },
      ];
      const read = () => evaluate(pool, r1, { conditions });
      const matches = (result: PolicyEvaluation, id: string) =>
        person(result, id).conditions?.results.map((r) => r.matched);
      const result = await read();
      expectNoCanaries(result, [note, privateNote]);
      expect(matches(result, H.soprano2)).toEqual([true, false, false]);
      expect(matches(result, H.soprano3)).toEqual([false, false, false]);
      expect(matches(result, H.soprano4)).toEqual([true, false, false]);
      expect(matches(result, H.soprano5)).toEqual([true, true, true]);
      await cancel(pool, at('2026-10-15T23:00:00Z'));
      const cancelled = await read();
      expect(matches(cancelled, H.soprano5)).toEqual([false, false, false]);
      expect(
        person(cancelled, H.soprano5).conditions?.evidence[1]?.eventIds,
      ).toEqual([r1]);
    },
  );

  dbTest(
    'saving a no preserves prior notice, but the latest save controls visibility and write order',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const id = H.soprano2;
      const note = canary('rsvp-note');
      await answer(pool, id, 'no', before);
      await answer(pool, id, 'no', after, note);
      expect(await answer(pool, id, 'yes', '2026-10-20T12:00:00Z')).toEqual({
        outcome: 'superseded',
      });
      const result = await evaluate(pool, r1);
      expect(kind(result, id)).toBe('marked');
      expectNoCanaries(result, [note]);
      expect(
        kind(
          await evaluate(pool, r1, {
            now: at(after).subtract({ microseconds: 1 }),
          }),
          id,
        ),
      ).toBe('awol');
      expect(kind(await evaluate(pool, r1, { now: at(after) }), id)).toBe(
        'marked',
      );

      // A new no after actually changing the answer is late, even on a timestamp tie.
      await answer(pool, id, 'yes', after);
      await answer(pool, id, 'no', after);
      expect(kind(await evaluate(pool, r1), id)).toBe('awol');
    },
  );

  dbTest(
    'an imported no keeps its scoring exception through note edits only',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const id = H.soprano4;
      await answer(pool, id, 'no', after, 'Synthetic note');
      await answer(pool, id, 'no', '2026-10-28T12:00:00Z');
      expect(kind(await evaluate(pool, r1), id)).toBe('marked');
      await answer(pool, id, 'yes', '2026-10-29T12:00:00Z');
      await answer(pool, id, 'no', '2026-10-30T12:00:00Z');
      expect(kind(await evaluate(pool, r1), id)).toBe('awol');
    },
  );

  dbTest(
    'every scope keeps only events started strictly before cancellation, including on a second cancellation',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const start = at('2026-10-15T23:00:00Z');
      await cancel(pool, start);
      await expect(evaluate(pool, r2)).rejects.toMatchObject({
        code: 'event_not_counted',
      });
      const scopeEvents = async (anchor: string) => {
        const result = await evaluate(pool, anchor);
        expect(person(result, H.soprano5).pointsSoFar).toBe('1');
        return result.events
          .filter((event) =>
            Object.values<string>(E.marked).includes(event.eventId),
          )
          .map((event) => event.eventId);
      };
      expect(await scopeEvents(r1)).toEqual([r1]);
      await configure(pool, { scope: 'season' });
      expect(await scopeEvents(E.retreat.retreat)).toEqual([r1]);
      await configure(pool, { scope: 'rolling_window', windowDays: 30 });
      expect(await scopeEvents(E.retreat.retreat)).toEqual([r1]);

      await reopen(pool, start);
      await configure(pool, { adoptProductionIds: [productionId] });
      expect(
        (await evaluate(pool, r2)).events.map((event) => event.eventId),
      ).toEqual(Object.values(E.marked));
      await cancel(pool, start.add({ microseconds: 1 }));
      expect(
        (await evaluate(pool, r2)).events.map((event) => event.eventId),
      ).toEqual([r1, r2]);
    },
  );

  dbTest(
    'the backfill handles ISO year zero and recovers the last cancellation even when clocks go backwards',
    async ({ freshDb }) => {
      const { pool, migrator } = await seeded(freshDb);
      const id = H.soprano2;
      const yearZero = '0000-02-29T12:34:56.123456Z';
      await answer(pool, id, 'no', yearZero);
      await answer(pool, id, 'no', after, 'Synthetic note');
      await answer(pool, H.maybe1, 'no', before);
      await answer(pool, H.maybe1, 'no', after, 'Synthetic note');
      const start = at('2026-10-15T23:00:00Z');
      await cancel(pool, start.add({ microseconds: 1 }));
      await reopen(pool, start.add({ microseconds: 2 }));
      await cancel(pool, start);

      // Emulate the newly added nullable columns on old rows.
      await query(
        migrator,
        'update rsvp set answer_changed_at = null, answer_imported = null',
      );
      await query(
        migrator,
        'update production set cancelled_at = null where id = $1',
        [productionId],
      );
      await expect(evaluate(pool, r1)).rejects.toMatchObject({
        code: 'event_not_counted',
      });

      const backfill = await readFile(
        join(MIGRATIONS_FOLDER, '0094_attendance_scoring_backfill.sql'),
        'utf8',
      );
      await withNow(migrator, async () => {
        await migrator.query(backfill);
        expect(
          (await migrator.query('select public.tactus_org_id() as tenant'))
            .rows,
        ).toEqual([{ tenant: null }]);
      });
      const [restored] = await query<{ exact: boolean }>(
        migrator,
        `select answer_changed_at = '0001-02-29 12:34:56.123456+00 BC'::timestamptz as exact
         from rsvp where org_id = $1 and org_person_id = $2 and event_id = $3`,
        [ORG_A, id, r1],
      );
      expect(restored?.exact).toBe(true);
      const result = await evaluate(pool, r1);
      expect(result.events.map((event) => event.eventId)).toEqual([r1]);
      expect(kind(result, id)).toBe('marked');
      expect(kind(result, H.maybe1)).toBe('marked');
      // No change events for these legacy fixture rows. Use their original recorded_at and source.
      expect(kind(result, H.soprano3)).toBe('awol');
      expect(kind(result, H.soprano4)).toBe('marked');
    },
  );
});

describe('projection and leave', () => {
  dbTest('a leave mark beats an RSVP no', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await seedLeave(migrator);
    await addRsvp(migrator, A_LIN, WINTER.rehearsal2, 'no');
    const before = await evaluate(pool, WINTER.rehearsal1);
    expect(person(before, A_LIN).pointsProjected).toBe('0');
    // The control: the same no projects the retreat's weight where there's no mark.
    await addRsvp(migrator, A_LIN, WINTER.retreat, 'no');
    const after = await evaluate(pool, WINTER.rehearsal1);
    expect(person(after, A_LIN).pointsProjected).toBe('2');
    expect(person(after, A_LIN).absences).toEqual([]);
  });

  dbTest(
    'maybe, yes, virtual, and no RSVP project nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await addRsvp(migrator, H.tenor1, E.atRisk.f1, 'maybe');
      await addRsvp(migrator, H.tenor1, E.atRisk.f2, 'yes');
      await addRsvp(migrator, H.tenor2, E.atRisk.f1, 'virtual');
      const result = await evaluate(pool, E.atRisk.r4);
      expect(person(result, H.tenor1).pointsProjected).toBe('0');
      expect(person(result, H.tenor2).pointsProjected).toBe('0');
    },
  );

  dbTest(
    'rolling_window counts events starting in [at − days, at] and projects nothing',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await configure(pool, { scope: 'rolling_window', windowDays: 14 });
      const result = await evaluate(pool, E.marked.f1);
      expect(result.scope).toEqual({
        kind: 'rolling_window',
        productionId: null,
        seasonId: null,
        windowDays: 14,
      });
      expect(result.events.map((e) => e.eventId)).toEqual([
        E.lateFree.r3,
        E.atRisk.r3,
        E.atRisk.r4,
        E.marked.now,
      ]);
      expect(result.people.filter((p) => p.pointsProjected !== '0')).toEqual(
        [],
      );
      expect(person(result, H.tenor1).pointsSoFar).toBe('2');

      // Both ends are inclusive: 14 days after r3 started, and exactly at f1's start.
      const edge = await evaluate(pool, E.marked.f1, {
        now: at('2026-11-02T23:00:00Z'),
      });
      expect(edge.events.map((e) => e.eventId)).toContain(E.lateFree.r3);
      expect(edge.events.map((e) => e.eventId)).toContain(E.lateFree.f1);
      const past = await evaluate(pool, E.marked.f1, {
        now: at('2026-11-02T23:00:00.000001Z'),
      });
      expect(past.events.map((e) => e.eventId)).not.toContain(E.lateFree.r3);
    },
  );
});

describe('scopes', () => {
  dbTest('production, season, and what never counts', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    const cancelled = '01920000-0000-7000-8000-00000000d901';
    const board = '01920000-0000-7000-8000-00000000d902';
    const standalone = '01920000-0000-7000-8000-00000000d903';
    const startsAt = at('2026-10-09T23:00:00Z');
    await addEvent(migrator, {
      id: cancelled,
      startsAt,
      status: 'cancelled',
    });
    await addEvent(migrator, {
      id: board,
      startsAt,
      eventTypeId: ORG_A_EVENT_TYPES.board,
    });
    await addEvent(migrator, {
      id: standalone,
      startsAt,
      productionId: null,
    });
    const ids = async (anchor: string) =>
      (await evaluate(pool, anchor)).events.map((e) => e.eventId).toSorted();

    expect(await ids(E.lateFree.r1)).toEqual(
      Object.values(E.lateFree).toSorted(),
    );

    await configure(pool, { scope: 'season' });
    const season = await evaluate(pool, E.lateFree.r1);
    expect(season.scope.kind).toBe('season');
    expect(season.scope.seasonId).not.toBeNull();
    expect(season.events.map((e) => e.eventId).toSorted()).toEqual(
      Object.values(E)
        .flatMap((events) => Object.values(events))
        .toSorted(),
    );

    // The chorus's 2026-27 season: the winter concert and the gig, not the policy ensemble.
    await configure(pool, { scope: 'season' }, ORG_A_ENSEMBLES.chorus);
    expect(await ids(WINTER.rehearsal1)).toEqual(
      SYNTHETIC_EVENTS.filter(
        (e) =>
          e.orgId === ORG_A &&
          e.startsAt.epochMilliseconds >
            at('2026-09-01T00:00:00Z').epochMilliseconds &&
          e.productionId !== null &&
          e.status !== 'cancelled' &&
          (e.eventTypeId === ORG_A_EVENT_TYPES.rehearsal ||
            e.eventTypeId === ORG_A_EVENT_TYPES.concert),
      )
        .map((e) => e.id)
        .toSorted(),
    );
  });

  test('the command is registered', () => {
    expect(commands).toContain(configureAttendancePolicyCommand);
  });

  dbTest(
    'a cancelled, standalone, or non-tracking anchor is event_not_counted',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      for (const anchor of [
        WINTER.cancelledRehearsal,
        ORG_A_EVENTS.social,
        WINTER.allDay,
      ]) {
        await expect(evaluate(pool, anchor)).rejects.toMatchObject({
          name: 'CommandRejected',
          code: 'event_not_counted',
        });
      }
      await expect(
        evaluate(pool, ORG_B_EVENTS.winter.concert),
      ).rejects.toBeInstanceOf(CommandNotFound);
    },
  );
});

describe('time travel and exactness', () => {
  dbTest(
    'a mark or RSVP recorded after the instant is invisible',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const before = await evaluate(pool, E.marked.r1, {
        now: at('2026-10-09T12:00:00Z'),
      });
      expect(absences(before, H.soprano1)[0]?.slice(0, 3)).toEqual([
        E.marked.r1,
        'marked',
        true,
      ]);
      expect(absences(before, H.partial1)[0]?.[2]).toBe(true);
      expect(before.people.map((p) => p.orgPersonId)).not.toContain(H.maybe1);
      const after = await evaluate(pool, E.marked.r1, {
        now: at('2026-10-11T00:00:00Z'),
      });
      expect(absences(after, H.soprano1)[0]?.[2]).toBe(false);
      expect(person(after, H.partial1).absences).toEqual([]);

      // alto1's RSVPs were recorded on 10-20.
      const early = await evaluate(pool, E.lateFree.r1, {
        now: at('2026-10-19T00:00:00Z'),
      });
      expect(totals(early, H.alto1)).toEqual(['2', '0', '2']);
      const later = await evaluate(pool, E.lateFree.r1, {
        now: at('2026-10-20T12:00:00Z'),
      });
      expect(person(later, H.alto1).pointsProjected).toBe('1');
    },
  );

  dbTest('under rounding none the sums stay exact', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await query(migrator, `update org_settings set absence_rounding = 'none'`);
    const half = await evaluate(pool, E.lateFree.r1);
    expect(totals(half, H.alto1)).toEqual(['2.5', '1.5', '4']);

    const productionId = '01920000-0000-7000-8000-00000000d019';
    await query(
      migrator,
      `insert into production (org_id, id, ensemble_id, season_id, name, state)
       select org_id, $1, ensemble_id, season_id, 'Synthetic ten', state
       from production where id = $2`,
      [productionId, POLICY_PRODUCTIONS.lateFree],
    );
    await asTenant(migrator, ORG_A, () =>
      drizzle({ client: migrator })
        .insert(schema.rosterEntry)
        .values({
          orgId: ORG_A,
          id: '01920000-0000-7000-8000-00000000d399',
          orgPersonId: H.alto1,
          productionId,
          rosterStateDefId: ORG_A_ROSTER_STATES.yes,
          validDuring: { from: ORG_A_SEASON_STARTS['2026-27'], to: null },
        }),
    );
    const ten = Array.from(
      { length: 10 },
      (_, i) => `01920000-0000-7000-8000-00000000da0${String(i)}`,
    );
    for (const [i, id] of ten.entries()) {
      await addEvent(migrator, {
        id,
        productionId,
        startsAt: at('2026-09-02T23:00:00Z').add({ hours: 24 * i }),
      });
      await addMark(migrator, H.alto1, id, V.late);
    }
    const result = await evaluate(pool, ten[0] ?? '');
    expect(totals(result, H.alto1)).toEqual(['5', '0', '5']);
  });
});

describe('attendance_policy.configure', () => {
  const events = (migrator: Client) =>
    query<{ type: string; payload: Record<string, unknown> }>(
      migrator,
      'select type, payload from domain_event order by xact_id, seq',
    );

  dbTest(
    'creates, replaces wholesale, emits one event each, and round-trips the preset',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const created = await configure(pool);
      const read = () =>
        withReadTransaction(pool, inOrg(), (db) =>
          getAttendancePolicy(db, POLICY_ENSEMBLE),
        );
      const stored = await read();
      expect(stored).toEqual({
        ...CANTORI,
        id: created.ladderId,
        ensembleId: POLICY_ENSEMBLE,
      });
      expect(await events(migrator)).toEqual([
        {
          type: 'attendance_policy.configured',
          payload: {
            ladderId: created.ladderId,
            ensembleId: POLICY_ENSEMBLE,
            stepCount: 4,
          },
        },
      ]);

      // The same policy again changes nothing.
      expect(await configure(pool)).toEqual({
        ladderId: created.ladderId,
        changed: false,
      });
      expect(await events(migrator)).toHaveLength(1);

      const next = {
        name: 'Synthetic replacement',
        scope: 'rolling_window' as const,
        windowDays: 30,
        atRiskThreshold: null,
        atRiskCountsProjected: false,
        steps: [{ threshold: '2.5', name: 'Only', guidance: '<b>plain</b>' }],
      };
      expect(await configure(pool, next)).toEqual({
        ladderId: created.ladderId,
        changed: true,
      });
      expect(await read()).toEqual({
        ...next,
        id: created.ladderId,
        ensembleId: POLICY_ENSEMBLE,
      });
      expect(await events(migrator)).toHaveLength(2);
      const deleted = await query<{ name: string }>(
        migrator,
        `select old_row->>'name' as name from audit_log
         where table_name = 'escalation_step' and op = 'delete' order by 1`,
      );
      expect(deleted.map((r) => r.name)).toEqual(
        CANTORI.steps.map((s) => s.name),
      );
    },
  );

  for (const op of ['insert', 'update'] as const) {
    dbTest(
      `concurrent identical policies ${op} the ladder and emit only once`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        if (op === 'update') {
          await configure(pool, { name: 'Synthetic previous', steps: [] });
        }
        const audit = () =>
          query(
            migrator,
            `select table_name, op from audit_log
             where table_name in ('escalation_ladder', 'escalation_step')
             order by xact_id, xact_seq`,
          );
        const priorEvents = (await events(migrator)).length;
        const priorWrites = (await audit()).length;
        const written = Promise.withResolvers<undefined>();
        const first = defineCommand({
          ...configureAttendancePolicyCommand,
          async handler(tx, ctx, input) {
            const result = await configureAttendancePolicyCommand.handler(
              tx,
              ctx,
              input,
            );
            written.resolve(undefined);
            // Keep the write uncommitted until Postgres sees the second configure waiting.
            const waiters = async () => {
              const { rows } = await tx.execute(sql`
                select 1 from pg_locks
                where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
              `);
              return rows;
            };
            await expect.poll(waiters, { timeout: 5000 }).toHaveLength(1);
            return result;
          },
        });
        const input = { ...CANTORI, ensembleId: POLICY_ENSEMBLE };
        // Equivalent UUID spellings must also serialize.
        const secondId =
          op === 'insert' ? POLICY_ENSEMBLE : POLICY_ENSEMBLE.toUpperCase();
        const [applied, repeated] = await Promise.all([
          runCommand(pool, inOrg(), first, input),
          written.promise.then(() => configure(pool, {}, secondId)),
        ]);
        expect(applied.changed).toBe(true);
        const { ladderId } = applied;
        expect(repeated).toEqual({ ladderId, changed: false });
        const stored = await withReadTransaction(pool, inOrg(), (db) =>
          getAttendancePolicy(db, POLICY_ENSEMBLE),
        );
        expect(stored).toEqual({ ...input, id: ladderId });
        expect((await events(migrator)).slice(priorEvents)).toEqual([
          {
            type: 'attendance_policy.configured',
            payload: {
              ladderId,
              ensembleId: POLICY_ENSEMBLE,
              stepCount: CANTORI.steps.length,
            },
          },
        ]);
        expect((await audit()).slice(priorWrites)).toEqual([
          { table_name: 'escalation_ladder', op },
          ...CANTORI.steps.map(() => ({
            table_name: 'escalation_step',
            op: 'insert',
          })),
        ]);
      },
    );
  }

  dbTest(
    'concurrent first configures run one after the other',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const step = { name: 'Synthetic', guidance: '' };
      const inputs = ['1', '2', '3', '4'].map((threshold) => ({
        name: `Synthetic ${threshold}`,
        steps: [{ ...step, threshold }],
      }));
      const results = await Promise.all(
        inputs.map((patch) => configure(pool, patch)),
      );
      expect(new Set(results.map((r) => r.ladderId)).size).toBe(1);
      expect(await events(migrator)).toHaveLength(4);
      const stored = await withReadTransaction(pool, inOrg(), (db) =>
        getAttendancePolicy(db, POLICY_ENSEMBLE),
      );
      expect(
        inputs.map((i) => ({ name: i.name, steps: i.steps })),
      ).toContainEqual({ name: stored?.name, steps: stored?.steps });
    },
  );

  const rejection = async (promise: Promise<unknown>) => {
    const error: unknown = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommandRejected);
    const rejected = error as CommandRejected;
    return [rejected.code, rejected.status, rejected.problemDetails];
  };

  dbTest('each rejection', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    const step = (threshold: string) => ({
      threshold,
      name: 'Synthetic',
      guidance: '',
    });
    for (const thresholds of [
      ['3', '2'],
      ['2', '2.00'],
    ]) {
      expect(
        await rejection(configure(pool, { steps: thresholds.map(step) })),
      ).toEqual(['thresholds_not_increasing', 422, { stepIndex: 1 }]);
    }
    expect(
      await rejection(configure(pool, { scope: 'rolling_window' })),
    ).toEqual(['window_days_required', 422, undefined]);
    expect(await rejection(configure(pool, { windowDays: 7 }))).toEqual([
      'window_days_not_allowed',
      422,
      undefined,
    ]);
    const eleven = Array.from({ length: 11 }, (_, i) => step(String(i + 1)));
    expect(await rejection(configure(pool, { steps: eleven }))).toEqual([
      'too_many_steps',
      422,
      undefined,
    ]);
    expect(await events(migrator)).toEqual([]);
    await configure(pool, { steps: eleven.slice(0, 10) });
  });

  dbTest(
    'another org’s ensemble, a non-operator, and time travel are refused',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await expect(
        configure(pool, {}, ORG_B_ENSEMBLES.chorus),
      ).rejects.toBeInstanceOf(CommandNotFound);
      await expect(
        configure(
          pool,
          {},
          POLICY_ENSEMBLE,
          inOrg({ actor: { kind: 'person', id: PERSON_LINKED } }),
        ),
      ).rejects.toBeInstanceOf(CommandForbidden);
      await expect(
        configure(
          pool,
          {},
          POLICY_ENSEMBLE,
          inOrg({
            timeTravel: { instant: at('2026-10-01T00:00:00Z') },
          }),
        ),
      ).rejects.toBeInstanceOf(TimeTravelActiveError);
      expect(await events(migrator)).toEqual([]);
      await asTenant(migrator, ORG_B, async () => {
        const { rows } = await migrator.query(
          'select id from escalation_ladder',
        );
        expect(rows).toEqual([]);
      });
    },
  );
});

describe('no leaks (invariant 10)', () => {
  dbTest(
    'no note or leave reason reaches the evaluation or the logs',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await seedLeave(migrator);
      const secrets = [
        canary('attendance-note'),
        canary('rsvp-note'),
        canary('leave-reason'),
      ];
      const [attendanceNote, note, reason] = secrets;
      await query(migrator, 'update attendance set attendance_note = $1', [
        attendanceNote,
      ]);
      await query(migrator, 'update rsvp set note = $1', [note]);
      await query(migrator, 'update leave set leave_reason = $1', [reason]);
      const capture = captureLogs();
      const log = createLogger({
        clock: new FixedClock(SYNTHETIC_NOW),
        policy: redactionPolicy(sensitiveColumns(schema)),
        level: 'trace',
        destination: capture.destination,
      });
      const results = [
        await evaluate(pool, E.marked.r1),
        await evaluate(pool, WINTER.rehearsal1),
      ];
      log.info({ results }, 'evaluated');
      for (const anchor of [ORG_A_EVENTS.social, ORG_B_EVENTS.winter.concert]) {
        const err: unknown = await evaluate(pool, anchor).catch(
          (e: unknown) => e,
        );
        log.error({ err }, 'evaluation failed');
      }
      expectNoCanaries(JSON.stringify(results), secrets);
      expectNoCanaries(capture.text(), secrets);
    },
  );
});
