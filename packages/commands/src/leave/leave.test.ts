// Leave commands (#117), run through runCommand() as tactus_app after seedLeave(): the transitions,
// invariant 6 end to end, marks on event create and reschedule (decision 5), the settings, and the
// sensitive reason (invariant 10).
import { FixedClock } from '@tactus/clock';
import { schema, sensitiveColumns, type Actor } from '@tactus/db';
import type { RecordAttendanceInput } from '@tactus/domain';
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
  ORG_A_EVENT_TYPES,
  ORG_A_EVENTS,
  ORG_A_LEAVES,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_B_LEAVES,
  PERSON_LINKED,
  seedLeave,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  createAttendanceValueDefCommand,
  recordAttendance,
  recordAttendanceCommand,
  updateAttendanceValueDefCommand,
  writeLeaveMark,
} from '../attendance/index.ts';
import type { CommandContext } from '../context.ts';
import {
  defineCommand,
  type CommandDefinition,
  type CommandTx,
} from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { updateOrgSettingsCommand } from '../people/index.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { createEventCommand, updateEventCommand } from '../schedule/index.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  approveLeaveCommand,
  denyLeaveCommand,
  leaveCommands,
  requestLeaveCommand,
  withdrawLeaveCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const V = ORG_A_ATTENDANCE_VALUES;
const W = ORG_A_EVENTS.winter;
const L = ORG_A_LEAVES;
const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];

const inOrg = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: ORG_A, actor });
const asSystem = (purpose: string) =>
  context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedLeave(migrator);
  return { migrator, pool: freshDb.appPool() };
}

const rowsOf = <T>(migrator: Client, text: string, params: unknown[] = []) =>
  asTenant(migrator, ORG_A, async () => {
    const { rows } = await migrator.query(text, params);
    return rows as T[];
  });

interface EventRow {
  type: string;
  payload: Record<string, unknown>;
  command: string;
  xact_id: string;
}

const eventsOf = (migrator: Client) =>
  rowsOf<EventRow>(
    migrator,
    `select type, payload, command, xact_id::text from domain_event
     order by domain_event.xact_id, domain_event.seq`,
  );

const auditOf = (migrator: Client, table: string) =>
  rowsOf<{ op: string; row_id: string; xact_id: string }>(
    migrator,
    `select op, row_id, xact_id::text from audit_log
     where table_name = $1 order by audit_log.xact_id, audit_log.xact_seq`,
    [table],
  );

const STATE_TABLES = [
  'domain_event',
  'audit_log',
  'leave',
  'attendance',
  'org_settings',
] as const;

const snapshot = (migrator: Client) =>
  rowsOf<{ counts: Record<string, number> }>(
    migrator,
    `select json_build_object(${STATE_TABLES.map(
      (t) => `'${t}', (select count(*) from ${t})`,
    ).join(', ')}) as counts`,
  ).then((rows) => rows[0]?.counts);

const run = (pool: Pool, command: unknown, input: unknown, ctx = inOrg()) =>
  runCommand(pool, ctx, command as CommandDefinition, input);

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

/** A person's marks, by event: `[value, source, leave_id]`. */
const marksOf = (migrator: Client, person: string) =>
  rowsOf<{
    event_id: string;
    value: string;
    source: string;
    leave_id: string | null;
  }>(
    migrator,
    `select event_id, attendance_value_def_id as value, source, leave_id
     from attendance where org_person_id = $1`,
    [person],
  ).then((rows) =>
    Object.fromEntries(
      rows.map((r) => [r.event_id, [r.value, r.source, r.leave_id]]),
    ),
  );

const realMark: RecordAttendanceInput = {
  orgPersonId: A_LIN,
  eventId: W.rehearsal2,
  attendanceValueDefId: V.present,
  source: 'kiosk',
  recordedAt: '2026-01-01T00:00:00Z',
};

const leaveCommand = defineCommand({
  type: 'synthetic.write_leave_mark',
  scope: 'org',
  input: withdrawLeaveCommand.input,
  authorize: (tx, ctx, input) => withdrawLeaveCommand.authorize(tx, ctx, input),
  handler: (tx, ctx, { leaveId }) =>
    writeLeaveMark(tx, ctx, {
      orgPersonId: A_LIN,
      eventId: W.rehearsal2,
      attendanceValueDefId: V.excused,
      leaveId,
    }),
});

// Another day within Lin's leave.
const reschedule = {
  eventId: W.rehearsal2,
  timing: {
    allDay: false,
    startsAt: '2026-11-16T00:00:00Z',
    endsAt: '2026-11-16T02:30:00Z',
  },
};

