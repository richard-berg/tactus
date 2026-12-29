// Schedule commands (#32), run through runCommand() as tactus_app after seedSchedule().
import { Temporal } from '@tactus/clock';
import { schema, type Actor } from '@tactus/db';
import {
  EventTiming,
  PRODUCTION_STATES,
  productionTransition,
  type ProductionState,
} from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_EVENT_TYPES,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B_ENSEMBLES,
  ORG_B_EVENT_TYPES,
  ORG_B_EVENTS,
  ORG_B_PRODUCTIONS,
  ORG_B_SEASONS,
  PERSON_LINKED,
  seedSchedule,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import { defineCustomFieldCommand } from '../custom-fields/index.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import {
  CommandForbidden,
  CommandInputError,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { commands } from '../registry.ts';
import {
  setRosterEventOverrideCommand,
  setRosterSectionOverrideCommand,
} from '../rosters/index.ts';
import { runCommand } from '../run.ts';
import {
  createEnsembleCommand,
  createSeasonCommand,
  createSectionCommand,
} from '../structure/index.ts';
import { systemActor } from '../system.ts';
import { context, poolDouble } from '../testing/fixtures.ts';
import {
  createEventCommand,
  createEventTypeCommand,
  createProduction,
  createProductionCommand,
  scheduleCommands,
  setEventStatusCommand,
  transitionProduction,
  transitionProductionCommand,
  updateEventCommand,
  updateEventTypeCommand,
  updateProductionCommand,
} from './index.ts';
import { resolveTiming } from './shared.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const T = ORG_A_EVENT_TYPES;
const P = ORG_A_PRODUCTIONS;
const E = ORG_A_EVENTS;
const NOW = SYNTHETIC_NOW;

const inOrg = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: ORG_A, actor });
const asSystem = (purpose: string) =>
  context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedSchedule(migrator);
  return { migrator, pool: freshDb.appPool() };
}

