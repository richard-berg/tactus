// Roster commands (#33), run through runCommand() as tactus_app after seedRosters(), plus #33's
// amendments to production.update and event.update and the one-person lookups.
import { Temporal } from '@tactus/clock';
import type { Actor } from '@tactus/db';
import type { DomainEvent, SetRosterStateInput } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_ROSTER_STATES,
  ORG_A_SECTIONS,
  ORG_B_EVENTS,
  ORG_B_PRODUCTIONS,
  ORG_B_ROSTER_STATES,
  PERSON_LINKED,
  seedRosters,
  SPRING_ROSTER_CHANGE,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  WINTER_ROSTER_CHANGE,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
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
import { commands } from '../registry.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import {
  updateEventCommand,
  updateProductionCommand,
} from '../schedule/index.ts';
import { createSectionCommand } from '../structure/index.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  createRosterStateDefCommand,
  getEffectiveRosterStatus,
  getEffectiveSection,
  recordRosterHistory,
  rosterCommands,
  setRosterEventOverrideCommand,
  setRosterSectionOverrideCommand,
  setRosterStateCommand,
  updateRosterStateDefCommand,
} from './index.ts';
import { findRosterStateDef } from './states.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const A = ORG_A_ROSTER_STATES;
const P = ORG_A_PRODUCTIONS;
const E = ORG_A_EVENTS;
const S = ORG_A_SECTIONS;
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
  await seedRosters(migrator);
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
  'roster_state_def',
  'roster_entry',
  'roster_event_override',
  'production_section_override',
  'production',
  'event',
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

/** A person's entries in a production, oldest first, as `[state, from, to]`. */
const entriesOf = (migrator: Client, person: string, productionId: string) =>
  rowsOf<{ state: string; from: string; to: string | null }>(
    migrator,
    `select roster_state_def_id as state,
       to_char(lower(valid_during) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as from,
       to_char(upper(valid_during) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as to
     from roster_entry where org_person_id = $1 and production_id = $2
     order by lower(valid_during)`,
    [person, productionId],
  ).then((rows) => rows.map((r) => [r.state, r.from, r.to]));

const utc = (at: Temporal.Instant) => at.round('second').toString();

const RecordHistory = z.object({
  orgPersonId: z.uuid(),
  productionId: z.uuid(),
  rosterStateDefId: z.uuid(),
  from: z.string(),
  to: z.string().nullable(),
});
const recordHistoryCommand = defineCommand({
  type: 'synthetic.record_roster_history',
  scope: 'org',
  input: RecordHistory,
  authorize: () => Promise.resolve(),
  handler: (tx, ctx, input) =>
    recordRosterHistory(tx, ctx, {
      orgPersonId: input.orgPersonId,
      productionId: input.productionId,
      rosterStateDefId: input.rosterStateDefId,
      validDuring: {
        from: Temporal.Instant.from(input.from),
        to: input.to === null ? null : Temporal.Instant.from(input.to),
      },
    }),
});

interface Case {
  command: CommandDefinition;
  event: string;
  table: string;
  input: (n: number) => unknown;
  orgB: unknown;
  created?: string;
}