/** Wait for a transaction blocked by this command, or by its own blocked writer. */
async function waitForWriter(tx: CommandTx, blocker = sql`pg_backend_pid()`) {
  const writer = sql`select pid from pg_locks where not granted and locktype = 'transactionid'
    and (${blocker}) = any(pg_blocking_pids(pid))`;
  await expect
    .poll(async () => (await tx.execute(writer)).rows, { timeout: 5000 })
    .toHaveLength(1);
  return writer;
}

/** The second command sees the old row. Commit the deletion only once it waits on us. */
async function duringWithdrawal(
  pool: Pool,
  write: () => Promise<unknown>,
  replacement?: RecordAttendanceInput,
) {
  const deleted = Promise.withResolvers<undefined>();
  const withdrawal: typeof withdrawLeaveCommand = {
    ...withdrawLeaveCommand,
    async handler(tx, ctx, input) {
      const result = await withdrawLeaveCommand.handler(tx, ctx, input);
      deleted.resolve(undefined);
      await waitForWriter(tx);
      if (replacement) await recordAttendance(tx, ctx, replacement);
      return result;
    },
  };
  const [withdrawn, outcome] = await Promise.all([
    run(pool, withdrawal, { leaveId: L.linApproved }),
    deleted.promise.then(write),
  ]);
  expect(withdrawn).toEqual({ marksRemoved: 1 });
  return outcome;
}

// Pause after updating the event, before applying covering leaves.
function pauseAfterReschedule(
  pause: (tx: CommandTx) => Promise<void>,
): typeof updateEventCommand {
  return {
    ...updateEventCommand,
    async handler(tx, ctx, input) {
      const emit = tx.emit.bind(tx);
      tx.emit = async (event) => {
        await emit(event);
        if (event.type === 'event.changed') await pause(tx);
      };
      return updateEventCommand.handler(tx, ctx, input);
    },
  };
}

/** The events where a person has a leave mark. */
const leaveMarksOf = (migrator: Client, person: string) =>
  marksOf(migrator, person).then((marks) =>
    Object.entries(marks)
      .filter(([, mark]) => mark[1] === 'leave')
      .map(([eventId]) => eventId),
  );

const leaveOf = (migrator: Client, leaveId: string) =>
  rowsOf<{
    status: string;
    approver: string | null;
    approved: boolean;
    ended: boolean;
  }>(
    migrator,
    `select status, approver_org_person_id as approver, approved_at is not null as approved,
       ended_at is not null as ended
     from leave where id = $1`,
    [leaveId],
  ).then((rows) => rows[0]);

const setApprovalRequired = (pool: Pool, required: boolean) =>
  run(pool, updateOrgSettingsCommand, { leaveApprovalRequired: required });

/** Lin, after her fixture leave: retreat, the all-day Social, rehearsal 4, and the concert. */
const LIN_LATER = {
  orgPersonId: A_LIN,
  startsOn: '2026-11-18',
  endsOn: '2026-12-04',
};

interface Case {
  command: CommandDefinition;
  event: string;
  seeds: boolean;
  /** Prepares a fresh target for call `n` and returns its input. */
  input: (pool: Pool, n: number) => Promise<unknown>;
  orgB: unknown;
  created?: string;
}

/** A new requested leave for the alto, on a date of its own per call. */
const newRequest = async (pool: Pool, n: number) => {
  const { leaveId } = (await run(pool, requestLeaveCommand, {
    orgPersonId: A_ALTO,
    startsOn: `2027-02-${String(10 + n)}`,
    endsOn: `2027-02-${String(10 + n)}`,
  })) as { leaveId: string };
  return { leaveId };
};

const CASES: Case[] = [
  {
    command: requestLeaveCommand,
    event: 'leave.requested',
    seeds: true,
    input: (_pool, n) =>
      Promise.resolve({
        orgPersonId: A_ALTO,
        startsOn: `2027-01-${String(10 + n)}`,
        endsOn: `2027-01-${String(10 + n)}`,
      }),
    orgB: undefined,
    created: 'leaveId',
  },
  {
    command: approveLeaveCommand,
    event: 'leave.approved',
    seeds: true,
    input: newRequest,
    orgB: { leaveId: ORG_B_LEAVES.linApproved },
  },
  {
    command: denyLeaveCommand,
    event: 'leave.denied',
    seeds: false,
    input: newRequest,
    orgB: { leaveId: ORG_B_LEAVES.linApproved },
  },
  {
    command: withdrawLeaveCommand,
    event: 'leave.withdrawn',
    seeds: false,
    input: newRequest,
    orgB: { leaveId: ORG_B_LEAVES.linApproved },
  },
];