/** Rows of `sql` as the migrator, with org A as the tenant. */
const rowsOf = <T>(migrator: Client, sql: string, params: unknown[] = []) =>
  asTenant(migrator, ORG_A, async () => {
    const { rows } = await migrator.query(sql, params);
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

const eventAuditOf = (migrator: Client) =>
  rowsOf<{
    op: string;
    row_id: string;
    changed_columns: string[] | null;
    xact_id: string;
  }>(
    migrator,
    `select op, row_id, changed_columns, xact_id::text from audit_log
     where table_name = $1 order by audit_log.xact_id, audit_log.xact_seq`,
    ['event'],
  );

const STATE_TABLES = [
  'domain_event',
  'audit_log',
  'event_type',
  'production',
  'event',
] as const;

/** Row counts of org A's schedule tables, events, and audit rows. */
const snapshot = (migrator: Client) =>
  rowsOf<{ counts: Record<string, number> }>(
    migrator,
    `select json_build_object(${STATE_TABLES.map(
      (t) => `'${t}', (select count(*) from ${t})`,
    ).join(', ')}) as counts`,
  ).then((rows) => rows[0]?.counts);

const run = (pool: Pool, command: unknown, input: unknown, ctx = inOrg()) =>
  runCommand(pool, ctx, command as CommandDefinition, input);

function holdUntilBlocked(command: CommandDefinition) {
  const written = Promise.withResolvers<undefined>();
  const holdFirst = defineCommand({
    ...command,
    async handler(tx, ctx, input) {
      const result = await command.handler(tx, ctx, input);
      written.resolve(undefined);
      // Commit only once Postgres sees the second writer waiting on this transaction.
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
  return { holdFirst, written: written.promise };
}

/** Runs a create command and returns its output, the new ID by key. */
const create = (pool: Pool, command: unknown, input: unknown) =>
  run(pool, command, input) as Promise<{
    eventTypeId: string;
    productionId: string;
    eventId: string;
  }>;

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

/** An org-A event row as Drizzle reads it. */
const eventRow = (migrator: Client, eventId: string) =>
  asTenant(migrator, ORG_A, () =>
    drizzle({ client: migrator, schema })
      .select()
      .from(schema.event)
      .where(eq(schema.event.id, eventId)),
  ).then((rows) => rows[0]);

/** Sets a production's state directly, as the migrator. */
const setState = (
  migrator: Client,
  productionId: string,
  state: ProductionState,
) =>
  asTenant(migrator, ORG_A, () =>
    migrator.query('update production set state = $2 where id = $1', [
      productionId,
      state,
    ]),
  );

const timed = (n: number) => ({
  allDay: false,
  startsAt: `2027-03-0${String(n)}T00:00:00Z`,
  endsAt: `2027-03-0${String(n)}T02:00:00Z`,
});

interface Case {
  command: CommandDefinition;
  events: string[];
  table: string;
  /** Whether it lists `seed.synthetic`. */
  seeds: boolean;
  /** A valid input; `n` keeps repeated runs distinct. */
  input: (n: number) => unknown;
  /** An input naming an org-B row. */
  orgB: unknown;
  /** The output's new-row ID key, for create commands. */
  created?: string;
}

const CASES: Case[] = [
  {
    command: createEventTypeCommand,
    events: ['event_type.defined'],
    table: 'event_type',
    seeds: true,
    input: (n) => ({
      name: `Sectional ${String(n)}`,
      color: '#123456',
      tracksAttendance: true,
      defaultWeight: 1,
      defaultInvitationMode: 'rsvp',
    }),
    // event_type.create names no other row; this case's org-B input is an org-B type update.
    orgB: undefined,
    created: 'eventTypeId',
  },
  {
    command: updateEventTypeCommand,
    events: ['event_type.changed'],
    table: 'event_type',
    seeds: false,
    input: (n) => ({ eventTypeId: T.board, name: `Board ${String(n)}` }),
    orgB: { eventTypeId: ORG_B_EVENT_TYPES.board, name: 'Renamed' },
  },
  {
    command: createProductionCommand,
    events: ['production.created'],
    table: 'production',
    seeds: true,
    input: (n) => ({
      ensembleId: ORG_A_ENSEMBLES.chorus,
      seasonId: ORG_A_SEASONS['2026-27'],
      name: `Synthetic Gig ${String(n)}`,
      state: 'proposed',
    }),
    orgB: {
      ensembleId: ORG_B_ENSEMBLES.chorus,
      seasonId: ORG_A_SEASONS['2026-27'],
      name: 'X',
      state: 'proposed',
    },
    created: 'productionId',
  },
  {
    command: updateProductionCommand,
    events: ['production.changed'],
    table: 'production',
    seeds: false,
    input: (n) => ({ productionId: P.gig, name: `Gig ${String(n)}` }),
    orgB: { productionId: ORG_B_PRODUCTIONS.winter, name: 'Renamed' },
  },
  {
    command: transitionProductionCommand,
    events: ['production.state_changed'],
    table: 'production',
    seeds: true,
    input: (n) => ({
      productionId: P.gig,
      to: n % 2 === 1 ? 'confirmed' : 'polling',
      backward: n % 2 === 0,
    }),
    orgB: { productionId: ORG_B_PRODUCTIONS.winter, to: 'completed' },
  },
  {
    command: createEventCommand,
    events: ['event.created'],
    table: 'event',
    seeds: true,
    input: (n) => ({
      productionId: P.winter,
      eventTypeId: T.rehearsal,
      title: `Synthetic sectional ${String(n)}`,
      timing: timed(n),
    }),
    orgB: {
      productionId: ORG_B_PRODUCTIONS.winter,
      eventTypeId: T.rehearsal,
      title: 'X',
      timing: timed(1),
    },
    created: 'eventId',
  },
  {
    command: updateEventCommand,
    events: ['event.changed'],
    table: 'event',
    seeds: false,
    input: (n) => ({
      eventId: E.winter.rehearsal2,
      title: `Rehearsal ${String(n)}`,
    }),
    orgB: { eventId: ORG_B_EVENTS.winter.rehearsal2, title: 'Renamed' },
  },
  {
    command: setEventStatusCommand,
    events: ['event.cancelled', 'event.changed'],
    table: 'event',
    seeds: true,
    input: (n) => ({
      eventId: E.winter.rehearsal2,
      status: n % 2 === 1 ? 'cancelled' : 'scheduled',
    }),
    orgB: { eventId: ORG_B_EVENTS.winter.rehearsal2, status: 'cancelled' },
  },
];

describe('the registry', () => {
  test('lists every schedule command; the seeded ones list only seed.synthetic', () => {
    expect(commands).toEqual(expect.arrayContaining([...scheduleCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...scheduleCommands]);
    expect(
      scheduleCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual([
      'event_type.create',
      'production.create',
      'production.transition',
      'event.create',
      'event.set_status',
    ]);
    for (const command of scheduleCommands) {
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
        [c.events[0], c.command.type],
      ]);
      const xact = events[0]?.xact_id;
      const written = (await auditOf(migrator, c.table)).filter(
        (r) => r.xact_id === xact,
      );
      expect(written.length).toBeGreaterThan(0);
      expect(
        (await auditOf(migrator, 'domain_event')).map((r) => r.xact_id),
      ).toEqual([xact]);
      if (c.created !== undefined) {
        const id = output[c.created];
        expect(typeof id).toBe('string');
        expect(written).toContainEqual(
          expect.objectContaining({ op: 'insert', row_id: id }),
        );
      }
    },
  );
});

describe('rejections', () => {
  const cases: [
    string,
    CommandDefinition,
    Record<string, unknown>,
    string,
    number,
  ][] = [
    [
      'event_type.create: a taken name',
      createEventTypeCommand,
      {
        name: 'Rehearsal',
        color: '#123456',
        tracksAttendance: true,
        defaultWeight: '1',
        defaultInvitationMode: 'rsvp',
      },
      'name_taken',
      409,
    ],
    [
      'event_type.update: a taken name',
      updateEventTypeCommand,
      { eventTypeId: T.board, name: 'Concert' },
      'name_taken',
      409,
    ],
    [
      'production.create: completed',
      createProductionCommand,
      {
        ensembleId: ORG_A_ENSEMBLES.chorus,
        seasonId: ORG_A_SEASONS['2026-27'],
        name: 'Synthetic Completed',
        state: 'completed',
      },
      'invalid_initial_state',
      422,
    ],
    [
      'production.create: cancelled',
      createProductionCommand,
      {
        ensembleId: ORG_A_ENSEMBLES.chorus,
        seasonId: ORG_A_SEASONS['2026-27'],
        name: 'Synthetic Cancelled',
        state: 'cancelled',
      },
      'invalid_initial_state',
      422,
    ],
    [
      'production.create: an unknown custom key',
      createProductionCommand,
      {
        ensembleId: ORG_A_ENSEMBLES.chorus,
        seasonId: ORG_A_SEASONS['2026-27'],
        name: 'Synthetic Custom',
        state: 'proposed',
        custom: { no_such_field: 'Synthetic value' },
      },
      'invalid_custom_field',
      422,
    ],
    [
      'production.transition: completed to cancelled',
      transitionProductionCommand,
      { productionId: P.spring, to: 'cancelled' },
      'invalid_transition',
      409,
    ],
    [
      'production.transition: backward without the flag',
      transitionProductionCommand,
      { productionId: P.winter, to: 'polling' },
      'backward_not_confirmed',
      409,
    ],
    [
      'event.create: an offset as the zone',
      createEventCommand,
      {
        eventTypeId: T.rehearsal,
        title: 'Synthetic offset',
        timing: { ...timed(1), timeZone: '+05:00' },
      },
      'invalid_time_zone',
      422,
    ],
    [
      'event.create: an unknown zone',
      createEventCommand,
      {
        eventTypeId: T.rehearsal,
        title: 'Synthetic Mars',
        timing: { ...timed(1), timeZone: 'Mars/Olympus' },
      },
      'invalid_time_zone',
      422,
    ],
    [
      'event.create: ending when it starts',
      createEventCommand,
      {
        eventTypeId: T.rehearsal,
        title: 'Synthetic empty',
        timing: { ...timed(1), endsAt: timed(1).startsAt },
      },
      'invalid_range',
      422,
    ],
    [
      'event.create: an all-day event ending before it starts',
      createEventCommand,
      {
        eventTypeId: T.rehearsal,
        title: 'Synthetic backwards',
        timing: {
          allDay: true,
          startDate: '2027-03-02',
          endDate: '2027-03-01',
        },
      },
      'invalid_range',
      422,
    ],
    [
      'event.create: an all-day event confined to a skipped local date',
      createEventCommand,
      {
        eventTypeId: T.social,
        title: 'Synthetic skipped day',
        timing: {
          allDay: true,
          startDate: '2011-12-30',
          endDate: '2011-12-30',
          timeZone: 'Pacific/Apia',
        },
      },
      'invalid_range',
      422,
    ],
    [
      'event.create: a call after the start',
      createEventCommand,
      {
        eventTypeId: T.rehearsal,
        title: 'Synthetic late call',
        timing: { ...timed(1), callAt: '2027-03-01T00:00:01Z' },
      },
      'invalid_call_time',
      422,
    ],
    [
      'event.create: an unknown custom key',
      createEventCommand,
      {
        eventTypeId: T.rehearsal,
        title: 'Synthetic custom',
        timing: timed(1),
        custom: { no_such_field: 'Synthetic value' },
      },
      'invalid_custom_field',
      422,
    ],
    [
      'event.update: a call after the new start',
      updateEventCommand,
      {
        eventId: E.winter.rehearsal2,
        timing: { ...timed(1), callAt: '2027-03-01T01:00:00Z' },
      },
      'invalid_call_time',
      422,
    ],
    [
      'event.update: an unknown zone',
      updateEventCommand,
      {
        eventId: E.winter.rehearsal2,
        timing: { ...timed(1), timeZone: 'Mars/Olympus' },
      },
      'invalid_time_zone',
      422,
    ],
  ];

  dbTest(
    'each has its code and status, writes no state, event, or audit row, and quotes no input value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      for (const [label, command, input, code, status] of cases) {
        const error = await rejection(run(pool, command, input));
        expect({ code: error.code, status: error.status }, label).toEqual({
          code,
          status,
        });
        const text = `${error.message} ${JSON.stringify(error)}`;
        const values = JSON.stringify(input).match(/"[^"]{8,}"/g) ?? [];
        for (const value of values) {
          const raw = JSON.parse(value) as string;
          if (raw.startsWith('#') || raw === 'no_such_field') continue;
          expect(text, label).not.toContain(raw);
        }
        expect(await snapshot(migrator), label).toEqual(before);
      }
      // Every code in the spec's table has a case.
      expect(new Set(cases.map((c) => c[3]))).toEqual(
        new Set([
          'name_taken',
          'invalid_initial_state',
          'invalid_transition',
          'backward_not_confirmed',
          'invalid_time_zone',
          'invalid_range',
          'invalid_call_time',
          'invalid_custom_field',
        ]),
      );
    },
  );
});

describe('invariant 7: production.transition', () => {
  dbTest(
    'every forward pair succeeds; every backward pair needs the flag; every invalid pair is refused',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const productionId = P.gig;
      for (const from of PRODUCTION_STATES) {
        for (const to of PRODUCTION_STATES) {
          const label = `${from} → ${to}`;
          const expected = productionTransition(from, to);
          const attempt = async (backward?: boolean) => {
            await setState(migrator, productionId, from);
            const before = await snapshot(migrator);
            const result = run(pool, transitionProductionCommand, {
              productionId,
              to,
              ...(backward === undefined ? {} : { backward }),
            });
            return { before, result };
          };
          if (!expected.ok) {
            const { before, result } = await attempt(true);
            expect((await rejection(result)).code, label).toBe(
              'invalid_transition',
            );
            expect(await snapshot(migrator), label).toEqual(before);
            continue;
          }
          if (expected.direction === 'backward') {
            const { before, result } = await attempt();
            expect((await rejection(result)).code, label).toBe(
              'backward_not_confirmed',
            );
            expect(await snapshot(migrator), label).toEqual(before);
          }
          const seen = (await eventsOf(migrator)).length;
          const { result } = await attempt(
            expected.direction === 'backward' ? true : undefined,
          );
          expect(await result, label).toEqual({
            from,
            to,
            direction: expected.direction,
          });
          const emitted = (await eventsOf(migrator)).slice(seen);
          expect(
            emitted.map((e) => [e.type, e.payload]),
            label,
          ).toEqual([
            [
              'production.state_changed',
              { productionId, from, to, direction: expected.direction },
            ],
          ]);
          const [row] = await rowsOf<{ state: string }>(
            migrator,
            'select state from production where id = $1',
            [productionId],
          );
          expect(row?.state, label).toBe(to);
        }
      }
    },
  );

  for (const [first, second] of [
    ['completed', 'cancelled'],
    ['cancelled', 'completed'],
  ] as const) {
    dbTest(
      `a concurrent move to ${second} rechecks the state after confirmed → ${first} commits`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const productionId = P.winter;
        const before = (await auditOf(migrator, 'production')).length;
        const { holdFirst, written } = holdUntilBlocked(
          transitionProductionCommand,
        );
        const [result, error] = await Promise.all([
          run(pool, holdFirst, { productionId, to: first }),
          rejection(
            written.then(() =>
              run(pool, transitionProductionCommand, {
                productionId,
                to: second,
              }),
            ),
          ),
        ]);

        const expected = { from: 'confirmed', to: first, direction: 'forward' };
        expect(result).toEqual(expected);
        expect(error).toMatchObject({
          code: 'invalid_transition',
          status: 409,
        });
        expect(
          await rowsOf(
            migrator,
            'select state from production where org_id = $1 and id = $2',
            [ORG_A, productionId],
          ),
        ).toEqual([{ state: first }]);

        const events = await eventsOf(migrator);
        expect(events).toMatchObject([
          {
            type: 'production.state_changed',
            command: transitionProductionCommand.type,
            payload: { productionId, ...expected },
          },
        ]);
        expect((await auditOf(migrator, 'production')).slice(before)).toEqual([
          { op: 'update', row_id: productionId, xact_id: events[0]?.xact_id },
        ]);
      },
    );
  }

  dbTest(
    'production.create accepts proposed, polling, and confirmed',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const state of ['proposed', 'polling', 'confirmed'] as const) {
        const { productionId } = await create(pool, createProductionCommand, {
          ensembleId: ORG_A_ENSEMBLES.chamber,
          seasonId: ORG_A_SEASONS['2026-27'],
          name: `Synthetic ${state}`,
          state,
          invitationModeOverride: 'may_apply',
        });
        expect(
          await rowsOf(
            migrator,
            'select state, invitation_mode_override as mode from production where id = $1',
            [productionId],
          ),
        ).toEqual([{ state, mode: 'may_apply' }]);
      }
    },
  );

  dbTest(
    'the import path: created in confirmed and completed in one transaction, two events, one xact_id',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const importHistorical = defineCommand({
        type: 'synthetic.import_production',
        scope: 'org',
        input: z.object({}),
        authorize: () => Promise.resolve(),
        async handler(tx, ctx) {
          const { productionId } = await createProduction(tx, ctx, {
            ensembleId: ORG_A_ENSEMBLES.chorus,
            seasonId: ORG_A_SEASONS['2025-26'],
            name: 'Synthetic Historical',
            state: 'confirmed',
          });
          await transitionProduction(tx, ctx, {
            productionId,
            to: 'completed',
          });
          return { productionId };
        },
      });
      const { productionId } = await runCommand(
        pool,
        inOrg(),
        importHistorical,
        {},
      );
      const events = await eventsOf(migrator);
      expect(events.map((e) => [e.type, e.payload])).toEqual([
        [
          'production.created',
          {
            productionId,
            ensembleId: ORG_A_ENSEMBLES.chorus,
            seasonId: ORG_A_SEASONS['2025-26'],
            name: 'Synthetic Historical',
            state: 'confirmed',
          },
        ],
        [
          'production.state_changed',
          {
            productionId,
            from: 'confirmed',
            to: 'completed',
            direction: 'forward',
          },
        ],
      ]);
      expect(new Set(events.map((e) => e.xact_id)).size).toBe(1);
    },
  );
});