const CASES: Case[] = [
  {
    command: createRosterStateDefCommand,
    event: 'roster_state_def.defined',
    table: 'roster_state_def',
    input: (n) => ({
      name: `Synthetic state ${String(n)}`,
      color: '#123456',
      category: 'candidate',
    }),
    orgB: undefined,
    created: 'rosterStateDefId',
  },
  {
    command: updateRosterStateDefCommand,
    event: 'roster_state_def.changed',
    table: 'roster_state_def',
    input: (n) => ({ rosterStateDefId: A.maybe, name: `Maybe ${String(n)}` }),
    orgB: { rosterStateDefId: ORG_B_ROSTER_STATES.maybe, name: 'X' },
  },
  {
    command: setRosterStateCommand,
    event: 'roster_entry.state_changed',
    table: 'roster_entry',
    input: (n) => ({
      orgPersonId: A_BASS,
      productionId: P.gig,
      rosterStateDefId: n % 2 === 1 ? A.yes : A.no,
    }),
    orgB: {
      orgPersonId: A_BASS,
      productionId: ORG_B_PRODUCTIONS.winter,
      rosterStateDefId: A.yes,
    },
    created: 'rosterEntryId',
  },
  {
    command: setRosterEventOverrideCommand,
    event: 'roster_event_override.changed',
    table: 'roster_event_override',
    input: (n) => ({
      orgPersonId: A_BASS,
      eventId: E.gig.second,
      category: n % 2 === 1 ? 'on_roster' : 'off_roster',
    }),
    orgB: {
      orgPersonId: A_BASS,
      eventId: ORG_B_EVENTS.winter.rehearsal1,
      category: 'on_roster',
    },
  },
  {
    command: setRosterSectionOverrideCommand,
    event: 'production_section_override.changed',
    table: 'production_section_override',
    input: (n) => ({
      orgPersonId: A_BASS,
      productionId: P.gig,
      sectionId: n % 2 === 1 ? S.b1 : S.b2,
    }),
    orgB: {
      orgPersonId: A_BASS,
      productionId: ORG_B_PRODUCTIONS.winter,
      sectionId: S.b1,
    },
  },
];

const SEEDED = [
  'roster_state_def.create',
  'roster.set_state',
  'roster.set_event_override',
  'roster.set_section_override',
];