describe('the registry', () => {
  test('lists every leave command; request and approve list only seed.synthetic', () => {
    expect(commands).toEqual(expect.arrayContaining([...leaveCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...leaveCommands]);
    expect(
      leaveCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual(['leave.request', 'leave.approve']);
    for (const command of leaveCommands) {
      expect(command.system).toEqual(
        command.system.length ? ['seed.synthetic'] : [],
      );
    }
  });
});

describe.each(CASES)('$command.type', (c) => {
  dbTest(
    'authorization: the operator, and seed.synthetic if listed; nobody else; org-B IDs are not found',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await run(pool, c.command, await c.input(pool, 1));
      const refused = [
        inOrg(NON_OPERATOR),
        inOrg(ANONYMOUS),
        asSystem('import.commit'),
        ...(c.seeds ? [] : [asSystem('seed.synthetic')]),
      ];
      const input = await c.input(pool, 2);
      for (const ctx of refused) {
        await expect(run(pool, c.command, input, ctx)).rejects.toBeInstanceOf(
          CommandForbidden,
        );
      }
      if (c.seeds) {
        await run(pool, c.command, input, asSystem('seed.synthetic'));
      }
      if (c.orgB !== undefined) {
        await expect(run(pool, c.command, c.orgB)).rejects.toBeInstanceOf(
          CommandNotFound,
        );
      }
    },
  );

  dbTest(
    'emits its event, in the same transaction as its audit rows; a create returns the new ID',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const input = await c.input(pool, 1);
      const seen = (await eventsOf(migrator)).length;
      const output = (await run(pool, c.command, input)) as Record<
        string,
        unknown
      >;
      const events = (await eventsOf(migrator)).slice(seen);
      expect(events.map((e) => [e.type, e.command])).toEqual([
        [c.event, c.command.type],
      ]);
      const xact = events[0]?.xact_id;
      const written = (await auditOf(migrator, 'leave')).filter(
        (r) => r.xact_id === xact,
      );
      expect(written).toHaveLength(1);
      if (c.created !== undefined) {
        expect(written[0]).toEqual(
          expect.objectContaining({ op: 'insert', row_id: output[c.created] }),
        );
      }
    },
  );
});

describe('rejections', () => {
  dbTest(
    'each has its code, writes no state, event, or audit row, and quotes no input value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const cases: [
        string,
        CommandDefinition,
        Record<string, unknown>,
        string,
        number,
      ][] = [
        [
          'leave.request: overlapping an active leave',
          requestLeaveCommand,
          {
            orgPersonId: A_TENOR,
            startsOn: '2026-11-22',
            endsOn: '2026-11-25',
          },
          'leave_overlap',
          409,
        ],
        [
          'leave.request: ending before it starts',
          requestLeaveCommand,
          { orgPersonId: A_ALTO, startsOn: '2027-01-02', endsOn: '2027-01-01' },
          'invalid_range',
          422,
        ],
        ...(
          [
            [approveLeaveCommand, L.linApproved],
            [approveLeaveCommand, L.bassWithdrawn],
            [denyLeaveCommand, L.bassWithdrawn],
            [withdrawLeaveCommand, L.bassWithdrawn],
          ] as const
        ).map(
          ([command, leaveId]) =>
            [
              `${command.type}: from a final or later status`,
              command,
              { leaveId },
              'invalid_transition',
              409,
            ] as [
              string,
              CommandDefinition,
              Record<string, unknown>,
              string,
              number,
            ],
        ),
        [
          'org_settings.update: a leave value that is not excused',
          updateOrgSettingsCommand,
          { leaveAttendanceValueId: V.absent },
          'leave_value_not_excused',
          422,
        ],
        [
          "attendance_value_def.update: the leave value's category",
          updateAttendanceValueDefCommand,
          { attendanceValueDefId: V.excused, category: 'absent' },
          'attendance_value_in_use',
          409,
        ],
      ];
      const before = await snapshot(migrator);
      for (const [label, command, input, code, status] of cases) {
        const error = await rejection(run(pool, command, input));
        expect({ code: error.code, status: error.status }, label).toEqual({
          code,
          status,
        });
        const text = `${error.message} ${JSON.stringify(error)}`;
        for (const value of Object.values(input)) {
          if (typeof value === 'string' && value.length >= 8) {
            expect(text, label).not.toContain(value);
          }
        }
        expect(await snapshot(migrator), label).toEqual(before);
      }
    },
  );

  dbTest(
    'leave.approve without a usable leave value is leave_value_not_configured and writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // A non-excused value set behind the command's back, then none at all.
      for (const value of [V.absent, null]) {
        await rowsOf(
          migrator,
          'update org_settings set leave_attendance_value_id = $1',
          [value],
        );
        const before = await snapshot(migrator);
        const error = await rejection(
          run(pool, approveLeaveCommand, { leaveId: L.tenorRequested }),
        );
        expect(error.code).toBe('leave_value_not_configured');
        expect(await snapshot(migrator)).toEqual(before);
        expect((await leaveOf(migrator, L.tenorRequested))?.status).toBe(
          'requested',
        );
      }
    },
  );
});