describe('events and time', () => {
  test('event.create rejects excessive fractional precision before connecting', async () => {
    const pool = poolDouble();
    const result = runCommand(pool, inOrg(), createEventCommand, {
      eventTypeId: T.rehearsal,
      title: 'Synthetic rehearsal',
      timing: { ...timed(1), startsAt: '2027-03-01T00:00:00.1234567890Z' },
    });
    await expect(result).rejects.toBeInstanceOf(CommandInputError);
    await expect(result).rejects.toMatchObject({
      code: 'invalid_input',
      issues: [{ path: ['timing', 'startsAt'], code: 'custom' }],
    });
    expect(pool.connects).toBe(0);
  });

  test('timed events truncate nanoseconds to microseconds after applying the offset', async () => {
    const timing = EventTiming.parse({
      ...timed(1),
      startsAt: '2027-03-01T01:00:00.123456789+01:00',
    });
    const resolved = await resolveTiming(timing, () => Promise.resolve('UTC'));
    expect(resolved.startsAt.toString()).toBe('2027-03-01T00:00:00.123456Z');
  });

  test('only an omitted call can inherit a stored time that fits the new schedule', async () => {
    const zone = () => Promise.resolve('UTC');
    const timing = EventTiming.parse(timed(1));
    const call = Temporal.Instant.from('2027-02-28T23:30:00Z');
    const late = Temporal.Instant.from('2027-03-01T00:30:00Z');
    expect((await resolveTiming(timing, zone)).callAt).toBeNull();
    expect((await resolveTiming(timing, zone, call)).callAt?.equals(call)).toBe(
      true,
    );
    expect((await resolveTiming(timing, zone, late)).callAt).toBeNull();
    const explicit = (callAt: string | null) =>
      resolveTiming({ ...timed(1), allDay: false, callAt }, zone, call);
    expect((await explicit(null)).callAt).toBeNull();
    await expect(explicit(late.toString())).rejects.toMatchObject({
      code: 'invalid_call_time',
    });
    const allDay = {
      allDay: true,
      startDate: '2027-03-01',
      endDate: '2027-03-01',
    } as const;
    expect((await resolveTiming(allDay, zone, call)).callAt).toBeNull();
  });

  dbTest(
    'a timed event in Europe/London round-trips its instants, zone, and call time exactly',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { eventId } = await create(pool, createEventCommand, {
        eventTypeId: T.concert,
        title: 'Synthetic London concert',
        timing: {
          allDay: false,
          startsAt: '2026-11-10T20:30:00.123456+01:00',
          endsAt: '2026-11-10T21:45:59.654321Z',
          callAt: '2026-11-10T18:00:00.000001Z',
          timeZone: 'europe/london',
        },
        location: 'Synthetic Hall',
        public: true,
      });
      const row = await eventRow(migrator, eventId);
      expect({
        startsAt: row?.startsAt.toString(),
        endsAt: row?.endsAt.toString(),
        callAt: row?.callAt?.toString(),
        timeZone: row?.timeZone,
        allDay: row?.allDay,
        status: row?.status,
        productionId: row?.productionId,
        scheduleChangedAt: row?.scheduleChangedAt,
      }).toEqual({
        startsAt: '2026-11-10T19:30:00.123456Z',
        endsAt: '2026-11-10T21:45:59.654321Z',
        callAt: '2026-11-10T18:00:00.000001Z',
        timeZone: 'Europe/London',
        allDay: false,
        status: 'scheduled',
        productionId: null,
        scheduleChangedAt: null,
      });
      const [created] = await eventsOf(migrator);
      expect(created?.payload).toEqual({
        eventId,
        productionId: null,
        eventTypeId: T.concert,
        title: 'Synthetic London concert',
        startsAt: '2026-11-10T19:30:00.123456Z',
        endsAt: '2026-11-10T21:45:59.654321Z',
        allDay: false,
        status: 'scheduled',
      });
    },
  );

  dbTest(
    "all-day events store their dates and derived instants; DST days are 25 hours; a new zone recomputes; the org's zone is the default",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { eventId } = await create(pool, createEventCommand, {
        productionId: P.winter,
        eventTypeId: T.social,
        title: 'Synthetic long weekend',
        timing: {
          allDay: true,
          startDate: '2026-11-27',
          endDate: '2026-11-29',
        },
      });
      const stored = await eventRow(migrator, eventId);
      expect({
        allDay: stored?.allDay,
        startDate: stored?.startDate?.toString(),
        endDate: stored?.endDate?.toString(),
        startsAt: stored?.startsAt.toString(),
        endsAt: stored?.endsAt.toString(),
        timeZone: stored?.timeZone,
        callAt: stored?.callAt,
      }).toEqual({
        allDay: true,
        startDate: '2026-11-27',
        endDate: '2026-11-29',
        startsAt: '2026-11-27T05:00:00Z',
        endsAt: '2026-11-30T05:00:00Z',
        timeZone: 'America/New_York',
        callAt: null,
      });

      const { eventId: dstId } = await create(pool, createEventCommand, {
        eventTypeId: T.social,
        title: 'Synthetic DST day',
        timing: {
          allDay: true,
          startDate: '2026-11-01',
          endDate: '2026-11-01',
        },
      });
      const dst = await eventRow(migrator, dstId);
      expect(dst?.startsAt.until(dst.endsAt).total('hours')).toBe(25);

      const result = await run(pool, updateEventCommand, {
        eventId,
        timing: {
          allDay: true,
          startDate: '2026-11-27',
          endDate: '2026-11-29',
          timeZone: 'America/Los_Angeles',
        },
      });
      expect(result).toEqual({
        changed: ['starts_at', 'ends_at', 'time_zone'],
        scheduleChanged: true,
      });
      const moved = await eventRow(migrator, eventId);
      expect([moved?.startsAt.toString(), moved?.endsAt.toString()]).toEqual([
        '2026-11-27T08:00:00Z',
        '2026-11-30T08:00:00Z',
      ]);
      expect(moved?.scheduleChangedAt?.toString()).toBe(NOW.toString());
    },
  );

  dbTest(
    'event.update: an all-day event can span a skipped date but cannot shrink to that date alone',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { eventId } = await create(pool, createEventCommand, {
        eventTypeId: T.social,
        title: 'Synthetic Apia weekend',
        timing: {
          allDay: true,
          startDate: '2011-12-29',
          endDate: '2011-12-31',
          timeZone: 'Pacific/Apia',
        },
      });
      const before = await snapshot(migrator);
      const error = await rejection(
        run(pool, updateEventCommand, {
          eventId,
          timing: {
            allDay: true,
            startDate: '2011-12-30',
            endDate: '2011-12-30',
          },
        }),
      );
      expect(error).toMatchObject({ code: 'invalid_range', status: 422 });
      expect(await snapshot(migrator)).toEqual(before);
      const row = await eventRow(migrator, eventId);
      expect(row?.startDate?.toString()).toBe('2011-12-29');
      expect(row?.endDate?.toString()).toBe('2011-12-31');
      expect(row?.startsAt.toString()).toBe('2011-12-29T10:00:00Z');
      expect(row?.endsAt.toString()).toBe('2011-12-31T10:00:00Z');
      expect(row?.scheduleChangedAt).toBeNull();
    },
  );

  async function eventWithCasedIds(freshDb: FreshDb) {
    const { migrator, pool } = await seeded(freshDb);
    // The seeded IDs have one letter. At SYNTHETIC_NOW the UUIDv7 timestamp has several.
    const { productionId } = await runCommand(
      pool,
      inOrg(),
      createProductionCommand,
      {
        ensembleId: ORG_A_ENSEMBLES.chorus,
        seasonId: ORG_A_SEASONS['2026-27'],
        name: 'Synthetic Matinee',
        state: 'confirmed',
      },
    );
    const ids = {
      eventId: E.winter.rehearsal1,
      productionId: productionId.replace(/[a-f]/, (letter) =>
        letter.toUpperCase(),
      ),
      eventTypeId: T.concert.toUpperCase(),
    };
    expect(ids.productionId).not.toBe(productionId);
    expect(ids.productionId).not.toBe(productionId.toUpperCase());
    expect(ids.eventTypeId).not.toBe(T.concert);
    expect(await run(pool, updateEventCommand, ids)).toEqual({
      changed: ['production_id', 'event_type_id'],
      scheduleChanged: false,
    });
    expect(await eventRow(migrator, ids.eventId)).toMatchObject({
      productionId,
      eventTypeId: T.concert,
    });
    return { migrator, pool, ids };
  }

  dbTest(
    'event.update writes and emits nothing for equivalent production and event type UUIDs',
    async ({ freshDb }) => {
      const { migrator, pool, ids } = await eventWithCasedIds(freshDb);
      const before = await snapshot(migrator);
      const row = await eventRow(migrator, ids.eventId);
      const events = await eventsOf(migrator);
      expect(await run(pool, updateEventCommand, ids)).toEqual({
        changed: [],
        scheduleChanged: false,
      });
      expect(await snapshot(migrator)).toEqual(before);
      expect(await eventRow(migrator, ids.eventId)).toEqual(row);
      expect(await eventsOf(migrator)).toEqual(events);
    },
  );

  dbTest(
    'event.update reports only the title when UUIDs differ only in case',
    async ({ freshDb }) => {
      const { migrator, pool, ids } = await eventWithCasedIds(freshDb);
      const row = await eventRow(migrator, ids.eventId);
      const seen = (await eventsOf(migrator)).length;
      const title = 'Synthetic Matinee Concert';
      expect(await run(pool, updateEventCommand, { ...ids, title })).toEqual({
        changed: ['title'],
        scheduleChanged: false,
      });
      expect(await eventRow(migrator, ids.eventId)).toEqual({ ...row, title });
      expect((await eventsOf(migrator)).slice(seen)).toMatchObject([
        {
          type: 'event.changed',
          payload: {
            eventId: ids.eventId,
            changedFields: ['title'],
            scheduleChanged: false,
          },
        },
      ]);
    },
  );

  dbTest(
    'event.update keeps an omitted production and clears it only on explicit null',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const eventId = E.winter.rehearsal1;
      const eventTypeId = T.concert.toUpperCase();
      expect(
        await run(pool, updateEventCommand, { eventId, eventTypeId }),
      ).toEqual({
        changed: ['event_type_id'],
        scheduleChanged: false,
      });
      expect((await eventRow(migrator, eventId))?.productionId).toBe(P.winter);
      const standalone = { eventId, productionId: null, eventTypeId };
      expect(await run(pool, updateEventCommand, standalone)).toEqual({
        changed: ['production_id'],
        scheduleChanged: false,
      });
      expect((await eventRow(migrator, eventId))?.productionId).toBeNull();
      const before = await snapshot(migrator);
      expect(await run(pool, updateEventCommand, standalone)).toEqual({
        changed: [],
        scheduleChanged: false,
      });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'event.update returns not_found for uppercase foreign production and event type UUIDs',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      for (const foreign of [
        { productionId: ORG_B_PRODUCTIONS.winter.toUpperCase() },
        { eventTypeId: ORG_B_EVENT_TYPES.rehearsal.toUpperCase() },
      ]) {
        const update = run(pool, updateEventCommand, {
          eventId: E.winter.rehearsal1,
          ...foreign,
        });
        await expect(update).rejects.toBeInstanceOf(CommandNotFound);
        await expect(update).rejects.toMatchObject({ code: 'not_found' });
      }
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'event.update: a new start, end, or call time sets schedule_changed_at; a title or location alone does not',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const concert = E.winter.concert;
      const base = await eventRow(migrator, concert);
      const timing = {
        allDay: false,
        startsAt: base?.startsAt.toString() ?? '',
        endsAt: base?.endsAt.toString() ?? '',
        callAt: base?.callAt?.toString() ?? null,
      };
      const cases: [string, Record<string, unknown>, string[], boolean][] = [
        [
          'title and location',
          { title: 'Synthetic gala', location: 'Synthetic Annex' },
          ['title', 'location'],
          false,
        ],
        [
          'the start',
          { timing: { ...timing, startsAt: '2026-12-05T00:30:00Z' } },
          ['starts_at'],
          true,
        ],
        [
          'the end',
          {
            timing: {
              ...timing,
              startsAt: '2026-12-05T00:30:00Z',
              endsAt: '2026-12-05T03:30:00Z',
            },
          },
          ['ends_at'],
          true,
        ],
        [
          'the call time',
          {
            timing: {
              ...timing,
              startsAt: '2026-12-05T00:30:00Z',
              endsAt: '2026-12-05T03:30:00Z',
              callAt: '2026-12-04T23:00:00Z',
            },
          },
          ['call_at'],
          true,
        ],
      ];
      for (const [label, patch, changed, scheduleChanged] of cases) {
        await asTenant(migrator, ORG_A, () =>
          migrator.query(
            'update event set schedule_changed_at = null where id = $1',
            [concert],
          ),
        );
        const seen = (await eventsOf(migrator)).length;
        const at = Temporal.Instant.from('2026-11-15T12:00:00.5Z');
        const result = await run(
          pool,
          updateEventCommand,
          { eventId: concert, ...patch },
          context({
            orgId: ORG_A,
            actor: OPERATOR,
            clock: { now: () => at },
          }),
        );
        expect(result, label).toEqual({ changed, scheduleChanged });
        expect(
          (await eventsOf(migrator)).slice(seen).map((e) => e.payload),
          label,
        ).toEqual([
          { eventId: concert, changedFields: changed, scheduleChanged },
        ]);
        expect(
          (await eventRow(migrator, concert))?.scheduleChangedAt?.toString() ??
            null,
          label,
        ).toBe(scheduleChanged ? at.toString() : null);
      }
      // The same timing again changes nothing, writes nothing, and emits nothing.
      const before = await snapshot(migrator);
      expect(
        await run(pool, updateEventCommand, {
          eventId: concert,
          timing: {
            ...timing,
            startsAt: '2026-12-05T00:30:00Z',
            endsAt: '2026-12-05T03:30:00Z',
            callAt: '2026-12-04T23:00:00Z',
          },
        }),
      ).toEqual({ changed: [], scheduleChanged: false });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'event.update: concurrent timing replacements commit a whole schedule and report each transition',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const timing = {
        allDay: false,
        timeZone: 'UTC',
        startsAt: '2026-11-10T18:00:00Z',
        endsAt: '2026-11-10T20:00:00Z',
      };
      const { eventId } = await create(pool, createEventCommand, {
        eventTypeId: T.rehearsal,
        title: 'Synthetic rehearsal',
        timing,
      });
      const laterStart = { ...timing, startsAt: '2026-11-10T19:00:00Z' };
      const laterEnd = { ...timing, endsAt: '2026-11-10T21:00:00Z' };

      const { holdFirst, written } = holdUntilBlocked(updateEventCommand);
      const results = await Promise.all([
        run(pool, holdFirst, { eventId, timing: laterStart }),
        written.then(() =>
          run(pool, updateEventCommand, {
            eventId: eventId.toUpperCase(), // The same UUID still targets the same event.
            timing: laterEnd,
          }),
        ),
      ]);

      const row = await eventRow(migrator, eventId);
      expect([row?.startsAt.toString(), row?.endsAt.toString()]).toEqual([
        laterEnd.startsAt,
        laterEnd.endsAt,
      ]);
      expect(results).toEqual([
        { changed: ['starts_at'], scheduleChanged: true },
        { changed: ['starts_at', 'ends_at'], scheduleChanged: true },
      ]);
      expect(
        (await eventsOf(migrator))
          .filter((e) => e.type === 'event.changed')
          .map((e) => e.payload),
      ).toEqual([
        { eventId, changedFields: ['starts_at'], scheduleChanged: true },
        {
          eventId,
          changedFields: ['starts_at', 'ends_at'],
          scheduleChanged: true,
        },
      ]);
    },
  );

  dbTest(
    'event.update: moving to a timed schedule clears the all-day dates; an omitted call time clears it',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await run(pool, updateEventCommand, {
          eventId: E.winter.allDay,
          timing: timed(1),
        }),
      ).toEqual({
        changed: ['starts_at', 'ends_at', 'all_day', 'start_date', 'end_date'],
        scheduleChanged: true,
      });
      const row = await eventRow(migrator, E.winter.allDay);
      expect([row?.allDay, row?.startDate, row?.endDate]).toEqual([
        false,
        null,
        null,
      ]);
      const concert = await eventRow(migrator, E.winter.concert);
      expect(
        await run(pool, updateEventCommand, {
          eventId: E.winter.concert,
          timing: {
            allDay: false,
            startsAt: concert?.startsAt.toString(),
            endsAt: concert?.endsAt.toString(),
          },
        }),
      ).toEqual({ changed: ['call_at'], scheduleChanged: true });
    },
  );

  dbTest(
    'event.set_status: cancelled emits event.cancelled; tentative and scheduled emit event.changed; repeating emits nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const eventId = E.winter.rehearsal2;
      const steps: [string, unknown[]][] = [
        [
          'cancelled',
          [
            [
              'event.cancelled',
              { eventId, productionId: P.winter, from: 'scheduled' },
            ],
          ],
        ],
        ['cancelled', []],
        [
          'tentative',
          [
            [
              'event.changed',
              { eventId, changedFields: ['status'], scheduleChanged: false },
            ],
          ],
        ],
        [
          'scheduled',
          [
            [
              'event.changed',
              { eventId, changedFields: ['status'], scheduleChanged: false },
            ],
          ],
        ],
        ['scheduled', []],
      ];
      for (const [status, expected] of steps) {
        const seen = (await eventsOf(migrator)).length;
        const before = await snapshot(migrator);
        const result = await run(pool, setEventStatusCommand, {
          eventId,
          status,
        });
        expect(result, status).toEqual({ changed: expected.length > 0 });
        expect(
          (await eventsOf(migrator))
            .slice(seen)
            .map((e) => [e.type, e.payload]),
          status,
        ).toEqual(expected);
        if (expected.length === 0) {
          expect(await snapshot(migrator)).toEqual(before);
        }
        expect((await eventRow(migrator, eventId))?.status).toBe(status);
      }
    },
  );

  const eventId = E.winter.rehearsal2;
  for (const { name, first, expected } of [
    {
      name: 'concurrent cancellations update the status and emit event.cancelled only once',
      first: 'cancelled',
      expected: [
        [
          'event.cancelled',
          { eventId, productionId: P.winter, from: 'scheduled' },
        ],
      ],
    },
    {
      name: 'a concurrent cancellation reports the tentative status committed first',
      first: 'tentative',
      expected: [
        [
          'event.changed',
          { eventId, changedFields: ['status'], scheduleChanged: false },
        ],
        [
          'event.cancelled',
          { eventId, productionId: P.winter, from: 'tentative' },
        ],
      ],
    },
  ] as const) {
    dbTest(`event.set_status: ${name}`, async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { holdFirst, written } = holdUntilBlocked(setEventStatusCommand);
      const results = await Promise.all([
        run(pool, holdFirst, { eventId, status: first }),
        written.then(() =>
          run(pool, setEventStatusCommand, {
            eventId: eventId.toUpperCase(),
            status: 'cancelled',
          }),
        ),
      ]);

      const events = await eventsOf(migrator);
      expect(events.map((e) => [e.type, e.payload])).toEqual(expected);
      expect(results).toEqual([
        { changed: true },
        { changed: first === 'tentative' },
      ]);
      expect((await eventRow(migrator, eventId))?.status).toBe('cancelled');
      expect(
        (await eventAuditOf(migrator)).filter((r) => r.op === 'update'),
      ).toEqual(
        events.map((e) => ({
          op: 'update',
          row_id: eventId,
          changed_columns: ['status'],
          xact_id: e.xact_id,
        })),
      );
    });
  }

  for (const [destination, productionId] of [
    ['another production', P.gig],
    ['standalone', null],
  ] as const) {
    dbTest(
      `event.set_status: cancellation reports the production after a concurrent move to ${destination}`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const { holdFirst, written } = holdUntilBlocked(updateEventCommand);
        const cancel = { eventId, status: 'cancelled' };
        const results = await Promise.all([
          run(pool, holdFirst, { eventId, productionId }),
          written.then(() => run(pool, setEventStatusCommand, cancel)),
        ]);

        expect(results).toEqual([
          { changed: ['production_id'], scheduleChanged: false },
          { changed: true },
        ]);
        expect(await eventRow(migrator, eventId)).toMatchObject({
          productionId,
          status: 'cancelled',
        });
        const events = await eventsOf(migrator);
        expect(events.map((e) => [e.type, e.payload])).toEqual([
          [
            'event.changed',
            {
              eventId,
              changedFields: ['production_id'],
              scheduleChanged: false,
            },
          ],
          ['event.cancelled', { eventId, productionId, from: 'scheduled' }],
        ]);
        expect(
          (await eventAuditOf(migrator)).filter((r) => r.op === 'update'),
        ).toEqual([
          {
            op: 'update',
            row_id: eventId,
            changed_columns: ['production_id'],
            xact_id: events[0]?.xact_id,
          },
          {
            op: 'update',
            row_id: eventId,
            changed_columns: ['status'],
            xact_id: events[1]?.xact_id,
          },
        ]);

        const beforeRepeat = await snapshot(migrator);
        expect(await run(pool, setEventStatusCommand, cancel)).toEqual({
          changed: false,
        });
        expect(await snapshot(migrator)).toEqual(beforeRepeat);
      },
    );
  }
});