describe('the registry', () => {
  test('lists every roster command; the seeded ones list only seed.synthetic', () => {
    expect(commands).toEqual(expect.arrayContaining([...rosterCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...rosterCommands]);
    expect(
      rosterCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual(SEEDED);
    for (const command of rosterCommands) {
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
      const seeds = SEEDED.includes(c.command.type);
      const refused = [
        inOrg(NON_OPERATOR),
        inOrg(ANONYMOUS),
        asSystem('import.commit'),
        ...(seeds ? [] : [asSystem('seed.synthetic')]),
      ];
      for (const ctx of refused) {
        await expect(
          run(pool, c.command, c.input(2), ctx),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      if (seeds) {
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
        expect(typeof output[c.created]).toBe('string');
        expect(written).toContainEqual(
          expect.objectContaining({ op: 'insert', row_id: output[c.created] }),
        );
      }
    },
  );

  dbTest(
    'the same value again changes nothing and emits nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // A create always creates, so give it a fresh name each time.
      if (c.command === createRosterStateDefCommand) return;
      await run(pool, c.command, c.input(1));
      const before = await snapshot(migrator);
      await run(pool, c.command, c.input(1));
      expect(await snapshot(migrator)).toEqual(before);
    },
  );
});

describe('rejections', () => {
  const cases: [string, CommandDefinition, Record<string, unknown>, string][] =
    [
      [
        'roster_state_def.create: a taken name',
        createRosterStateDefCommand,
        { name: 'Yes', color: '#123456', category: 'on_roster' },
        'name_taken',
      ],
      [
        'roster_state_def.update: a taken name',
        updateRosterStateDefCommand,
        { rosterStateDefId: A.maybe, name: 'Yes' },
        'name_taken',
      ],
      [
        'roster_state_def.update: the category of a used state',
        updateRosterStateDefCommand,
        { rosterStateDefId: A.maybe, category: 'off_roster' },
        'roster_state_in_use',
      ],
      [
        'roster.set_state: an instant inside a closed past entry',
        setRosterStateCommand,
        {
          orgPersonId: A_BASS,
          productionId: P.spring,
          rosterStateDefId: A.no,
          at: '2026-03-01T00:00:00Z',
        },
        'fact_overlap',
      ],
      [
        'roster.set_event_override: a standalone event',
        setRosterEventOverrideCommand,
        { orgPersonId: A_LIN, eventId: E.social, category: 'off_roster' },
        'event_not_in_production',
      ],
      [
        'roster.set_section_override: a section in another ensemble',
        setRosterSectionOverrideCommand,
        { orgPersonId: A_ALTO, productionId: P.winter, sectionId: S.upper },
        'section_not_in_ensemble',
      ],
      [
        'production.update: a new ensemble with section overrides',
        updateProductionCommand,
        { productionId: P.winter, ensembleId: ORG_A_ENSEMBLES.chamber },
        'production_has_section_overrides',
      ],
      [
        'event.update: standalone with roster overrides',
        updateEventCommand,
        { eventId: E.winter.rehearsal2, productionId: null },
        'event_has_roster_overrides',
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

  dbTest(
    'without overrides, the ensemble change and the move to standalone succeed',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await expect(
        run(pool, updateProductionCommand, {
          productionId: P.gig,
          ensembleId: ORG_A_ENSEMBLES.chamber,
        }),
      ).resolves.toEqual({ changed: ['ensemble_id'] });
      await expect(
        run(pool, updateEventCommand, {
          eventId: E.winter.rehearsal1,
          productionId: null,
        }),
      ).resolves.toEqual({
        changed: ['production_id'],
        scheduleChanged: false,
      });
    },
  );

  dbTest(
    'moving an event with overrides to another production succeeds and carries them along',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await run(pool, updateEventCommand, {
        eventId: E.winter.rehearsal2,
        productionId: P.gig,
      });
      expect(
        await rowsOf(
          migrator,
          'select production_id from roster_event_override where event_id = $1',
          [E.winter.rehearsal2],
        ),
      ).toEqual([{ production_id: P.gig }]);
    },
  );
});

describe('roster.set_state', () => {
  dbTest(
    'closes and opens entries in one transaction with one event; the same state again is a no-op; null closes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const set = (rosterStateDefId: string | null) =>
        run(pool, setRosterStateCommand, {
          orgPersonId: A_LIN,
          productionId: P.winter,
          rosterStateDefId,
        });
      const output = (await set(A.partial)) as { rosterEntryId: string };
      const events = await eventsOf(migrator);
      expect(events.map((e) => e.payload)).toEqual([
        {
          orgPersonId: A_LIN,
          productionId: P.winter,
          from: { rosterStateDefId: A.yes, category: 'on_roster' },
          to: { rosterStateDefId: A.partial, category: 'on_roster' },
          at: SYNTHETIC_NOW.toString(),
        },
      ]);
      const xact = events[0]?.xact_id;
      expect(
        (await auditOf(migrator, 'roster_entry'))
          .filter((r) => r.xact_id === xact)
          .map((r) => r.op),
      ).toEqual(['update', 'insert']);
      expect(await entriesOf(migrator, A_LIN, P.winter)).toEqual([
        [A.yes, '2026-09-01T04:00:00Z', utc(SYNTHETIC_NOW)],
        [A.partial, utc(SYNTHETIC_NOW), null],
      ]);
      expect(output.rosterEntryId).toEqual(expect.any(String));

      await expect(set(A.partial)).resolves.toEqual({
        changed: false,
        rosterEntryId: null,
      });
      expect(await eventsOf(migrator)).toHaveLength(1);

      await expect(set(null)).resolves.toEqual({
        changed: true,
        rosterEntryId: null,
      });
      expect((await eventsOf(migrator))[1]?.payload).toEqual({
        orgPersonId: A_LIN,
        productionId: P.winter,
        from: { rosterStateDefId: A.partial, category: 'on_roster' },
        to: null,
        at: SYNTHETIC_NOW.toString(),
      });
      // Closing a closed key again is a no-op.
      await expect(set(null)).resolves.toEqual({
        changed: false,
        rosterEntryId: null,
      });
      expect(await eventsOf(migrator)).toHaveLength(2);
    },
  );

  dbTest(
    'a mixed-case state UUID preserves roster history at the entry start and later',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // Unlike the seeded state IDs, UUIDv7s at SYNTHETIC_NOW have letters in the timestamp.
      const { rosterStateDefId } = await runCommand(
        pool,
        inOrg(),
        createRosterStateDefCommand,
        { name: 'Reserve', color: '#123456', category: 'on_roster' },
      );
      const mixed = rosterStateDefId.replace(/[a-f]/, (letter) =>
        letter.toUpperCase(),
      );
      expect(mixed).not.toBe(rosterStateDefId);
      const key = { orgPersonId: A_BASS, productionId: P.gig };
      const set = (id: string, at: Temporal.Instant) =>
        runCommand(pool, inOrg(), setRosterStateCommand, {
          ...key,
          rosterStateDefId: id,
          at: at.toString(),
        });
      const history = async () => ({
        entries: await rowsOf(
          migrator,
          `select id, roster_state_def_id, valid_during::text from roster_entry
           where org_id = $1 and org_person_id = $2 and production_id = $3
           order by lower(valid_during)`,
          [ORG_A, key.orgPersonId, key.productionId],
        ),
        audit: await auditOf(migrator, 'roster_entry'),
        events: await eventsOf(migrator),
      });

      const first = await set(rosterStateDefId.toUpperCase(), SYNTHETIC_NOW);
      const before = await history();
      expect(before.entries).toMatchObject([
        { id: first.rosterEntryId, roster_state_def_id: rosterStateDefId },
      ]);
      const later = SYNTHETIC_NOW.add({ hours: 1 });
      for (const at of [SYNTHETIC_NOW, later]) {
        await expect(set(mixed, at)).resolves.toEqual({
          changed: false,
          rosterEntryId: null,
        });
        expect(await history()).toEqual(before);
      }
      expect(before.events.at(-1)?.payload.to).toEqual({
        rosterStateDefId,
        category: 'on_roster',
      });

      // A different state in the same category still replaces the open entry.
      const next = await set(A.partial, later);
      expect(next.changed).toBe(true);
      expect(next.rosterEntryId).toEqual(expect.any(String));
      expect(next.rosterEntryId).not.toBe(first.rosterEntryId);
      expect(await entriesOf(migrator, A_BASS, P.gig)).toEqual([
        [rosterStateDefId, utc(SYNTHETIC_NOW), utc(later)],
        [A.partial, utc(later), null],
      ]);
      expect(
        (await eventsOf(migrator)).slice(before.events.length),
      ).toMatchObject([
        {
          type: 'roster_entry.state_changed',
          payload: {
            from: { rosterStateDefId, category: 'on_roster' },
            to: { rosterStateDefId: A.partial, category: 'on_roster' },
          },
        },
      ]);
    },
  );

  dbTest(
    'at an instant before a future-dated entry deletes it (C6); inside a closed past entry it is fact_overlap and writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // The bass is scheduled to join the gig as a Yes on 2026-12-01.
      await run(pool, setRosterStateCommand, {
        orgPersonId: A_BASS,
        productionId: P.gig,
        rosterStateDefId: A.yes,
        at: '2026-12-01T00:00:00Z',
      });
      expect(await entriesOf(migrator, A_BASS, P.gig)).toEqual([
        [A.yes, '2026-12-01T00:00:00Z', null],
      ]);
      // "From now on, Maybe" overrides the later move.
      await run(pool, setRosterStateCommand, {
        orgPersonId: A_BASS,
        productionId: P.gig,
        rosterStateDefId: A.maybe,
      });
      expect(await entriesOf(migrator, A_BASS, P.gig)).toEqual([
        [A.maybe, utc(SYNTHETIC_NOW), null],
      ]);

      const before = await snapshot(migrator);
      const error = await rejection(
        run(pool, setRosterStateCommand, {
          orgPersonId: A_BASS,
          productionId: P.spring,
          rosterStateDefId: A.no,
          at: '2026-03-01T00:00:00Z',
        }),
      );
      expect(error.code).toBe('fact_overlap');
      expect(await snapshot(migrator)).toEqual(before);
      expect(await entriesOf(migrator, A_BASS, P.spring)).toEqual([
        [A.maybe, '2025-09-01T04:00:00Z', utc(SPRING_ROSTER_CHANGE)],
        [A.yes, utc(SPRING_ROSTER_CHANGE), null],
      ]);
    },
  );

  dbTest(
    "the tenor's future change from Maybe to Yes is visible before it happens",
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      expect(await entriesOf(migrator, A_TENOR, P.winter)).toEqual([
        [A.maybe, '2026-09-01T04:00:00Z', utc(WINTER_ROSTER_CHANGE)],
        [A.yes, utc(WINTER_ROSTER_CHANGE), null],
      ]);
    },
  );
});