describe('approval and invariant 6', () => {
  dbTest(
    'approving over three covered events, one with a real mark, writes exactly two leave marks',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // The retreat already has a real mark (Late).
      await run(pool, recordAttendanceCommand, {
        orgPersonId: A_LIN,
        eventId: W.retreat,
        attendanceValueDefId: V.late,
        source: 'admin',
      });
      const { leaveId } = (await run(pool, requestLeaveCommand, {
        ...LIN_LATER,
        leaveReason: 'Synthetic reason',
      })) as { leaveId: string };
      expect(await leaveOf(migrator, leaveId)).toEqual({
        status: 'requested',
        approver: null,
        approved: false,
        ended: false,
      });
      const seen = (await eventsOf(migrator)).length;
      await expect(
        run(pool, approveLeaveCommand, { leaveId }),
      ).resolves.toEqual({ marksWritten: 2 });
      expect((await eventsOf(migrator)).slice(seen).map((e) => e.type)).toEqual(
        ['attendance.recorded', 'attendance.recorded', 'leave.approved'],
      );
      const marks = await marksOf(migrator, A_LIN);
      expect(marks[W.retreat]).toEqual([V.late, 'admin', null]);
      expect(marks[W.rehearsal4]).toEqual([V.excused, 'leave', leaveId]);
      expect(marks[W.concert]).toEqual([V.excused, 'leave', leaveId]);
      expect(marks[W.allDay]).toBeUndefined();
      // The operator has no OrgPerson in org A, so there's no approver; approved_at is set.
      expect(await leaveOf(migrator, leaveId)).toEqual({
        status: 'approved',
        approver: null,
        approved: true,
        ended: false,
      });
    },
  );

  dbTest(
    'a later real mark replaces a leave mark, even recorded earlier; withdrawing then leaves it alone',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // Lin's fixture leave marked rehearsal 2.
      await run(pool, recordAttendanceCommand, {
        orgPersonId: A_LIN,
        eventId: W.rehearsal2,
        attendanceValueDefId: V.present,
        source: 'kiosk',
        recordedAt: '2026-01-01T00:00:00Z',
      });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toEqual([
        V.present,
        'kiosk',
        null,
      ]);
      await expect(
        run(pool, withdrawLeaveCommand, { leaveId: L.linApproved }),
      ).resolves.toEqual({ marksRemoved: 0 });
      const marks = await marksOf(migrator, A_LIN);
      expect(marks[W.rehearsal1]).toEqual([V.late, 'admin', null]);
      expect(marks[W.rehearsal2]).toEqual([V.present, 'kiosk', null]);
    },
  );

  dbTest(
    'a real mark commits once when withdrawal removes the leave mark between the read and lock',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = (await auditOf(migrator, 'attendance')).length;
      const recorded = await duringWithdrawal(pool, () =>
        run(pool, recordAttendanceCommand, realMark),
      );
      expect(recorded).toEqual({ outcome: 'applied' });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toEqual([
        V.present,
        'kiosk',
        null,
      ]);
      const events = await eventsOf(migrator);
      expect(events).toMatchObject([
        { type: 'leave.withdrawn' },
        {
          type: 'attendance.recorded',
          command: 'attendance.record',
          payload: {
            orgPersonId: A_LIN,
            eventId: W.rehearsal2,
            from: null,
            to: { attendanceValueDefId: V.present, category: 'present' },
            source: 'kiosk',
            recordedAt: realMark.recordedAt,
          },
        },
      ]);
      expect(
        (await auditOf(migrator, 'attendance')).slice(before),
      ).toMatchObject([
        { op: 'delete', xact_id: events[0]?.xact_id },
        { op: 'insert', xact_id: events[1]?.xact_id },
      ]);
    },
  );

  dbTest(
    'an identical replacement during withdrawal emits and audits only one real mark',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = (await auditOf(migrator, 'attendance')).length;
      const replaced = Promise.withResolvers<undefined>();
      const withdrawal: typeof withdrawLeaveCommand = {
        ...withdrawLeaveCommand,
        async handler(tx, ctx, input) {
          const result = await withdrawLeaveCommand.handler(tx, ctx, input);
          await recordAttendance(tx, ctx, realMark);
          replaced.resolve(undefined);
          await expect
            .poll(
              async () =>
                (
                  await tx.execute(sql`select pid from pg_locks where not granted
                  and locktype = 'advisory' and pg_backend_pid() = any(pg_blocking_pids(pid))`)
                ).rows,
              { timeout: 5000 },
            )
            .toHaveLength(1);
          return result;
        },
      };
      const [removed, result] = await Promise.all([
        run(pool, withdrawal, { leaveId: L.linApproved }),
        replaced.promise.then(() =>
          run(pool, recordAttendanceCommand, realMark),
        ),
      ]);
      expect(removed).toEqual({ marksRemoved: 1 });
      expect(result).toEqual({ outcome: 'unchanged' });
      expect(await eventsOf(migrator)).toMatchObject([
        { type: 'leave.withdrawn' },
        { type: 'attendance.recorded', payload: { source: 'kiosk' } },
      ]);
      expect(
        (await auditOf(migrator, 'attendance')).slice(before),
      ).toMatchObject([{ op: 'delete' }, { op: 'insert' }]);
    },
  );

  dbTest(
    'an older real mark loses when a newer real mark has replaced the deleted row',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // Commit a replacement with the deletion so the waiting writer's insert conflicts.
      const result = await duringWithdrawal(
        pool,
        () => run(pool, recordAttendanceCommand, realMark),
        {
          ...realMark,
          source: 'admin',
          attendanceValueDefId: V.late,
          recordedAt: '2026-06-01T00:00:00Z',
        },
      );
      expect(result).toEqual({ outcome: 'superseded' });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toEqual([
        V.late,
        'admin',
        null,
      ]);
      expect(await eventsOf(migrator)).toMatchObject([
        { type: 'leave.withdrawn' },
        { type: 'attendance.recorded', payload: { source: 'admin' } },
        { type: 'attendance.write_superseded', payload: { source: 'kiosk' } },
      ]);
    },
  );

  dbTest(
    'writeLeaveMark cannot recreate a mark deleted by a concurrent withdrawal',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const result = await duringWithdrawal(pool, () =>
        run(pool, leaveCommand, { leaveId: L.linApproved }),
      );
      expect(result).toEqual({ outcome: 'superseded' });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toBeUndefined();
      expect((await eventsOf(migrator)).map((e) => e.type)).toEqual([
        'leave.withdrawn',
        'attendance.write_superseded',
      ]);
    },
  );

  dbTest(
    'writeLeaveMark refuses a foreign leave and cannot insert a mark after denial',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await expect(
        run(pool, leaveCommand, { leaveId: ORG_B_LEAVES.linApproved }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      await run(pool, denyLeaveCommand, { leaveId: L.linApproved });
      await expect(
        run(pool, leaveCommand, { leaveId: L.linApproved }),
      ).resolves.toEqual({ outcome: 'superseded' });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toBeUndefined();
      expect((await eventsOf(migrator)).map((e) => e.type)).toEqual([
        'leave.denied',
        'attendance.write_superseded',
      ]);
    },
  );

  dbTest(
    'withdrawing, or denying after approval, deletes exactly its marks; the audit log keeps them',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { leaveId } = (await run(pool, requestLeaveCommand, LIN_LATER)) as {
        leaveId: string;
      };
      await run(pool, approveLeaveCommand, { leaveId });
      await expect(run(pool, denyLeaveCommand, { leaveId })).resolves.toEqual({
        marksRemoved: 3,
      });
      expect(await leaveOf(migrator, leaveId)).toEqual({
        status: 'denied',
        approver: null,
        approved: true,
        ended: true,
      });
      const marks = await marksOf(migrator, A_LIN);
      expect(marks[W.retreat]).toBeUndefined();
      // The fixture leave's mark is untouched.
      expect(marks[W.rehearsal2]).toEqual([V.excused, 'leave', L.linApproved]);
      const deletes = (await auditOf(migrator, 'attendance')).filter(
        (r) => r.op === 'delete',
      );
      expect(deletes).toHaveLength(3);
      await expect(
        run(pool, withdrawLeaveCommand, { leaveId: L.linApproved }),
      ).resolves.toEqual({ marksRemoved: 1 });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toBeUndefined();
      // A requested leave ends with nothing to remove, and no ended_at.
      await expect(
        run(pool, denyLeaveCommand, { leaveId: L.tenorRequested }),
      ).resolves.toEqual({ marksRemoved: 0 });
      expect(await leaveOf(migrator, L.tenorRequested)).toEqual({
        status: 'denied',
        approver: null,
        approved: false,
        ended: false,
      });
    },
  );

  dbTest(
    'with approval not required, a request is approved at once with no approver and marks written',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await setApprovalRequired(pool, false);
      const seen = (await eventsOf(migrator)).length;
      const { leaveId } = (await run(pool, requestLeaveCommand, LIN_LATER)) as {
        leaveId: string;
      };
      expect(await leaveOf(migrator, leaveId)).toEqual({
        status: 'approved',
        approver: null,
        approved: true,
        ended: false,
      });
      expect((await eventsOf(migrator)).slice(seen).map((e) => e.type)).toEqual(
        [
          'leave.requested',
          'attendance.recorded',
          'attendance.recorded',
          'attendance.recorded',
          'leave.approved',
        ],
      );
      // With it required again, a request stays requested and writes no marks.
      await setApprovalRequired(pool, true);
      await run(pool, requestLeaveCommand, {
        orgPersonId: A_ALTO,
        startsOn: '2026-11-09',
        endsOn: '2026-11-09',
      });
      expect(await leaveMarksOf(migrator, A_ALTO)).toEqual([]);
    },
  );
});

