// Audition commands (#36), run through runCommand() as tactus_app after seedAuditions(), including
// the sensitive notes' paths (invariant 10).
import { FixedClock } from '@tactus/clock';
import {
  auditionStages,
  schema,
  sensitiveColumns,
  type Actor,
} from '@tactus/db';
import type { AuditionCategory, DomainEvent } from '@tactus/domain';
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
  ORG_A_APPLICANT,
  ORG_A_AUDITION_STAGES,
  ORG_A_AUDITIONS,
  ORG_A_ENSEMBLES,
  ORG_A_PEOPLE,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B_AUDITION_STAGES,
  ORG_B_SEASONS,
  ORG_B_SECTIONS,
  PERSON_LINKED,
  seedAuditions,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import type { CommandContext } from '../context.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import {
  createEnsembleCommand,
  createSectionCommand,
} from '../structure/index.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  auditionCommands,
  createAuditionCommand,
  createAuditionStageDefCommand,
  setAuditionStageCommand,
  updateAuditionCommand,
  updateAuditionStageDefCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const S = ORG_A_AUDITION_STAGES;
const AU = ORG_A_AUDITIONS;
const SEASON = ORG_A_SEASONS['2026-27'];
const [A_LIN, A_ALTO] = ORG_A_PEOPLE.map((p) => p.id) as [string, string];

const inOrg = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: ORG_A, actor });
const asSystem = (purpose: string) =>
  context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedAuditions(migrator);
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
  rowsOf<Record<string, unknown> & { op: string; xact_id: string }>(
    migrator,
    `select *, xact_id::text from audit_log
     where table_name = $1 order by audit_log.xact_id, audit_log.xact_seq`,
    [table],
  );