describe('competing roster changes', () => {
  const key = { orgPersonId: A_LIN, productionId: P.winter };
  const first = utc(SYNTHETIC_NOW);
  const later = utc(SYNTHETIC_NOW.add({ seconds: 1 }));
  const maybe = { rosterStateDefId: A.maybe, category: 'candidate' };

  const pending = { ...key, rosterStateDefId: A.maybe, at: first };

  async function changeWhilePending<I, O>(
    pool: Pool,
    command: CommandDefinition<string, I, O, DomainEvent>,
    input: I,
    next: SetRosterStateInput,
  ) {
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...command,
      async handler(tx, ctx, patch) {
        const result = await command.handler(tx, ctx, patch);
        // Without serialization the second writer reads the old state, then waits
        // here for the destination lock. Its fact replacement sees the new state.
        if (next.rosterStateDefId !== null) {
          await findRosterStateDef(
            tx,
            ORG_A,
            next.rosterStateDefId,
            'no key update',
          );
        }
        written.resolve(undefined);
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
      runCommand(pool, inOrg(), holdFirst, input),
      written.promise.then(() =>
        runCommand(pool, inOrg(), setRosterStateCommand, next),
      ),
    ]);
  }

  dbTest(
    'the two events follow the committed ranges at successive instants',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await changeWhilePending(pool, setRosterStateCommand, pending, {
        ...key,
        rosterStateDefId: A.no,
        at: later,
      });

      expect(await entriesOf(migrator, A_LIN, P.winter)).toEqual([
        [A.yes, '2026-09-01T04:00:00Z', first],
        [A.maybe, first, later],
        [A.no, later, null],
      ]);
      const events = await eventsOf(migrator);
      expect(events.map((e) => e.type)).toEqual([
        'roster_entry.state_changed',
        'roster_entry.state_changed',
      ]);
      expect(events.map((e) => e.payload)).toEqual([
        {
          ...key,
          from: { rosterStateDefId: A.yes, category: 'on_roster' },
          to: maybe,
          at: first,
        },
        {
          ...key,
          from: maybe,
          to: { rosterStateDefId: A.no, category: 'off_roster' },
          at: later,
        },
      ]);
    },
  );

  dbTest(
    'a waiting change to the same state is a no-op',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const [, repeat] = await changeWhilePending(
        pool,
        setRosterStateCommand,
        pending,
        {
          orgPersonId: key.orgPersonId.toUpperCase(),
          productionId: key.productionId.toUpperCase(),
          rosterStateDefId: A.maybe,
          at: later,
        },
      );
      expect(repeat).toEqual({ changed: false, rosterEntryId: null });
      expect(await entriesOf(migrator, A_LIN, P.winter)).toEqual([
        [A.yes, '2026-09-01T04:00:00Z', first],
        [A.maybe, first, null],
      ]);
      expect(await eventsOf(migrator)).toHaveLength(1);
    },
  );

  dbTest(
    'closing a previously empty key waits for its first history entry',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const empty = { orgPersonId: A_BASS, productionId: P.gig };
      const [, closed] = await changeWhilePending(
        pool,
        recordHistoryCommand,
        { ...empty, rosterStateDefId: A.maybe, from: first, to: null },
        { ...empty, rosterStateDefId: null, at: later },
      );
      expect(closed).toEqual({ changed: true, rosterEntryId: null });
      expect(await entriesOf(migrator, A_BASS, P.gig)).toEqual([
        [A.maybe, first, later],
      ]);
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        { ...empty, from: null, to: maybe, at: first },
        { ...empty, from: maybe, to: null, at: later },
      ]);
    },
  );
});