describe('events created or rescheduled into an approved leave (decision 5)', () => {
  dbTest(
    'rescheduling during withdrawal cannot recreate the deleted leave mark',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await duringWithdrawal(pool, () =>
        run(pool, updateEventCommand, reschedule),
      );
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toBeUndefined();
      expect((await eventsOf(migrator)).map((e) => e.type)).toEqual([
        'leave.withdrawn',
        'event.changed',
      ]);
    },
  );

  dbTest(
    'a real mark waiting on a reschedule lets the event finish applying its leave marks',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const eventLocked = Promise.withResolvers<undefined>();
      const move = pauseAfterReschedule(async (tx) => {
        eventLocked.resolve(undefined);
        await waitForWriter(tx);
      });
      const [moved, recorded] = await Promise.all([
        run(pool, move, reschedule),
        eventLocked.promise.then(() =>
          run(pool, recordAttendanceCommand, realMark),
        ),
      ]);
      expect(moved).toMatchObject({ scheduleChanged: true });
      expect(recorded).toEqual({ outcome: 'applied' });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toEqual([
        V.present,
        'kiosk',
        null,
      ]);
      expect(await eventsOf(migrator)).toMatchObject([
        { type: 'event.changed' },
        { type: 'attendance.recorded', payload: { source: 'leave' } },
        { type: 'attendance.recorded', payload: { source: 'kiosk' } },
      ]);
    },
  );

  dbTest(
    'with the leave value disabled, rescheduling finishes while recording and withdrawal wait',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await run(pool, updateOrgSettingsCommand, {
        leaveAttendanceValueId: null,
      });
      const eventLocked = Promise.withResolvers<undefined>();
      const writerBlocked = Promise.withResolvers<undefined>();
      const move = pauseAfterReschedule(async (tx) => {
        eventLocked.resolve(undefined);
        const writer = await waitForWriter(tx);
        writerBlocked.resolve(undefined);
        await waitForWriter(tx, writer);
      });
      const record: typeof recordAttendanceCommand = {
        ...recordAttendanceCommand,
        async handler(tx, ctx, input) {
          // Hold the mark while waiting for the event. Withdrawal must wait on this row.
          await tx.execute(sql`select id from attendance where org_id = ${ORG_A}
            and org_person_id = ${input.orgPersonId} and event_id = ${input.eventId} for update`);
          return recordAttendanceCommand.handler(tx, ctx, input);
        },
      };
      const [moved, recorded, withdrawn] = await Promise.all([
        run(pool, move, reschedule),
        eventLocked.promise.then(() => run(pool, record, realMark)),
        writerBlocked.promise.then(() =>
          run(pool, withdrawLeaveCommand, { leaveId: L.linApproved }),
        ),
      ]);
      expect(moved).toMatchObject({ scheduleChanged: true });
      expect(recorded).toEqual({ outcome: 'applied' });
      expect(withdrawn).toEqual({ marksRemoved: 0 });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal2]).toEqual([
        V.present,
        'kiosk',
        null,
      ]);
      expect((await eventsOf(migrator)).map((e) => e.type)).toEqual([
        'org_settings.updated',
        'event.changed',
        'attendance.recorded',
        'leave.withdrawn',
      ]);
    },
  );

  dbTest(
    'get their leave mark in the same transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // A new rehearsal inside Lin's leave (Nov 12, 19:00 local).
      const { eventId } = (await run(pool, createEventCommand, {
        productionId: ORG_A_PRODUCTIONS.winter,
        eventTypeId: ORG_A_EVENT_TYPES.rehearsal,
        title: 'Synthetic extra rehearsal',
        timing: {
          allDay: false,
          startsAt: '2026-11-13T00:00:00Z',
          endsAt: '2026-11-13T02:00:00Z',
        },
      })) as { eventId: string };
      const created = await rowsOf<{ xact: string; types: string[] }>(
        migrator,
        `select xact_id::text as xact, array_agg(type order by seq) as types
         from domain_event where command = 'event.create' group by xact_id`,
      );
      expect(created.map((r) => r.types)).toEqual([
        ['event.created', 'attendance.recorded'],
      ]);
      expect((await marksOf(migrator, A_LIN))[eventId]).toEqual([
        V.excused,
        'leave',
        L.linApproved,
      ]);
      // Rehearsal 4 moves into the leave (Nov 15, 19:00 local).
      await run(pool, updateEventCommand, {
        eventId: W.rehearsal4,
        timing: {
          allDay: false,
          startsAt: '2026-11-16T00:00:00Z',
          endsAt: '2026-11-16T02:30:00Z',
        },
      });
      expect((await marksOf(migrator, A_LIN))[W.rehearsal4]).toEqual([
        V.excused,
        'leave',
        L.linApproved,
      ]);
      // A title change doesn't re-apply anything; the requested tenor leave never marks.
      const before = await snapshot(migrator);
      await run(pool, updateEventCommand, {
        eventId: W.retreat,
        title: 'Synthetic retreat, renamed',
      });
      const after = await snapshot(migrator);
      expect(after?.['attendance']).toBe(before?.['attendance']);
      expect(await leaveMarksOf(migrator, A_TENOR)).toEqual([]);
      expect(await leaveMarksOf(migrator, A_BASS)).toEqual([]);
    },
  );
});