const STATE_TABLES = [
  'domain_event',
  'audit_log',
  'audition_stage_def',
  'audition',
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

/** Lin in the chamber ensemble for 2026-27. */
const newAudition = (n: number) => ({
  orgPersonId: A_LIN,
  ensembleId: ORG_A_ENSEMBLES.chamber,
  seasonId: n === 1 ? SEASON : ORG_A_SEASONS['2025-26'],
  auditionStageDefId: S.inquiry,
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
    command: createAuditionStageDefCommand,
    event: 'audition_stage_def.defined',
    table: 'audition_stage_def',
    input: (n) => ({ name: `Callback ${String(n)}`, category: 'scheduled' }),
    orgB: undefined,
    created: 'auditionStageDefId',
  },
  {
    command: updateAuditionStageDefCommand,
    event: 'audition_stage_def.changed',
    table: 'audition_stage_def',
    input: (n) => ({ auditionStageDefId: S.declined, name: `No ${String(n)}` }),
    orgB: { auditionStageDefId: ORG_B_AUDITION_STAGES.declined, name: 'X' },
  },
  {
    command: createAuditionCommand,
    event: 'audition.created',
    table: 'audition',
    input: newAudition,
    orgB: { ...newAudition(1), seasonId: ORG_B_SEASONS['2026-27'] },
    created: 'auditionId',
  },
  {
    command: updateAuditionCommand,
    event: 'audition.changed',
    table: 'audition',
    input: (n) => ({
      auditionId: AU.tenorChorus,
      scheduledAt: `2026-09-2${String(n)}T23:00:00Z`,
    }),
    orgB: { auditionId: ORG_B_AUDITION_STAGES.inquiry, scheduledAt: null },
  },
  {
    command: setAuditionStageCommand,
    event: 'audition.stage_changed',
    table: 'audition',
    input: (n) => ({
      auditionId: AU.bassChorus,
      auditionStageDefId: n % 2 === 1 ? S.auditioned : S.accepted,
    }),
    orgB: {
      auditionId: AU.bassChorus,
      auditionStageDefId: ORG_B_AUDITION_STAGES.accepted,
    },
  },
];

const SEEDED = [
  'audition_stage_def.create',
  'audition.create',
  'audition.set_stage',
];

describe('the registry', () => {
  test('lists every audition command; the seeded ones list only seed.synthetic', () => {
    expect(commands).toEqual(expect.arrayContaining([...auditionCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...auditionCommands]);
    expect(
      auditionCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual(SEEDED);
    for (const command of auditionCommands) {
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
});

describe('rejections', () => {
  const cases: [string, CommandDefinition, Record<string, unknown>, string][] =
    [
      [
        'audition_stage_def.create: a taken name',
        createAuditionStageDefCommand,
        { name: 'Waitlist', category: 'waitlisted' },
        'name_taken',
      ],
      [
        'audition_stage_def.update: a taken name',
        updateAuditionStageDefCommand,
        { auditionStageDefId: S.declined, name: 'Waitlist' },
        'name_taken',
      ],
      [
        'audition_stage_def.update: the category of a used stage',
        updateAuditionStageDefCommand,
        { auditionStageDefId: S.declined, category: 'withdrawn' },
        'audition_stage_in_use',
      ],
      [
        'audition.create: a second audition for the person, ensemble, and season',
        createAuditionCommand,
        {
          orgPersonId: A_ALTO,
          ensembleId: ORG_A_ENSEMBLES.chorus,
          seasonId: SEASON,
          auditionStageDefId: S.inquiry,
        },
        'audition_exists',
      ],
      [
        'audition.create: a voice part in another ensemble',
        createAuditionCommand,
        { ...newAudition(1), sectionId: ORG_A_SECTIONS.s1 },
        'ensemble_mismatch',
      ],
      [
        'audition.update: a voice part in another ensemble',
        updateAuditionCommand,
        { auditionId: AU.altoChorus, sectionId: ORG_A_SECTIONS.upper },
        'ensemble_mismatch',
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
    "the same person in another season, or another ensemble, isn't a duplicate",
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      // The alto auditioned for the 2026-27 chorus; the applicant for the 2026-27 chorus too.
      for (const fields of [
        { orgPersonId: A_ALTO, seasonId: ORG_A_SEASONS['2025-26'] },
        {
          orgPersonId: ORG_A_APPLICANT.id,
          ensembleId: ORG_A_ENSEMBLES.chamber,
        },
      ]) {
        await expect(
          run(pool, createAuditionCommand, {
            ensembleId: ORG_A_ENSEMBLES.chorus,
            seasonId: SEASON,
            auditionStageDefId: S.inquiry,
            ...fields,
          }),
        ).resolves.toHaveProperty('auditionId');
      }
    },
  );
});

describe('audition voice parts', () => {
  // The seeded IDs are digits only. UUIDv7s at SYNTHETIC_NOW have letters in the timestamp.
  async function voicePart(pool: Pool) {
    const { ensembleId } = await runCommand(
      pool,
      inOrg(),
      createEnsembleCommand,
      {
        name: 'Synthetic Quartet',
      },
    );
    const { sectionId } = await runCommand(
      pool,
      inOrg(),
      createSectionCommand,
      {
        ensembleId,
        name: 'Upper',
        color: '#123456',
      },
    );
    return { ensembleId, sectionId };
  }

  function mixedCase(id: string) {
    const mixed = id.replace(/[a-f]/, (letter) => letter.toUpperCase());
    expect(mixed).not.toBe(id);
    return mixed;
  }

  dbTest(
    'audition.create accepts a voice part in the same ensemble with mixed-case UUIDs',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { ensembleId, sectionId } = await voicePart(pool);
      const { auditionId } = await runCommand(
        pool,
        inOrg(),
        createAuditionCommand,
        {
          ...newAudition(1),
          ensembleId: mixedCase(ensembleId),
          sectionId: mixedCase(sectionId),
        },
      );
      expect((await auditOf(migrator, 'audition')).at(-1)).toMatchObject({
        op: 'insert',
        row_id: auditionId,
        new_row: { ensemble_id: ensembleId, section_id: sectionId },
      });
      expect((await eventsOf(migrator)).at(-1)).toMatchObject({
        type: 'audition.created',
        payload: { auditionId },
      });
    },
  );

  dbTest(
    'audition.update adds no audit row or event when only the section UUID casing changes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { ensembleId, sectionId } = await voicePart(pool);
      const { auditionId } = await runCommand(
        pool,
        inOrg(),
        createAuditionCommand,
        {
          ...newAudition(1),
          ensembleId,
          sectionId,
        },
      );
      const before = await snapshot(migrator);
      await expect(
        run(pool, updateAuditionCommand, {
          auditionId,
          sectionId: mixedCase(sectionId),
        }),
      ).resolves.toEqual({ changed: [] });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    "audition.create and audition.update cannot see another org's voice part",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      const sectionId = ORG_B_SECTIONS.s1;
      await expect(
        run(pool, createAuditionCommand, { ...newAudition(1), sectionId }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      await expect(
        run(pool, updateAuditionCommand, {
          auditionId: AU.altoChorus,
          sectionId,
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      expect(await snapshot(migrator)).toEqual(before);
    },
  );
});

describe('audition.set_stage', () => {
  dbTest(
    'changes the stage and emits one event with both categories; the same stage emits nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const set = (auditionStageDefId: string) =>
        run(pool, setAuditionStageCommand, {
          auditionId: AU.bassChorus,
          auditionStageDefId,
        });
      await expect(set(S.auditioned)).resolves.toEqual({ changed: true });
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        {
          auditionId: AU.bassChorus,
          orgPersonId: ORG_A_PEOPLE[3]?.id,
          from: { auditionStageDefId: S.scheduled, category: 'scheduled' },
          to: { auditionStageDefId: S.auditioned, category: 'auditioned' },
        },
      ]);
      const before = await snapshot(migrator);
      await expect(set(S.auditioned)).resolves.toEqual({ changed: false });
      expect(await snapshot(migrator)).toEqual(before);
      // A re-inquiry moves the same audition back.
      await expect(set(S.inquiry)).resolves.toEqual({ changed: true });
    },
  );

  const auditionId = AU.bassChorus;
  const scheduled = {
    auditionStageDefId: S.scheduled,
    category: 'scheduled',
  } as const;
  const createCallback = (pool: Pool) =>
    runCommand(pool, inOrg(), createAuditionStageDefCommand, {
      name: 'Callback',
      category: 'scheduled',
    });

  // Keep the first command uncommitted until Postgres sees the move waiting on it.
  async function moveDuring<I, O>(
    pool: Pool,
    first: CommandDefinition<string, I, O, DomainEvent>,
    input: I,
    auditionStageDefId: string,
  ) {
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...first,
      async handler(tx, ctx, patch) {
        const result = await first.handler(tx, ctx, patch);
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
        runCommand(pool, inOrg(), setAuditionStageCommand, {
          auditionId,
          auditionStageDefId,
        }),
      ),
    ]);
  }

  async function expectPath(
    migrator: Client,
    stages: { auditionStageDefId: string; category: AuditionCategory }[],
  ) {
    const events = (await eventsOf(migrator)).filter(
      (e) => e.command === setAuditionStageCommand.type,
    );
    const updates = (await auditOf(migrator, 'audition')).filter(
      (row) => row.op === 'update',
    );
    expect(events).toHaveLength(stages.length - 1);
    expect(updates).toHaveLength(events.length);
    for (const [i, event] of events.entries()) {
      const from = stages[i];
      const to = stages[i + 1];
      expect(event.type).toBe('audition.stage_changed');
      expect(event.payload).toEqual({
        auditionId,
        orgPersonId: ORG_A_PEOPLE[3]?.id,
        from,
        to,
      });
      expect(updates[i]).toMatchObject({
        row_id: auditionId,
        xact_id: event.xact_id,
        old_row: { audition_stage_def_id: from?.auditionStageDefId },
        new_row: { audition_stage_def_id: to?.auditionStageDefId },
      });
    }
    await asTenant(migrator, ORG_A, async () => {
      const { rows } = await drizzle({ client: migrator }).execute(sql`
        select s.audition_stage_def_id as "auditionStageDefId", s.category
        from ${auditionStages({ orgId: ORG_A })} s where s.audition_id = ${auditionId}
      `);
      expect(rows).toEqual([stages.at(-1)]);
    });
  }

  dbTest(
    'emits the category committed while waiting for the destination stage lock',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { auditionStageDefId } = await createCallback(pool);
      const destination = {
        auditionStageDefId,
        category: 'waitlisted',
      } as const;
      const results = await moveDuring(
        pool,
        updateAuditionStageDefCommand,
        destination,
        auditionStageDefId,
      );
      expect(results).toEqual([{ changed: ['category'] }, { changed: true }]);
      await expectPath(migrator, [scheduled, destination]);
    },
  );

  dbTest(
    'competing moves emit a continuous sequence matching the recorded stages',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const results = await moveDuring(
        pool,
        setAuditionStageCommand,
        { auditionId, auditionStageDefId: S.auditioned },
        S.accepted,
      );
      expect(results).toEqual([{ changed: true }, { changed: true }]);
      await expectPath(migrator, [
        scheduled,
        { auditionStageDefId: S.auditioned, category: 'auditioned' },
        { auditionStageDefId: S.accepted, category: 'accepted' },
      ]);
    },
  );

  dbTest(
    'a competing move to the same stage adds no audit row or event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { auditionStageDefId } = await createCallback(pool);
      const results = await moveDuring(
        pool,
        setAuditionStageCommand,
        { auditionId, auditionStageDefId },
        auditionStageDefId.toUpperCase(),
      );
      expect(results).toEqual([{ changed: true }, { changed: false }]);
      await expectPath(migrator, [
        scheduled,
        { auditionStageDefId, category: 'scheduled' },
      ]);
    },
  );
});

describe('audition_stage_def.update', () => {
  dbTest(
    'renaming and reordering a used stage succeed; an unused one may change category',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await expect(
        run(pool, updateAuditionStageDefCommand, {
          auditionStageDefId: S.declined,
          name: 'Not this time',
          sortOrder: 9,
        }),
      ).resolves.toEqual({ changed: ['name', 'sort_order'] });
      const { auditionStageDefId } = (await run(
        pool,
        createAuditionStageDefCommand,
        { name: 'Membership Offered', category: 'accepted' },
      )) as { auditionStageDefId: string };
      await expect(
        run(pool, updateAuditionStageDefCommand, {
          auditionStageDefId,
          category: 'waitlisted',
        }),
      ).resolves.toEqual({ changed: ['category'] });
    },
  );
});