describe('recordRosterHistory()', () => {
  dbTest(
    'inserts a closed range for a past production and returns its ID; an overlapping one is fact_overlap',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const range = {
        from: '2025-09-01T04:00:00Z',
        to: '2026-09-01T04:00:00Z',
      };
      // The bass's spring entries go first, so the key is free.
      await asTenant(migrator, ORG_A, () =>
        migrator.query(
          'delete from roster_entry where org_person_id = $1 and production_id = $2',
          [A_BASS, P.spring],
        ),
      );
      const output = (await run(pool, recordHistoryCommand, {
        orgPersonId: A_BASS,
        productionId: P.spring,
        rosterStateDefId: A.yes,
        ...range,
      })) as { rosterEntryId: string };
      expect(output.rosterEntryId).toEqual(expect.any(String));
      expect(await entriesOf(migrator, A_BASS, P.spring)).toEqual([
        [A.yes, range.from, range.to],
      ]);
      const [event] = (await eventsOf(migrator)).slice(-1);
      expect(event?.payload).toEqual({
        orgPersonId: A_BASS,
        productionId: P.spring,
        from: null,
        to: { rosterStateDefId: A.yes, category: 'on_roster' },
        at: Temporal.Instant.from(range.from).toString(),
      });
      const error = await rejection(
        run(pool, recordHistoryCommand, {
          orgPersonId: A_BASS,
          productionId: P.spring,
          rosterStateDefId: A.no,
          from: '2026-03-01T00:00:00Z',
          to: null,
        }),
      );
      expect(error.code).toBe('fact_overlap');
    },
  );
});