describe('the leave value setting', () => {
  async function race(freshDb: FreshDb, first: 'setting' | 'category') {
    const { migrator, pool } = await seeded(freshDb);
    // The fixture's Excused already has marks, which alone would forbid a category change.
    const { attendanceValueDefId: id } = await runCommand(
      pool,
      inOrg(),
      createAttendanceValueDefCommand,
      {
        name: 'Unused excused',
        color: '#123456',
        category: 'excused',
        credit: null,
      },
    );
    const seen = (await eventsOf(migrator)).length;
    const configure = () =>
      runCommand(pool, inOrg(), updateOrgSettingsCommand, {
        leaveAttendanceValueId: id,
      });
    const recategorize = () =>
      runCommand(pool, inOrg(), updateAttendanceValueDefCommand, {
        attendanceValueDefId: id,
        category: 'absent',
      });
    const order =
      first === 'setting'
        ? [configure, recategorize]
        : [recategorize, configure];

    // Queue both commands on this definition in order. Without locking reads,
    // the writes (including the settings FK check) wait only after both checks passed.
    const blocker = await freshDb.app();
    const observer = drizzle({ client: migrator });
    const waiting = async () => {
      const { rows } = await observer.execute(sql`
        select pid from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0
      `);
      return rows;
    };
    const pending: Promise<unknown>[] = [];
    await asTenant(blocker, ORG_A, async () => {
      await drizzle({ client: blocker }).execute(sql`
        select 1 from ${schema.attendanceValueDef}
        where org_id = ${ORG_A} and id = ${id} for update
      `);
      for (const start of order) {
        pending.push(start().catch((error: unknown) => error));
        await expect
          .poll(waiting, { timeout: 5000 })
          .toHaveLength(pending.length);
      }
    });

    const [winner, loser] = await Promise.all(pending);
    const { rows } = await asTenant(migrator, ORG_A, () =>
      observer.execute(sql`
        select configured.id as configured, configured.category, candidate.category as candidate
        from ${schema.orgSettings} s
        join ${schema.attendanceValueDef} configured
          on configured.org_id = s.org_id and configured.id = s.leave_attendance_value_id
        join ${schema.attendanceValueDef} candidate
          on candidate.org_id = s.org_id and candidate.id = ${id}
        where s.org_id = ${ORG_A}
      `),
    );
    const events = (await eventsOf(migrator)).slice(seen).map((e) => e.type);
    return { id, winner, loser, rows, events };
  }

  dbTest(
    'configuring leave first rejects a concurrent category change with attendance_value_in_use',
    async ({ freshDb }) => {
      const { id, winner, loser, rows, events } = await race(
        freshDb,
        'setting',
      );
      expect(winner).toEqual({ changed: ['leave_attendance_value_id'] });
      expect(loser).toBeInstanceOf(CommandRejected);
      expect(loser).toMatchObject({
        code: 'attendance_value_in_use',
        status: 409,
      });
      expect(rows).toEqual([
        { configured: id, category: 'excused', candidate: 'excused' },
      ]);
      expect(events).toEqual(['org_settings.updated']);
    },
  );

  dbTest(
    'changing category first rejects concurrent leave configuration with leave_value_not_excused',
    async ({ freshDb }) => {
      const { winner, loser, rows, events } = await race(freshDb, 'category');
      expect(winner).toEqual({ changed: ['category'] });
      expect(loser).toBeInstanceOf(CommandRejected);
      expect(loser).toMatchObject({
        code: 'leave_value_not_excused',
        status: 422,
      });
      expect(rows).toEqual([
        { configured: V.excused, category: 'excused', candidate: 'absent' },
      ]);
      expect(events).toEqual(['attendance_value_def.changed']);
    },
  );

  dbTest(
    'org_settings.update accepts an excused value and clears it with null',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await expect(
        run(pool, updateOrgSettingsCommand, { leaveAttendanceValueId: null }),
      ).resolves.toEqual({ changed: ['leave_attendance_value_id'] });
      await expect(
        run(pool, updateOrgSettingsCommand, {
          leaveAttendanceValueId: V.excused,
        }),
      ).resolves.toEqual({ changed: ['leave_attendance_value_id'] });
      // Changing other fields of the leave value is fine.
      await expect(
        run(pool, updateAttendanceValueDefCommand, {
          attendanceValueDefId: V.excused,
          name: 'On leave',
        }),
      ).resolves.toEqual({ changed: ['name'] });
    },
  );
});

