// RSVP and attendance commands (#34), run through runCommand() as tactus_app after seedAttendance().
import { Temporal, timeContext } from '@tactus/clock';
import {
  countedAttendance,
  schema,
  encodeInstant,
  timeTravelFilter,
  type Actor,
} from '@tactus/db';
import {
  ATTENDANCE_POLICY_PRESETS,
  type RecordRsvpInput,
} from '@tactus/domain';
import { canary } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_ATTENDANCE_VALUES,
  ORG_B_ENSEMBLES,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  seedAttendance,
  SYNTHETIC_EVENTS,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { updateOrgSettingsCommand } from '../people/index.ts';
import { commands } from '../registry.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import { setEventStatusCommand } from '../schedule/index.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  attendanceCommands,
  configureAttendancePolicyCommand,
  createAttendanceValueDefCommand,
  importAttendance,
  importRsvp,
  recordAttendanceCommand,
  recordRsvpCommand,
  updateAttendanceValueDefCommand,
  writeLeaveMark,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const V = ORG_A_ATTENDANCE_VALUES;
const SPRING = ORG_A_EVENTS.spring;
const WINTER = ORG_A_EVENTS.winter;
const NOW = SYNTHETIC_NOW;
const [A_LIN, A_ALTO, , A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN] = ORG_B_PEOPLE.map((p) => p.id) as [string];

const inOrg = (actor: Actor = OPERATOR, orgId = ORG_A): CommandContext =>
  context({ orgId, actor });
const asSystem = (purpose: string) =>
  context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedAttendance(migrator);
  return { migrator, pool: freshDb.appPool() };
}

const rowsOf = <T>(
  migrator: Client,
  text: string,
  params: unknown[] = [],
  orgId = ORG_A,
) =>
  asTenant(migrator, orgId, async () => {
    const { rows } = await migrator.query(text, params);
    return rows as T[];
  });

interface EventRow {
  type: string;
  payload: Record<string, unknown>;
  command: string;
  xact_id: string;
}