describe.each([
  { command: setRosterStateCommand, category: 'on_roster' },
  { command: recordHistoryCommand, category: 'off_roster' },
])('$command.type', ({ command, category }) => {
  dbTest(
    'first use emits the category committed while waiting for the state lock',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { rosterStateDefId } = await runCommand(
        pool,
        inOrg(),
        createRosterStateDefCommand,
        { name: 'Waitlist', color: '#123456', category: 'candidate' },
      );
      const key = { orgPersonId: A_BASS, productionId: P.gig };
      const entry = { ...key, rosterStateDefId };
      const at = SYNTHETIC_NOW.toString();
      const input =
        command === recordHistoryCommand
          ? { ...entry, from: at, to: null }
          : entry;

      const updated = Promise.withResolvers<undefined>();
      const holdUpdate = defineCommand({
        ...updateRosterStateDefCommand,
        async handler(tx, ctx, patch) {
          const result = await updateRosterStateDefCommand.handler(
            tx,
            ctx,
            patch,
          );
          updated.resolve(undefined);
          // Keep the update uncommitted until Postgres sees the entry writer blocked on it.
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
      await Promise.all([
        run(pool, holdUpdate, { rosterStateDefId, category }),
        updated.promise.then(() => run(pool, command, input)),
      ]);

      expect(await entriesOf(migrator, A_BASS, P.gig)).toEqual([
        [rosterStateDefId, utc(SYNTHETIC_NOW), null],
      ]);
      expect(
        await rowsOf(
          migrator,
          'select category from roster_state_def where org_id = $1 and id = $2',
          [ORG_A, rosterStateDefId],
        ),
      ).toEqual([{ category }]);
      const events = await eventsOf(migrator);
      expect(
        events
          .filter((e) => e.type === 'roster_entry.state_changed')
          .map((e) => e.payload),
      ).toEqual([
        { ...key, from: null, to: { rosterStateDefId, category }, at },
      ]);

      await expect(
        run(pool, updateRosterStateDefCommand, {
          rosterStateDefId,
          category: 'candidate',
        }),
      ).rejects.toMatchObject({ code: 'roster_state_in_use', status: 409 });
      await expect(run(pool, setRosterStateCommand, entry)).resolves.toEqual({
        changed: false,
        rosterEntryId: null,
      });
      expect(await eventsOf(migrator)).toEqual(events);
    },
  );
});

describe('roster_state_def.update', () => {
  dbTest(
    'renaming and recoloring a used state succeed; an unused one may change category',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await expect(
        run(pool, updateRosterStateDefCommand, {
          rosterStateDefId: A.maybe,
          name: 'Considering',
          color: '#ABCDEF',
        }),
      ).resolves.toEqual({ changed: ['name', 'color'] });
      const { rosterStateDefId } = (await run(
        pool,
        createRosterStateDefCommand,
        { name: 'Waitlist', color: '#123456', category: 'candidate' },
      )) as { rosterStateDefId: string };
      await expect(
        run(pool, updateRosterStateDefCommand, {
          rosterStateDefId,
          category: 'off_roster',
        }),
      ).resolves.toEqual({ changed: ['category'] });
    },
  );
});

describe('the overrides', () => {
  dbTest(
    'set, change, and remove each emit their from and to; removing a missing one is a no-op',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const event = (category: string | null) =>
        run(pool, setRosterEventOverrideCommand, {
          orgPersonId: A_ALTO,
          eventId: E.winter.rehearsal2,
          category,
        });
      const section = (sectionId: string | null) =>
        run(pool, setRosterSectionOverrideCommand, {
          orgPersonId: A_TENOR,
          productionId: P.winter,
          sectionId,
        });
      await event('on_roster');
      await event(null);
      await expect(event(null)).resolves.toEqual({ changed: false });
      await section(S.t2);
      await section(null);
      await expect(section(null)).resolves.toEqual({ changed: false });
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        {
          orgPersonId: A_ALTO,
          eventId: E.winter.rehearsal2,
          productionId: P.winter,
          from: 'off_roster',
          to: 'on_roster',
        },
        {
          orgPersonId: A_ALTO,
          eventId: E.winter.rehearsal2,
          productionId: P.winter,
          from: 'on_roster',
          to: null,
        },
        {
          orgPersonId: A_TENOR,
          productionId: P.winter,
          fromSectionId: S.t1,
          toSectionId: S.t2,
        },
        {
          orgPersonId: A_TENOR,
          productionId: P.winter,
          fromSectionId: S.t2,
          toSectionId: null,
        },
      ]);
    },
  );

  // Hold the first write open until Postgres sees the second command waiting on it.
  async function competingOverrides<I>(
    pool: Pool,
    command: CommandDefinition<string, I, { changed: boolean }, DomainEvent>,
    first: I,
    second: I,
  ) {
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...command,
      async handler(tx, ctx, input) {
        const result = await command.handler(tx, ctx, input);
        written.resolve(undefined);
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
      runCommand(pool, inOrg(), holdFirst, first),
      written.promise.then(() => runCommand(pool, inOrg(), command, second)),
    ]);
  }

  dbTest(
    'an event override persists after a concurrent removal and reports the committed predecessor',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const command = setRosterEventOverrideCommand;
      const key = { orgPersonId: A_ALTO, eventId: E.winter.rehearsal2 };
      const replacement = { ...key, category: 'on_roster' } as const;
      const results = await competingOverrides(
        pool,
        command,
        { ...key, category: null },
        replacement,
      );
      expect(results).toEqual([{ changed: true }, { changed: true }]);
      // The underlying entry is also on the roster, so check the source.
      const status = await withReadTransaction(pool, inOrg(), (tx) =>
        getEffectiveRosterStatus(tx, key),
      );
      expect
        .soft(status)
        .toMatchObject({ category: 'on_roster', source: 'override' });
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        { ...key, productionId: P.winter, from: 'off_roster', to: null },
        { ...key, productionId: P.winter, from: null, to: 'on_roster' },
      ]);

      const before = await snapshot(migrator);
      await expect(
        runCommand(pool, inOrg(), command, replacement),
      ).resolves.toEqual({ changed: false });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'a section override persists after a concurrent removal and reports the committed predecessor',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const command = setRosterSectionOverrideCommand;
      const key = { orgPersonId: A_TENOR, productionId: P.winter };
      const replacement = { ...key, sectionId: S.t2 };
      const results = await competingOverrides(
        pool,
        command,
        { ...key, sectionId: null },
        replacement,
      );
      expect(results).toEqual([{ changed: true }, { changed: true }]);
      // The assignment already gives the tenor T2 without an override.
      const section = await withReadTransaction(pool, inOrg(), (tx) =>
        getEffectiveSection(tx, key),
      );
      expect.soft(section).toEqual({ sectionId: S.t2, source: 'override' });
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        { ...key, fromSectionId: S.t1, toSectionId: null },
        { ...key, fromSectionId: null, toSectionId: S.t2 },
      ]);

      const before = await snapshot(migrator);
      await expect(
        runCommand(pool, inOrg(), command, replacement),
      ).resolves.toEqual({ changed: false });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'concurrent identical first event overrides write and emit only once',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const table = 'roster_event_override';
      const before = await auditOf(migrator, table);
      const input = {
        orgPersonId: A_BASS,
        eventId: E.gig.second,
        category: 'on_roster',
      } as const;
      const results = await competingOverrides(
        pool,
        setRosterEventOverrideCommand,
        input,
        {
          ...input,
          orgPersonId: A_BASS.toUpperCase(),
          eventId: E.gig.second.toUpperCase(),
        },
      );
      expect(results).toEqual([{ changed: true }, { changed: false }]);
      expect(await auditOf(migrator, table)).toHaveLength(before.length + 1);
      expect(await eventsOf(migrator)).toHaveLength(1);
    },
  );

  dbTest(
    'concurrent identical first section overrides write and emit only once',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // The seeded section IDs contain only digits. Exercise UUID case on the value too.
      const { sectionId } = await runCommand(
        pool,
        inOrg(),
        createSectionCommand,
        {
          ensembleId: ORG_A_ENSEMBLES.chorus,
          name: 'Synthetic section',
          color: '#123456',
        },
      );
      const table = 'production_section_override';
      const before = await auditOf(migrator, table);
      const input = {
        orgPersonId: A_BASS,
        productionId: P.gig,
        sectionId: sectionId.toUpperCase(),
      };
      const results = await competingOverrides(
        pool,
        setRosterSectionOverrideCommand,
        input,
        {
          ...input,
          orgPersonId: A_BASS.toUpperCase(),
          productionId: P.gig.toUpperCase(),
        },
      );
      expect(results).toEqual([{ changed: true }, { changed: false }]);
      expect(await auditOf(migrator, table)).toHaveLength(before.length + 1);
      expect((await eventsOf(migrator)).map((e) => e.type)).toEqual([
        'section.defined',
        'production_section_override.changed',
      ]);
    },
  );
});