describe('sensitive reason (invariant 10)', () => {
  dbTest(
    'no event payload, rejection, error, or log line carries a canary in leaveReason',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const reason = canary('leave-reason');
      const capture = captureLogs();
      const log = createLogger({
        clock: new FixedClock(SYNTHETIC_NOW),
        policy: redactionPolicy(sensitiveColumns(schema)),
        level: 'trace',
        destination: capture.destination,
      });
      const outcomes: unknown[] = [];
      const attempt = async (command: CommandDefinition, input: unknown) => {
        try {
          const output = await run(pool, command, input);
          log.info({ command: command.type, input, output }, 'command ran');
          outcomes.push(output);
        } catch (error) {
          log.error(
            { command: command.type, input, err: error },
            'command failed',
          );
          outcomes.push(error);
        }
      };
      await attempt(requestLeaveCommand, { ...LIN_LATER, leaveReason: reason });
      // Overlap (the exclusion constraint), a bad range, and an unknown person, each with the reason.
      await attempt(requestLeaveCommand, { ...LIN_LATER, leaveReason: reason });
      await attempt(requestLeaveCommand, {
        ...LIN_LATER,
        endsOn: '2026-11-01',
        leaveReason: reason,
      });
      await attempt(requestLeaveCommand, {
        ...LIN_LATER,
        orgPersonId: ORG_B_LEAVES.linApproved,
        leaveReason: reason,
      });
      const [first] = outcomes as [{ leaveId: string }];
      await attempt(approveLeaveCommand, { leaveId: first.leaveId });
      await attempt(withdrawLeaveCommand, { leaveId: first.leaveId });
      expect(outcomes.filter((o) => o instanceof Error)).toHaveLength(3);
      const events = await eventsOf(migrator);
      expectNoCanaries(events, [reason]);
      expectNoCanaries(outcomes, [reason]);
      expectNoCanaries(capture.text(), [reason]);
      expect(capture.text()).toContain('leaveReason');
      // It was stored, and reaches only the audit log's row columns.
      const stored = await rowsOf<{ leave_reason: string }>(
        migrator,
        'select leave_reason from leave where id = $1',
        [first.leaveId],
      );
      expect(stored[0]?.leave_reason).toBe(reason);
    },
  );
});