describe('concurrent event moves and roster overrides', () => {
  const eventId = E.winter.rehearsal1;
  const key = { eventId, orgPersonId: ORG_A_PEOPLE[0]?.id };
  const override = {
    command: setRosterEventOverrideCommand,
    input: { ...key, category: 'off_roster' },
  };
  const overrides = (migrator: Client) =>
    rowsOf<{ id: string }>(
      migrator,
      `select id, org_person_id, production_id, category from roster_event_override
       where org_id = $1 and event_id = $2`,
      [ORG_A, eventId],
    );

  for (const [first, code] of [
    ['override', 'event_has_roster_overrides'],
    ['standalone move', 'event_not_in_production'],
  ] as const) {
    dbTest(
      `returns ${code} when the ${first} commits first and only records the winner`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const before = (await auditOf(migrator, 'event')).length;
        const move = {
          command: updateEventCommand,
          input: { eventId: eventId.toUpperCase(), productionId: null },
        };
        const [winner, loser] =
          first === 'override' ? [override, move] : [move, override];
        const { holdFirst, written } = holdUntilBlocked(winner.command);
        const [result, error] = await Promise.all([
          run(pool, holdFirst, winner.input),
          rejection(written.then(() => run(pool, loser.command, loser.input))),
        ]);
        expect(error).toMatchObject({ code, status: 409 });

        const productionId = (await eventRow(migrator, eventId))?.productionId;
        const rows = await overrides(migrator);
        const events = await eventsOf(migrator);
        const xact_id = events[0]?.xact_id;
        const updates = (await auditOf(migrator, 'event')).slice(before);
        const inserts = await auditOf(migrator, 'roster_event_override');
        if (first === 'override') {
          expect(result).toEqual({ changed: true });
          expect(productionId).toBe(P.winter);
          expect(rows).toMatchObject([
            {
              org_person_id: key.orgPersonId,
              production_id: P.winter,
              category: 'off_roster',
            },
          ]);
          expect(events).toMatchObject([
            {
              command: override.command.type,
              type: 'roster_event_override.changed',
              payload: {
                ...key,
                productionId: P.winter,
                from: null,
                to: 'off_roster',
              },
            },
          ]);
          expect(updates).toEqual([]);
          expect(inserts).toEqual([
            { op: 'insert', row_id: rows[0]?.id, xact_id },
          ]);
        } else {
          expect(result).toEqual({
            changed: ['production_id'],
            scheduleChanged: false,
          });
          expect(productionId).toBeNull();
          expect(rows).toEqual([]);
          expect(events).toMatchObject([
            {
              command: move.command.type,
              type: 'event.changed',
              payload: {
                eventId,
                changedFields: ['production_id'],
                scheduleChanged: false,
              },
            },
          ]);
          expect(updates).toEqual([{ op: 'update', row_id: eventId, xact_id }]);
          expect(inserts).toEqual([]);
        }
      },
    );
  }

  dbTest(
    'an override changed during a move between productions reports the new production after the cascade',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await run(pool, override.command, override.input);
      const { holdFirst, written } = holdUntilBlocked(updateEventCommand);
      await Promise.all([
        run(pool, holdFirst, { eventId, productionId: P.gig }),
        written.then(() =>
          run(pool, override.command, { ...key, category: 'on_roster' }),
        ),
      ]);

      expect(await overrides(migrator)).toMatchObject([
        {
          org_person_id: key.orgPersonId,
          production_id: P.gig,
          category: 'on_roster',
        },
      ]);
      expect(await eventsOf(migrator)).toMatchObject([
        {
          type: 'roster_event_override.changed',
          payload: { ...key, productionId: P.winter },
        },
        {
          type: 'event.changed',
          payload: { eventId, changedFields: ['production_id'] },
        },
        {
          type: 'roster_event_override.changed',
          payload: {
            ...key,
            productionId: P.gig,
            from: 'off_roster',
            to: 'on_roster',
          },
        },
      ]);
    },
  );
});