describe('the lookups', () => {
  dbTest(
    'getEffectiveRosterStatus() and getEffectiveSection() run the builders for one person',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const read = <T>(fn: Parameters<typeof withReadTransaction<T>>[2]) =>
        withReadTransaction(pool, inOrg(), fn);
      await expect(
        read((tx) =>
          getEffectiveRosterStatus(tx, {
            orgPersonId: A_ALTO,
            eventId: E.winter.rehearsal2,
          }),
        ),
      ).resolves.toEqual({
        category: 'off_roster',
        rosterStateDefId: A.partial,
        source: 'override',
      });
      await expect(
        read((tx) =>
          getEffectiveRosterStatus(tx, {
            orgPersonId: A_TENOR,
            eventId: E.winter.concert,
            at: Temporal.Instant.from('2026-11-01T00:00:00Z'),
          }),
        ),
      ).resolves.toEqual({
        category: 'candidate',
        rosterStateDefId: A.maybe,
        source: 'entry',
      });
      await expect(
        read((tx) =>
          getEffectiveRosterStatus(tx, {
            orgPersonId: A_LIN,
            eventId: E.social,
          }),
        ),
      ).resolves.toBeNull();
      await expect(
        read((tx) =>
          getEffectiveSection(tx, {
            orgPersonId: A_TENOR,
            productionId: P.winter,
          }),
        ),
      ).resolves.toEqual({ sectionId: S.t1, source: 'override' });
      await expect(
        read((tx) =>
          getEffectiveSection(tx, {
            orgPersonId: A_LIN,
            productionId: P.spring,
          }),
        ),
      ).resolves.toEqual({ sectionId: S.s1, source: 'anchor' });
    },
  );
});