describe('audition.update', () => {
  dbTest(
    'changes only what differs, clears with null, and names the notes without carrying them',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await expect(
        run(pool, updateAuditionCommand, {
          auditionId: AU.altoChorus,
          sectionId: ORG_A_SECTIONS.a1,
          inquiredAt: '2026-09-05T16:00:00Z',
        }),
      ).resolves.toEqual({ changed: [] });
      await expect(
        run(pool, updateAuditionCommand, {
          auditionId: AU.altoChorus,
          sectionId: null,
          scheduledAt: null,
          auditionNotes: 'synthetic audition note A1, revised',
        }),
      ).resolves.toEqual({
        changed: ['section_id', 'scheduled_at', 'audition_notes'],
      });
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        {
          auditionId: AU.altoChorus,
          changedFields: ['section_id', 'scheduled_at', 'audition_notes'],
        },
      ]);
    },
  );
});

describe('sensitive notes (invariant 10)', () => {
  dbTest(
    'no event payload, rejection, error, or log line carries a canary in auditionNotes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const notes = [canary('audition-notes'), canary('audition-notes')];
      const [first = '', second = ''] = notes;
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
      const { auditionId } = (await run(pool, createAuditionCommand, {
        ...newAudition(1),
        auditionNotes: first,
      })) as { auditionId: string };
      log.info({ auditionNotes: first }, 'created');
      await attempt(updateAuditionCommand, {
        auditionId,
        auditionNotes: second,
      });
      await attempt(setAuditionStageCommand, {
        auditionId,
        auditionStageDefId: S.scheduled,
      });
      // Failures: the unique index, the voice part, and an unknown ID, each with notes.
      await attempt(createAuditionCommand, {
        ...newAudition(1),
        auditionNotes: first,
      });
      await attempt(createAuditionCommand, {
        ...newAudition(2),
        sectionId: ORG_A_SECTIONS.s1,
        auditionNotes: first,
      });
      await attempt(updateAuditionCommand, {
        auditionId: ORG_B_AUDITION_STAGES.inquiry,
        auditionNotes: second,
      });
      await attempt(createAuditionStageDefCommand, {
        name: 'Callback',
        category: 'scheduled',
      });
      await attempt(updateAuditionStageDefCommand, {
        auditionStageDefId: S.inquiry,
        category: 'withdrawn',
      });
      expect(outcomes.filter((o) => o instanceof Error)).toHaveLength(4);
      const events = await eventsOf(migrator);
      expect(events.map((e) => e.type)).toEqual([
        'audition.created',
        'audition.changed',
        'audition.stage_changed',
        'audition_stage_def.defined',
      ]);
      expectNoCanaries(events, notes);
      expectNoCanaries(outcomes, notes);
      expectNoCanaries(capture.text(), notes);
      // The notes were stored, and the redacted key shows they were logged and caught.
      expect(capture.text()).toContain('auditionNotes');
    },
  );

  dbTest(
    'the audit row for an update holds the notes in old_row and new_row, and nowhere else',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const note = canary('audition-notes');
      await run(pool, updateAuditionCommand, {
        auditionId: AU.applicantChorus,
        auditionNotes: note,
      });
      await run(pool, updateAuditionCommand, {
        auditionId: AU.applicantChorus,
        scheduledAt: '2026-11-20T23:00:00Z',
      });
      const updates = (await auditOf(migrator, 'audition')).filter(
        (r) => r.op === 'update',
      );
      expect(updates).toHaveLength(2);
      const [set, after] = updates;
      expect(JSON.stringify(set?.['new_row'])).toContain(note);
      expect(JSON.stringify(after?.['old_row'])).toContain(note);
      expect(JSON.stringify(after?.['new_row'])).toContain(note);
      for (const row of updates) {
        const rest = Object.fromEntries(
          Object.entries(row).filter(
            ([key]) => key !== 'old_row' && key !== 'new_row',
          ),
        );
        expectNoCanaries(rest, [note]);
      }
      expect(set?.['changed_columns']).toEqual(['audition_notes']);
    },
  );
});