const eventsOf = (migrator: Client, orgId = ORG_A) =>
  rowsOf<EventRow>(
    migrator,
    `select type, payload, command, xact_id::text from domain_event
     order by domain_event.xact_id, domain_event.seq`,
    [],
    orgId,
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
  'rsvp',
  'attendance',
  'attendance_value_def',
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

const outcome = (pool: Pool, command: unknown, input: unknown, ctx = inOrg()) =>
  (run(pool, command, input, ctx) as Promise<{ outcome: string }>).then(
    (r) => r.outcome,
  );

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

/** One row's value and `recorded_at`, as ISO text. */
const rsvpOf = (migrator: Client, person: string, eventId: string) =>
  rowsOf<{ value: string; source: string; recorded_at: string }>(
    migrator,
    `select value, source, to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as recorded_at
     from rsvp where org_person_id = $1 and event_id = $2`,
    [person, eventId],
  ).then((rows) => rows[0]);

const markOf = (migrator: Client, person: string, eventId: string) =>
  rowsOf<{ value: string; source: string; recorded_at: string }>(
    migrator,
    `select attendance_value_def_id as value, source,
       to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as recorded_at
     from attendance where org_person_id = $1 and event_id = $2`,
    [person, eventId],
  ).then((rows) => rows[0]);

/** An instant as `to_char()` above prints it. */
const iso = (at: Temporal.Instant | string) =>
  Temporal.Instant.from(at.toString())
    .toZonedDateTimeISO('UTC')
    .toPlainDateTime()
    .toString({ fractionalSecondDigits: 6 });

/** A synthetic command around an operation, for the operations with no command. */
const wrap = <I extends z.ZodType>(
  type: string,
  input: I,
  op: (
    tx: Parameters<CommandDefinition['handler']>[0],
    ctx: Parameters<CommandDefinition['handler']>[1],
    input: z.infer<I>,
  ) => Promise<unknown>,
) =>
  defineCommand({
    type,
    scope: 'org',
    input,
    authorize: () => Promise.resolve(),
    handler: op,
  });

const ImportRsvp = z.object({
  orgPersonId: z.uuid(),
  eventId: z.uuid(),
  value: z.enum(['yes', 'no', 'maybe', 'partial', 'virtual']),
});
const importRsvpCommand = wrap('synthetic.import_rsvp', ImportRsvp, importRsvp);
const Mark = z.object({
  orgPersonId: z.uuid(),
  eventId: z.uuid(),
  attendanceValueDefId: z.uuid(),
});
const importAttendanceCommand = wrap(
  'synthetic.import_attendance',
  Mark,
  importAttendance,
);
const leaveCommand = wrap(
  'synthetic.write_leave_mark',
  Mark.extend({ leaveId: z.uuid() }),
  writeLeaveMark,
);

/** Synthetic approved spring leaves for the linked person and the bass, for leave marks (#117). */
const LEAVES = {
  [A_LIN]: '01920000-0000-7000-8000-0000000039f1',
  [A_BASS]: '01920000-0000-7000-8000-0000000039f2',
};
const insertLeaves = (migrator: Client) =>
  asTenant(migrator, ORG_A, async () => {
    for (const [orgPersonId, leaveId] of Object.entries(LEAVES)) {
      await migrator.query(
        `insert into leave (org_id, id, org_person_id, starts_on, ends_on, status, approved_at)
         values ($1, $2, $3, '2026-03-01', '2026-03-31', 'approved', $4)`,
        [ORG_A, leaveId, orgPersonId, NOW.toString()],
      );
    }
  });

interface Case {
  command: CommandDefinition;
  event: string;
  table: string;
  seeds: boolean;
  input: (n: number) => unknown;
  orgB: unknown;
  created?: string;
}

const CASES: Case[] = [
  {
    command: createAttendanceValueDefCommand,
    event: 'attendance_value_def.defined',
    table: 'attendance_value_def',
    seeds: true,
    input: (n) => ({
      name: `Synthetic value ${String(n)}`,
      color: '#123456',
      category: 'present',
      credit: 1,
    }),
    orgB: undefined,
    created: 'attendanceValueDefId',
  },
  {
    command: updateAttendanceValueDefCommand,
    event: 'attendance_value_def.changed',
    table: 'attendance_value_def',
    seeds: false,
    input: (n) => ({ attendanceValueDefId: V.late, name: `Late ${String(n)}` }),
    orgB: { attendanceValueDefId: ORG_B_ATTENDANCE_VALUES.late, name: 'X' },
  },
  {
    command: recordRsvpCommand,
    event: 'rsvp.changed',
    table: 'rsvp',
    seeds: true,
    input: (n) => ({
      orgPersonId: A_BASS,
      eventId: WINTER.rehearsal2,
      value: n % 2 === 1 ? 'yes' : 'no',
    }),
    orgB: { orgPersonId: B_LIN, eventId: WINTER.rehearsal2, value: 'yes' },
  },
  {
    command: recordAttendanceCommand,
    event: 'attendance.recorded',
    table: 'attendance',
    seeds: true,
    input: (n) => ({
      orgPersonId: A_BASS,
      eventId: SPRING.rehearsal1,
      attendanceValueDefId: n % 2 === 1 ? V.present : V.absent,
      source: 'admin',
    }),
    orgB: {
      orgPersonId: A_BASS,
      eventId: ORG_B_EVENTS.spring.rehearsal1,
      attendanceValueDefId: V.present,
      source: 'admin',
    },
  },
  {
    command: configureAttendancePolicyCommand,
    event: 'attendance_policy.configured',
    table: 'escalation_ladder',
    seeds: false,
    input: (n) => ({
      ...ATTENDANCE_POLICY_PRESETS.cantori,
      name: `Synthetic ladder ${String(n)}`,
      ensembleId: ORG_A_ENSEMBLES.chorus,
    }),
    orgB: {
      ...ATTENDANCE_POLICY_PRESETS.cantori,
      ensembleId: ORG_B_ENSEMBLES.chorus,
    },
    created: 'ladderId',
  },
];

describe('the registry', () => {
  test('lists every attendance command; the seeded ones list only seed.synthetic', () => {
    expect(commands).toEqual(expect.arrayContaining([...attendanceCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...attendanceCommands]);
    expect(
      attendanceCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual([
      'attendance_value_def.create',
      'rsvp.record',
      'attendance.record',
    ]);
    for (const command of attendanceCommands) {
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
      await run(pool, c.command, c.input(1));
      const refused = [
        inOrg(NON_OPERATOR),
        inOrg(ANONYMOUS),
        asSystem('import.commit'),
        ...(c.seeds ? [] : [asSystem('seed.synthetic')]),
      ];
      for (const ctx of refused) {
        await expect(
          run(pool, c.command, c.input(2), ctx),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      if (c.seeds) {
        await run(pool, c.command, c.input(2), asSystem('seed.synthetic'));
      }
      if (c.orgB !== undefined) {
        await expect(run(pool, c.command, c.orgB)).rejects.toBeInstanceOf(
          CommandNotFound,
        );
      }
    },
  );

  dbTest(
    'emits exactly its event, in the same transaction as its audit rows; a create returns the new ID',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const output = (await run(pool, c.command, c.input(1))) as Record<
        string,
        unknown
      >;
      const events = await eventsOf(migrator);
      expect(events.map((e) => [e.type, e.command])).toEqual([
        [c.event, c.command.type],
      ]);
      const xact = events[0]?.xact_id;
      const written = (await auditOf(migrator, c.table)).filter(
        (r) => r.xact_id === xact,
      );
      expect(written.length).toBeGreaterThan(0);
      if (c.created !== undefined) {
        expect(written).toContainEqual(
          expect.objectContaining({ op: 'insert', row_id: output[c.created] }),
        );
      }
    },
  );
});

describe('rejections', () => {
  dbTest(
    'imports reject foreign parents first, while direct marks check event eligibility first',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      const local = { orgPersonId: A_BASS, eventId: SPRING.rehearsal1 };
      const mark = { ...local, attendanceValueDefId: V.present };
      for (const foreign of [
        { orgPersonId: B_LIN },
        { eventId: ORG_B_EVENTS.spring.rehearsal1 },
      ]) {
        await expect(
          run(pool, importRsvpCommand, { ...local, ...foreign, value: 'yes' }),
        ).rejects.toBeInstanceOf(CommandNotFound);
        await expect(
          run(pool, importAttendanceCommand, { ...mark, ...foreign }),
        ).rejects.toBeInstanceOf(CommandNotFound);
      }
      await expect(
        run(pool, importAttendanceCommand, {
          ...local,
          attendanceValueDefId: ORG_B_ATTENDANCE_VALUES.present,
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      for (const [eventId, code] of [
        [WINTER.cancelledRehearsal, 'event_cancelled'],
        [ORG_A_EVENTS.social, 'event_not_attendance_tracked'],
      ]) {
        await expect(
          run(pool, importAttendanceCommand, { ...mark, eventId }),
        ).rejects.toMatchObject({ code, status: 409 });
        for (const foreign of [
          { orgPersonId: B_LIN },
          { attendanceValueDefId: ORG_B_ATTENDANCE_VALUES.present },
        ]) {
          const invalid = { ...mark, eventId, ...foreign };
          await expect(
            run(pool, importAttendanceCommand, invalid),
          ).rejects.toBeInstanceOf(CommandNotFound);
          await expect(
            run(pool, recordAttendanceCommand, { ...invalid, source: 'admin' }),
          ).rejects.toMatchObject({ code, status: 409 });
        }
      }
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  const cases: [string, CommandDefinition, Record<string, unknown>, string][] =
    [
      [
        'attendance_value_def.create: a taken name',
        createAttendanceValueDefCommand,
        { name: 'Late', color: '#123456', category: 'partial', credit: 0.5 },
        'name_taken',
      ],
      [
        'attendance_value_def.update: a taken name',
        updateAttendanceValueDefCommand,
        { attendanceValueDefId: V.partial, name: 'Late' },
        'name_taken',
      ],
      [
        'attendance_value_def.update: the category of a used value',
        updateAttendanceValueDefCommand,
        { attendanceValueDefId: V.late, category: 'present' },
        'attendance_value_in_use',
      ],
      [
        'rsvp.record: virtual while disabled',
        recordRsvpCommand,
        { orgPersonId: A_BASS, eventId: WINTER.rehearsal4, value: 'virtual' },
        'rsvp_value_disabled',
      ],
      [
        'rsvp.record: a cancelled event',
        recordRsvpCommand,
        {
          orgPersonId: A_BASS,
          eventId: WINTER.cancelledRehearsal,
          value: 'yes',
        },
        'event_cancelled',
      ],
      [
        'attendance.record: a cancelled event',
        recordAttendanceCommand,
        {
          orgPersonId: A_BASS,
          eventId: WINTER.cancelledRehearsal,
          attendanceValueDefId: V.present,
          source: 'admin',
        },
        'event_cancelled',
      ],
      [
        'attendance.record: a type that does not track attendance',
        recordAttendanceCommand,
        {
          orgPersonId: A_BASS,
          eventId: ORG_A_EVENTS.social,
          attendanceValueDefId: V.present,
          source: 'kiosk',
        },
        'event_not_attendance_tracked',
      ],
    ];

  dbTest(
    'each has its code, writes no state, event, or audit row, and quotes no input value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      for (const [label, command, input, code] of cases) {
        const error = await rejection(run(pool, command, input));
        expect({ code: error.code, status: error.status }, label).toEqual({
          code,
          status: 409,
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
});

describe('last writer wins (invariant 34)', () => {
  dbTest(
    'RSVPs: later replaces, earlier is superseded with no audit row, equal replaces, the future is clamped, a repeat is a no-op',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const key = { orgPersonId: A_LIN, eventId: WINTER.rehearsal1 };
      const write = (value: string, recordedAt?: string) =>
        outcome(pool, recordRsvpCommand, { ...key, value, recordedAt });
      const t = (day: string) => `2026-10-${day}T12:00:00Z`;
      expect(await write('no', t('25'))).toBe('applied');
      const auditBefore = (await auditOf(migrator, 'rsvp')).length;
      const seen = (await eventsOf(migrator)).length;
      expect(await write('maybe', t('23'))).toBe('superseded');
      expect(await rsvpOf(migrator, key.orgPersonId, key.eventId)).toEqual({
        value: 'no',
        source: 'self',
        recorded_at: iso(t('25')),
      });
      expect(await auditOf(migrator, 'rsvp')).toHaveLength(auditBefore);
      expect(
        (await eventsOf(migrator)).slice(seen).map((e) => [e.type, e.payload]),
      ).toEqual([
        [
          'rsvp.write_superseded',
          { ...key, value: 'maybe', source: 'self', recordedAt: t('23') },
        ],
      ]);
      expect(await write('maybe', t('25'))).toBe('applied');
      expect(
        (await rsvpOf(migrator, key.orgPersonId, key.eventId))?.value,
      ).toBe('maybe');
      expect(await write('yes', '2027-01-01T00:00:00Z')).toBe('applied');
      expect(
        (await rsvpOf(migrator, key.orgPersonId, key.eventId))?.recorded_at,
      ).toBe(iso(NOW));
      const before = await snapshot(migrator);
      expect(await write('yes', '2027-06-01T00:00:00Z')).toBe('unchanged');
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'attendance: later replaces, earlier is superseded, equal replaces; a real mark beats a leave mark, never the reverse',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await insertLeaves(migrator);
      const key = { orgPersonId: A_LIN, eventId: SPRING.rehearsal1 };
      const write = (attendanceValueDefId: string, recordedAt?: string) =>
        outcome(pool, recordAttendanceCommand, {
          ...key,
          attendanceValueDefId,
          source: 'admin',
          recordedAt,
        });
      expect(await write(V.late, '2026-06-01T00:00:00Z')).toBe('applied');
      const auditBefore = (await auditOf(migrator, 'attendance')).length;
      expect(await write(V.absent, '2026-05-01T00:00:00Z')).toBe('superseded');
      expect(await auditOf(migrator, 'attendance')).toHaveLength(auditBefore);
      expect(
        (await markOf(migrator, key.orgPersonId, key.eventId))?.value,
      ).toBe(V.late);
      expect(await write(V.present, '2026-06-01T00:00:00Z')).toBe('applied');
      const [last] = (await eventsOf(migrator)).slice(-1);
      expect(last?.payload).toEqual({
        ...key,
        from: { attendanceValueDefId: V.late, category: 'partial' },
        to: { attendanceValueDefId: V.present, category: 'present' },
        source: 'admin',
        recordedAt: '2026-06-01T00:00:00Z',
      });
      // A leave mark never replaces it: no-op, no event.
      const before = await snapshot(migrator);
      expect(
        await outcome(pool, leaveCommand, {
          ...key,
          attendanceValueDefId: V.excused,
          leaveId: LEAVES[A_LIN],
        }),
      ).toBe('unchanged');
      expect(await snapshot(migrator)).toEqual(before);
      // A leave mark where there's none, then a real mark recorded earlier still replaces it.
      const bass = { orgPersonId: A_BASS, eventId: SPRING.rehearsal2 };
      expect(
        await outcome(pool, leaveCommand, {
          ...bass,
          attendanceValueDefId: V.excused,
          leaveId: LEAVES[A_BASS],
        }),
      ).toBe('applied');
      expect((await markOf(migrator, A_BASS, SPRING.rehearsal2))?.source).toBe(
        'leave',
      );
      expect(
        await outcome(pool, recordAttendanceCommand, {
          ...bass,
          attendanceValueDefId: V.absent,
          source: 'admin',
          recordedAt: '2026-01-01T00:00:00Z',
        }),
      ).toBe('applied');
      expect(await markOf(migrator, A_BASS, SPRING.rehearsal2)).toEqual({
        value: V.absent,
        source: 'admin',
        recorded_at: iso('2026-01-01T00:00:00Z'),
      });
    },
  );

  async function concurrentRsvps(
    pool: Pool,
    first: RecordRsvpInput,
    second: RecordRsvpInput,
  ) {
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...recordRsvpCommand,
      async handler(tx, ctx, input) {
        const result = await recordRsvpCommand.handler(tx, ctx, input);
        written.resolve(undefined);
        // Keep the first answer uncommitted until Postgres sees the second writer waiting on it.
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
    return Promise.all([
      outcome(pool, holdFirst, first),
      written.promise.then(() => outcome(pool, recordRsvpCommand, second)),
    ]);
  }

  for (const { label, orgPersonId, from, op } of [
    {
      label: 'first submissions',
      orgPersonId: A_BASS,
      from: null,
      op: 'insert',
    },
    { label: 'replacements', orgPersonId: A_LIN, from: 'yes', op: 'update' },
  ] as const) {
    dbTest(
      `concurrent identical RSVP ${label} apply, audit and emit only once`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const key = { orgPersonId, eventId: WINTER.rehearsal1 };
        const recordedAt = '2026-10-25T12:00:00Z';
        const input = { ...key, value: 'no', recordedAt } as const;
        const before = (await auditOf(migrator, 'rsvp')).length;
        expect(await concurrentRsvps(pool, input, input)).toEqual([
          'applied',
          'unchanged',
        ]);
        expect(await rsvpOf(migrator, orgPersonId, key.eventId)).toEqual({
          value: 'no',
          source: 'self',
          recorded_at: iso(recordedAt),
        });
        const events = await eventsOf(migrator);
        expect(events.map((e) => [e.type, e.payload])).toEqual([
          [
            'rsvp.changed',
            { ...key, from, to: 'no', source: 'self', recordedAt },
          ],
        ]);
        expect((await auditOf(migrator, 'rsvp')).slice(before)).toMatchObject([
          { op, xact_id: events[0]?.xact_id },
        ]);
      },
    );
  }

  dbTest(
    'concurrent different RSVP answers at the same instant apply in arrival order',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const key = { orgPersonId: A_BASS, eventId: WINTER.rehearsal1 };
      const recordedAt = '2026-10-25T12:00:00Z';
      expect(
        await concurrentRsvps(
          pool,
          { ...key, value: 'no', recordedAt },
          { ...key, value: 'maybe', recordedAt },
        ),
      ).toEqual(['applied', 'applied']);
      expect(await rsvpOf(migrator, key.orgPersonId, key.eventId)).toEqual({
        value: 'maybe',
        source: 'self',
        recorded_at: iso(recordedAt),
      });
      expect(
        (await eventsOf(migrator)).map((e) => [
          e.type,
          e.payload.from,
          e.payload.to,
        ]),
      ).toEqual([
        ['rsvp.changed', null, 'no'],
        ['rsvp.changed', 'no', 'maybe'],
      ]);
    },
  );

  dbTest(
    'two concurrent writes end with the later recorded_at, with one changed event per applied write',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const key = { orgPersonId: A_BASS, eventId: WINTER.rehearsal1 };
      const outcomes = await Promise.all(
        (
          [
            ['no', '2026-10-20T00:00:00Z'],
            ['yes', '2026-10-22T00:00:00Z'],
          ] as const
        ).map(([value, recordedAt]) =>
          outcome(pool, recordRsvpCommand, { ...key, value, recordedAt }),
        ),
      );
      expect(
        await rsvpOf(migrator, key.orgPersonId, key.eventId),
      ).toMatchObject({
        value: 'yes',
        recorded_at: iso('2026-10-22T00:00:00Z'),
      });
      const events = (await eventsOf(migrator)).map((e) => e.type);
      expect(events.filter((t) => t === 'rsvp.changed')).toHaveLength(
        outcomes.filter((o) => o === 'applied').length,
      );
      expect(events.filter((t) => t === 'rsvp.write_superseded')).toHaveLength(
        outcomes.filter((o) => o === 'superseded').length,
      );
    },
  );

  dbTest(
    "importRsvp() never replaces a member's or an admin's answer; a member's later answer replaces an import; importAttendance() records at the event's end",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await run(pool, importRsvpCommand, {
          orgPersonId: A_LIN,
          eventId: WINTER.rehearsal1,
          value: 'no',
        }),
      ).toEqual({ outcome: 'superseded' });
      expect((await rsvpOf(migrator, A_LIN, WINTER.rehearsal1))?.source).toBe(
        'self',
      );
      expect(
        await run(pool, importRsvpCommand, {
          orgPersonId: A_LIN,
          eventId: SPRING.rehearsal1,
          value: 'maybe',
        }),
      ).toEqual({ outcome: 'applied' });
      expect(
        await outcome(pool, recordRsvpCommand, {
          orgPersonId: A_LIN,
          eventId: SPRING.rehearsal1,
          value: 'yes',
        }),
      ).toBe('applied');
      expect(await rsvpOf(migrator, A_LIN, SPRING.rehearsal1)).toMatchObject({
        value: 'yes',
        source: 'self',
      });
      const mark = {
        orgPersonId: A_BASS,
        eventId: SPRING.rehearsal4,
        attendanceValueDefId: V.present,
      };
      expect(await run(pool, importAttendanceCommand, mark)).toEqual({
        outcome: 'applied',
      });
      const before = await snapshot(migrator);
      expect(await run(pool, importAttendanceCommand, mark)).toEqual({
        outcome: 'unchanged',
      });
      expect(await snapshot(migrator)).toEqual(before);
      const end = SYNTHETIC_EVENTS.find(
        (e) => e.id === SPRING.rehearsal4,
      )?.endsAt;
      expect(await markOf(migrator, A_BASS, SPRING.rehearsal4)).toEqual({
        value: V.present,
        source: 'import',
        recorded_at: iso(end ?? ''),
      });
    },
  );
});

describe('RSVP rules', () => {
  dbTest(
    "partial and virtual need the org's setting; RSVPs before a cancellation stay",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const inB = inOrg(OPERATOR, ORG_B);
      const answer = (value: string) =>
        outcome(
          pool,
          recordRsvpCommand,
          {
            orgPersonId: B_LIN,
            eventId: ORG_B_EVENTS.winter.rehearsal1,
            value,
          },
          inB,
        );
      for (const value of ['partial', 'virtual']) {
        expect((await rejection(answer(value))).code, value).toBe(
          'rsvp_value_disabled',
        );
      }
      await run(
        pool,
        updateOrgSettingsCommand,
        { rsvpPartialEnabled: true, rsvpVirtualEnabled: true },
        inB,
      );
      expect(await answer('partial')).toBe('applied');
      expect(await answer('virtual')).toBe('applied');
      await run(pool, recordRsvpCommand, {
        orgPersonId: A_BASS,
        eventId: WINTER.rehearsal4,
        value: 'yes',
      });
      await run(pool, setEventStatusCommand, {
        eventId: WINTER.rehearsal4,
        status: 'cancelled',
      });
      expect((await rsvpOf(migrator, A_BASS, WINTER.rehearsal4))?.value).toBe(
        'yes',
      );
      expect(
        (
          await rejection(
            run(pool, recordRsvpCommand, {
              orgPersonId: A_BASS,
              eventId: WINTER.rehearsal4,
              value: 'no',
            }),
          )
        ).code,
      ).toBe('event_cancelled');
    },
  );
});

describe('attendance values', () => {
  async function raceFirstUse(freshDb: FreshDb, first: 'mark' | 'category') {
    const { migrator, pool } = await seeded(freshDb);
    // Every seeded value already has marks.
    const { attendanceValueDefId } = await runCommand(
      pool,
      inOrg(),
      createAttendanceValueDefCommand,
      { name: 'Early', color: '#123456', category: 'partial', credit: '0.5' },
    );
    const seen = (await eventsOf(migrator)).length;
    const key = { orgPersonId: A_BASS, eventId: SPRING.rehearsal1 };
    const mark = {
      command: recordAttendanceCommand,
      input: { ...key, attendanceValueDefId, source: 'admin' },
    };
    const change = {
      command: updateAttendanceValueDefCommand,
      input: { attendanceValueDefId, category: 'present' },
    };
    const leader = first === 'mark' ? mark : change;
    const follower = first === 'mark' ? change : mark;
    const command: CommandDefinition = leader.command;
    const written = Promise.withResolvers<undefined>();
    let finished = false;
    const holdFirst = defineCommand({
      ...command,
      async handler(tx, ctx, input) {
        const result = await command.handler(tx, ctx, input);
        written.resolve(undefined);
        // Hold the first write until Postgres sees the second waiting. If it
        // slips through, let both commit so the assertions see the bad result.
        const blockedOrFinished = async () => {
          const { rows } = await tx.execute(sql`
            select 1 from pg_locks
            where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
          return finished || rows.length > 0;
        };
        await expect.poll(blockedOrFinished, { timeout: 5000 }).toBe(true);
        return result;
      },
    });
    const [firstResult, secondResult] = await Promise.all([
      run(pool, holdFirst, leader.input),
      written.promise
        .then(() => run(pool, follower.command, follower.input))
        .catch((error: unknown) => error)
        .finally(() => {
          finished = true;
        }),
    ]);

    expect(await markOf(migrator, key.orgPersonId, key.eventId)).toMatchObject({
      value: attendanceValueDefId,
    });
    const { rows } = await asTenant(migrator, ORG_A, () =>
      drizzle({ client: migrator }).execute(sql`
        select category from attendance_value_def
        where org_id = ${ORG_A} and id = ${attendanceValueDefId}
      `),
    );
    const events = (await eventsOf(migrator)).slice(seen);
    return { attendanceValueDefId, firstResult, secondResult, rows, events };
  }

  dbTest(
    'a first mark rejects a concurrent category change without a change event',
    async ({ freshDb }) => {
      const { attendanceValueDefId, firstResult, secondResult, rows, events } =
        await raceFirstUse(freshDb, 'mark');
      expect(firstResult).toEqual({ outcome: 'applied' });
      expect(secondResult).toBeInstanceOf(CommandRejected);
      expect(secondResult).toMatchObject({
        code: 'attendance_value_in_use',
        status: 409,
      });
      expect(rows).toEqual([{ category: 'partial' }]);
      expect(events).toMatchObject([
        {
          type: 'attendance.recorded',
          payload: {
            from: null,
            to: { attendanceValueDefId, category: 'partial' },
          },
        },
      ]);
    },
  );

  dbTest(
    'a category change makes a concurrent first mark emit the new category',
    async ({ freshDb }) => {
      const { attendanceValueDefId, firstResult, secondResult, rows, events } =
        await raceFirstUse(freshDb, 'category');
      expect(firstResult).toEqual({ changed: ['category'] });
      expect(secondResult).toEqual({ outcome: 'applied' });
      expect(rows).toEqual([{ category: 'present' }]);
      expect(events).toMatchObject([
        {
          type: 'attendance_value_def.changed',
          payload: { attendanceValueDefId, changedFields: ['category'] },
        },
        {
          type: 'attendance.recorded',
          payload: {
            from: null,
            to: { attendanceValueDefId, category: 'present' },
          },
        },
      ]);
    },
  );

  dbTest(
    "changing a used value's credit is allowed and re-scores countedAttendance()",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const points = () =>
        asTenant(migrator, ORG_A, async () => {
          const { rows } = await drizzle({ client: migrator }).execute<{
            points: string;
          }>(
            sql`select c.absence_points::text as points from ${countedAttendance(
              {
                eventId: SPRING.rehearsal1,
                orgPersonId: A_ALTO,
                rounding: 'none',
              },
            )} c`,
          );
          return rows.map((r) => Number(r.points));
        });
      expect(await points()).toEqual([0.5]);
      expect(
        await run(pool, updateAttendanceValueDefCommand, {
          attendanceValueDefId: V.late,
          credit: '0.25',
        }),
      ).toEqual({ changed: ['credit'] });
      expect(await points()).toEqual([0.75]);
    },
  );
});

describe('leaks', () => {
  dbTest(
    'no domain event payload contains the RSVP note or the attendance note',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const rsvpNote = canary('rsvp-note');
      const markNote = canary('attendance-note');
      await run(pool, recordRsvpCommand, {
        orgPersonId: A_BASS,
        eventId: WINTER.concert,
        value: 'maybe',
        note: rsvpNote,
      });
      await run(pool, recordRsvpCommand, {
        orgPersonId: A_BASS,
        eventId: WINTER.concert,
        value: 'no',
        note: rsvpNote,
        recordedAt: '2026-01-01T00:00:00Z',
      });
      for (const recordedAt of [undefined, '2026-01-01T00:00:00Z']) {
        await run(pool, recordAttendanceCommand, {
          orgPersonId: A_BASS,
          eventId: SPRING.concert,
          attendanceValueDefId: V.present,
          source: 'qr',
          attendanceNote: markNote,
          recordedAt,
        });
      }
      const text = JSON.stringify(await eventsOf(migrator));
      expect(text).toContain('rsvp.write_superseded');
      expect(text).toContain('attendance.write_superseded');
      expect(text).not.toContain(rsvpNote);
      expect(text).not.toContain(markNote);
    },
  );
});

dbTest(
  'timeTravelFilter binds a microsecond cutoff and exempts only imported RSVPs',
  async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const instant = Temporal.Instant.from('2026-10-28T11:00:00.000001Z');
    const eventId = WINTER.rehearsal2;
    const people = [A_LIN, A_ALTO, A_BASS];
    for (const [idx, orgPersonId] of people.entries()) {
      const key = {
        eventId,
        orgPersonId,
        recordedAt: instant.add({ microseconds: idx - 1 }).toString(),
      };
      expect(
        await outcome(pool, recordRsvpCommand, {
          ...key,
          value: 'yes',
          source: 'self',
        }),
      ).toBe('applied');
      expect(
        await outcome(pool, recordAttendanceCommand, {
          ...key,
          attendanceValueDefId: V.present,
          source: 'admin',
        }),
      ).toBe('applied');
    }
    const imported = { eventId: SPRING.rehearsal4, orgPersonId: A_BASS };
    expect(
      await outcome(pool, importRsvpCommand, { ...imported, value: 'no' }),
    ).toBe('applied');
    expect(
      await outcome(pool, importAttendanceCommand, {
        ...imported,
        attendanceValueDefId: V.present,
      }),
    ).toBe('applied');

    const visible = (
      table: typeof schema.rsvp | typeof schema.attendance,
      at: Temporal.Instant | null,
      importedOnly = false,
    ) => {
      const ctx = inOrg();
      const time = timeContext(ctx.wallClock, at ? { instant: at } : null);
      return withReadTransaction(pool, { ...ctx, ...time }, async (db) => {
        const filter = timeTravelFilter(table, time.timeTravel);
        const query = db
          .select({ id: table.orgPersonId })
          .from(table)
          .where(
            and(
              eq(table.orgId, ORG_A),
              eq(table.eventId, importedOnly ? imported.eventId : eventId),
              importedOnly
                ? eq(table.orgPersonId, imported.orgPersonId)
                : undefined,
              filter,
            ),
          )
          .orderBy(table.recordedAt);
        if (at) {
          const statement = query.toSQL();
          expect(statement.sql).toMatch(/recorded_at" <= \$\d+/);
          expect(statement.sql).not.toContain(encodeInstant(at));
          expect(statement.params).toContain(encodeInstant(at));
        } else expect(filter).toBeUndefined();
        return (await query).map((row) => row.id);
      });
    };
    for (const table of [schema.rsvp, schema.attendance]) {
      const ids = await visible(table, instant);
      expect(ids.filter((id) => people.includes(id))).toEqual(
        people.slice(0, 2),
      );
      expect(
        (await visible(table, null)).filter((id) => people.includes(id)),
      ).toEqual(people);
    }
    const early = Temporal.Instant.from('1970-01-01T00:00:00Z');
    expect(await visible(schema.rsvp, instant, true)).toEqual([A_BASS]);
    expect(await visible(schema.rsvp, early, true)).toEqual([A_BASS]);
    const end = SYNTHETIC_EVENTS.find((e) => e.id === imported.eventId)?.endsAt;
    if (!end) throw new Error('missing fixture event');
    expect(
      await visible(schema.attendance, end.subtract({ microseconds: 1 }), true),
    ).toEqual([]);
    expect(await visible(schema.attendance, end, true)).toEqual([A_BASS]);
  },
);