describe('event types and productions', () => {
  dbTest(
    'weights are exact decimal strings, and an equal weight in another form is a no-op',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { eventTypeId } = await create(pool, createEventTypeCommand, {
        name: 'Sectional',
        color: '#ABCDEF',
        tracksAttendance: true,
        defaultWeight: 1.5,
        defaultInvitationMode: 'rsvp',
      });
      expect(
        await rowsOf(
          migrator,
          'select color, default_weight::text as weight from event_type where id = $1',
          [eventTypeId],
        ),
      ).toEqual([{ color: '#abcdef', weight: '1.50' }]);
      expect(
        await run(pool, updateEventTypeCommand, {
          eventTypeId,
          defaultWeight: '1.5',
        }),
      ).toEqual({ changed: [] });
      expect(
        await run(pool, updateEventTypeCommand, {
          eventTypeId,
          defaultWeight: 0,
          tracksAttendance: false,
        }),
      ).toEqual({ changed: ['tracks_attendance', 'default_weight'] });
      const { eventId } = await create(pool, createEventCommand, {
        eventTypeId,
        title: 'Synthetic weighted',
        timing: timed(1),
        weightOverride: '2',
      });
      expect(
        await rowsOf(
          migrator,
          'select weight_override::text as weight from event where id = $1',
          [eventId],
        ),
      ).toEqual([{ weight: '2.00' }]);
    },
  );

  dbTest(
    'production.update changes only differing fields, and never the state',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await run(pool, updateProductionCommand, {
          productionId: P.gig,
          ensembleId: ORG_A_ENSEMBLES.chamber,
          seasonId: ORG_A_SEASONS['2026-27'],
          name: 'Synthetic Gig',
          invitationModeOverride: 'may_apply',
        }),
      ).toEqual({ changed: ['ensemble_id', 'invitation_mode_override'] });
      expect(
        await rowsOf(
          migrator,
          'select ensemble_id, state, invitation_mode_override as mode from production where id = $1',
          [P.gig],
        ),
      ).toEqual([
        {
          ensemble_id: ORG_A_ENSEMBLES.chamber,
          state: 'polling',
          mode: 'may_apply',
        },
      ]);
      expect(
        await run(pool, updateProductionCommand, {
          productionId: P.gig,
          invitationModeOverride: null,
        }),
      ).toEqual({ changed: ['invitation_mode_override'] });
      await expect(
        run(pool, updateProductionCommand, {
          productionId: P.gig,
          seasonId: ORG_B_SEASONS['2026-27'],
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
    },
  );

  // The seeded ensemble and season IDs are digits only. UUIDv7s at SYNTHETIC_NOW
  // have letters in the timestamp, regardless of the random suffix.
  async function productionWithCasedIds(freshDb: FreshDb) {
    const { migrator, pool } = await seeded(freshDb);
    const { ensembleId } = await runCommand(
      pool,
      inOrg(),
      createEnsembleCommand,
      {
        name: 'Synthetic Quartet',
      },
    );
    const { seasonId } = await runCommand(pool, inOrg(), createSeasonCommand, {
      name: '2027-28',
      startsOn: '2027-09-01',
      endsOn: '2028-08-31',
    });
    const ids = {
      productionId: P.gig,
      ensembleId: ensembleId.toUpperCase(),
      seasonId: seasonId.replace(/[a-f]/, (letter) => letter.toUpperCase()),
    };
    expect(ids.ensembleId).not.toBe(ensembleId);
    expect(ids.seasonId).not.toBe(seasonId);
    expect(await run(pool, updateProductionCommand, ids)).toEqual({
      changed: ['ensemble_id', 'season_id'],
    });
    return { migrator, pool, ids };
  }

  async function productionWithOverride(freshDb: FreshDb) {
    const { migrator, pool, ids } = await productionWithCasedIds(freshDb);
    const { sectionId } = await runCommand(
      pool,
      inOrg(),
      createSectionCommand,
      {
        ensembleId: ids.ensembleId,
        name: 'Upper',
        color: '#123456',
      },
    );
    await run(pool, setRosterSectionOverrideCommand, {
      productionId: ids.productionId,
      orgPersonId: ORG_A_PEOPLE[0]?.id,
      sectionId,
    });
    return { migrator, pool, ids };
  }

  for (const [label, setup] of [
    ['without', productionWithCasedIds],
    ['with', productionWithOverride],
  ] as const) {
    dbTest(
      `production.update writes and emits nothing for equivalent ensemble and season UUIDs ${label} section overrides`,
      async ({ freshDb }) => {
        const { migrator, pool, ids } = await setup(freshDb);
        const before = await snapshot(migrator);
        expect(await run(pool, updateProductionCommand, ids)).toEqual({
          changed: [],
        });
        expect(await snapshot(migrator)).toEqual(before);
      },
    );
  }

  dbTest(
    'production.update reports only the rename when UUIDs differ only in case',
    async ({ freshDb }) => {
      const { migrator, pool, ids } = await productionWithOverride(freshDb);
      const seen = (await eventsOf(migrator)).length;
      const name = 'Synthetic Quartet Gig';
      expect(
        await run(pool, updateProductionCommand, { ...ids, name }),
      ).toEqual({ changed: ['name'] });
      expect((await eventsOf(migrator)).slice(seen)).toMatchObject([
        {
          type: 'production.changed',
          payload: { productionId: ids.productionId, changedFields: ['name'] },
        },
      ]);
      expect(
        await rowsOf(
          migrator,
          'select name from production where org_id = $1 and id = $2',
          [ORG_A, ids.productionId],
        ),
      ).toEqual([{ name }]);
    },
  );

  dbTest(
    'production.update still rejects a different ensemble with section overrides',
    async ({ freshDb }) => {
      const { migrator, pool, ids } = await productionWithOverride(freshDb);
      const before = await snapshot(migrator);
      await expect(
        run(pool, updateProductionCommand, {
          ...ids,
          ensembleId: ORG_A_ENSEMBLES.chamber,
        }),
      ).rejects.toMatchObject({
        code: 'production_has_section_overrides',
        status: 409,
      });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  for (const [first, code] of [
    ['section override', 'production_has_section_overrides'],
    ['ensemble change', 'section_not_in_ensemble'],
  ] as const) {
    dbTest(
      `concurrent ensemble change and section override: ${code} when the ${first} commits first`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const before = (await auditOf(migrator, 'production')).length;
        const productionId = P.gig;
        const orgPersonId = ORG_A_PEOPLE[0]?.id;
        const sectionId = ORG_A_SECTIONS.s2;
        const override = {
          command: setRosterSectionOverrideCommand,
          input: { productionId, orgPersonId, sectionId },
        };
        const move = {
          command: updateProductionCommand,
          input: {
            productionId: productionId.toUpperCase(),
            ensembleId: ORG_A_ENSEMBLES.chamber,
          },
        };
        const overrideFirst = first === 'section override';
        const [winner, loser] = overrideFirst
          ? [override, move]
          : [move, override];
        const { holdFirst, written } = holdUntilBlocked(winner.command);
        const [result, error] = await Promise.all([
          run(pool, holdFirst, winner.input),
          rejection(written.then(() => run(pool, loser.command, loser.input))),
        ]);
        expect(error).toMatchObject({ code, status: 409 });

        const production = await rowsOf(
          migrator,
          'select ensemble_id from production where org_id = $1 and id = $2',
          [ORG_A, productionId],
        );
        const overrides = await rowsOf<{ id: string }>(
          migrator,
          `select id, org_person_id, section_id, ensemble_id from production_section_override
           where org_id = $1 and production_id = $2`,
          [ORG_A, productionId],
        );
        const events = await eventsOf(migrator);
        const xact_id = events[0]?.xact_id;
        const updates = (await auditOf(migrator, 'production')).slice(before);
        const inserts = await auditOf(migrator, 'production_section_override');
        if (overrideFirst) {
          expect(result).toEqual({ changed: true });
          expect(production).toEqual([{ ensemble_id: ORG_A_ENSEMBLES.chorus }]);
          expect(overrides).toMatchObject([
            {
              org_person_id: orgPersonId,
              section_id: sectionId,
              ensemble_id: ORG_A_ENSEMBLES.chorus,
            },
          ]);
          expect(events).toMatchObject([
            {
              command: override.command.type,
              type: 'production_section_override.changed',
              payload: {
                productionId,
                orgPersonId,
                fromSectionId: null,
                toSectionId: sectionId,
              },
            },
          ]);
          expect(updates).toEqual([]);
          expect(inserts).toEqual([
            { op: 'insert', row_id: overrides[0]?.id, xact_id },
          ]);
        } else {
          expect(result).toEqual({ changed: ['ensemble_id'] });
          expect(production).toEqual([
            { ensemble_id: ORG_A_ENSEMBLES.chamber },
          ]);
          expect(overrides).toEqual([]);
          expect(events).toMatchObject([
            {
              command: move.command.type,
              type: 'production.changed',
              payload: { productionId, changedFields: ['ensemble_id'] },
            },
          ]);
          expect(updates).toEqual([
            { op: 'update', row_id: productionId, xact_id },
          ]);
          expect(inserts).toEqual([]);
        }
      },
    );
  }

  dbTest(
    'production.update returns not_found for foreign ensembles and seasons even with section overrides',
    async ({ freshDb }) => {
      const { migrator, pool, ids } = await productionWithOverride(freshDb);
      const before = await snapshot(migrator);
      for (const foreign of [
        { ensembleId: ORG_B_ENSEMBLES.chorus },
        { seasonId: ORG_B_SEASONS['2026-27'] },
      ]) {
        const update = run(pool, updateProductionCommand, {
          ...ids,
          ...foreign,
        });
        await expect(update).rejects.toBeInstanceOf(CommandNotFound);
        await expect(update).rejects.toMatchObject({ code: 'not_found' });
      }
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'custom values on productions and events go through validateCustomValues(), and events name custom without keys or values',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const entity of ['production', 'event'] as const) {
        await run(pool, defineCustomFieldCommand, {
          entity,
          key: 'sponsor',
          label: 'Sponsor',
          type: 'text',
          dataClass: 'directory',
          visibility: 'members',
          memberEditable: false,
        });
      }
      const value = 'Synthetic Sponsor Foundation';
      const { productionId } = await create(pool, createProductionCommand, {
        ensembleId: ORG_A_ENSEMBLES.chorus,
        seasonId: ORG_A_SEASONS['2026-27'],
        name: 'Synthetic Backed',
        state: 'proposed',
        custom: { sponsor: value },
      });
      const { eventId } = await create(pool, createEventCommand, {
        productionId,
        eventTypeId: T.concert,
        title: 'Synthetic backed concert',
        timing: timed(1),
        custom: { sponsor: value },
      });
      expect(
        await rowsOf(
          migrator,
          `select (select custom from production where id = $1) as production,
                  (select custom from event where id = $2) as event`,
          [productionId, eventId],
        ),
      ).toEqual([
        { production: { sponsor: value }, event: { sponsor: value } },
      ]);
      expect(
        await run(pool, updateProductionCommand, {
          productionId,
          custom: { sponsor: null },
        }),
      ).toEqual({ changed: ['custom'] });
      expect(
        await run(pool, updateEventCommand, {
          eventId,
          custom: { sponsor: 'Synthetic Other Sponsor' },
        }),
      ).toEqual({ changed: ['custom'], scheduleChanged: false });
      for (const [command, input] of [
        [updateProductionCommand, { productionId, custom: { nope: 1 } }],
        [updateEventCommand, { eventId, custom: { nope: 1 } }],
      ] as const) {
        const error = await rejection(run(pool, command, input));
        expect([error.code, error.problemDetails]).toEqual([
          'invalid_custom_field',
          { key: 'nope', reason: 'unknown_key' },
        ]);
      }
      const events = await eventsOf(migrator);
      const text = JSON.stringify(events);
      expect(text).not.toContain('Synthetic Sponsor');
      expect(text).not.toContain('sponsor');
      expect(events.slice(-2).map((e) => [e.type, e.payload])).toEqual([
        ['production.changed', { productionId, changedFields: ['custom'] }],
        [
          'event.changed',
          { eventId, changedFields: ['custom'], scheduleChanged: false },
        ],
      ]);
    },
  );
});
