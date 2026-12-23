// Running jobs (#156, ADR-005): graphile-worker as tactus_worker, commands as tactus_app, every
// task and command synthetic.
import { FixedClock, Temporal } from '@tactus/clock';
import { sensitiveColumns, schema } from '@tactus/db';
import { directoryText } from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_REQUEST_ID,
  syntheticRows,
  syntheticSchema,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { parseCronItems, runOnce } from 'graphile-worker';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { defineCommand } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { defineTask } from '../jobs.ts';
import { runCommand } from '../run.ts';
import {
  context,
  events,
  NEW_PARENT,
  NEW_PARENT_2,
  PERSON_1,
  seeded,
  type SyntheticEvent,
} from '../testing/fixtures.ts';
import {
  defineCron,
  defineTaskHandler,
  type CronHandler,
  type JobContext,
  type TaskHandler,
} from './define.ts';
import { cronHandlers } from './registry.ts';
import { createGraphileLogger, createJobRunner } from './runner.ts';

/** When the worker's injected clock says it is: not when the command that enqueued ran. */
const WORKER_NOW = Temporal.Instant.from('2026-11-05T00:00:00Z');

const ping = defineTask('synthetic.ping', {
  parentId: z.uuid(),
  note: directoryText(),
});
const failOnce = defineTask('synthetic.fail_once', { note: directoryText() });

const PARENT =
  syntheticRows.parents.find((row) => row.orgId === ORG_A)?.id ?? '';

const touch = (system?: readonly string[]) =>
  defineCommand<'synthetic.touch', { parentId: string }, null, SyntheticEvent>({
    type: 'synthetic.touch',
    scope: 'org',
    input: z.object({ parentId: z.uuid() }),
    ...(system === undefined ? {} : { system }),
    authorize: () => Promise.resolve(),
    async handler(tx, ctx, { parentId }) {
      await tx
        .update(syntheticSchema.syntheticParent)
        .set({ label: 'touched' })
        .where(
          and(
            eq(syntheticSchema.syntheticParent.orgId, ctx.orgId ?? ''),
            eq(syntheticSchema.syntheticParent.id, parentId),
          ),
        );
      await tx.emit({
        type: 'synthetic.parent_added',
        parentId,
        label: 'touched',
      });
      return null;
    },
  });
const syntheticTouch = touch(['job.synthetic.ping']);

const addParent = defineCommand<
  'synthetic.add_parent',
  { id: string },
  null,
  SyntheticEvent
>({
  type: 'synthetic.add_parent',
  scope: 'org',
  input: z.object({ id: z.uuid() }),
  system: ['job.synthetic.tick'],
  authorize: () => Promise.resolve(),
  async handler(tx, ctx, { id }) {
    await tx.insert(syntheticSchema.syntheticParent).values({
      orgId: ctx.orgId ?? '',
      id,
      personId: PERSON_1,
      label: 'ticked',
    });
    await tx.emit({
      type: 'synthetic.parent_added',
      parentId: id,
      label: 'ticked',
    });
    return null;
  },
});

const enqueuePing = (note: string) =>
  defineCommand<'synthetic.enqueue', object, null, SyntheticEvent>({
    type: 'synthetic.enqueue',
    scope: 'org',
    input: z.object({}),
    authorize: () => Promise.resolve(),
    async handler(tx) {
      await tx.emit({
        type: 'synthetic.parent_added',
        parentId: PARENT,
        label: 'enqueued',
      });
      await tx.enqueue(ping, { parentId: PARENT, note });
      return null;
    },
  });

async function setup(
  freshDb: FreshDb,
  handlers: {
    tasks?: readonly TaskHandler[];
    crons?: readonly CronHandler[];
  },
) {
  const { migrator, pool } = await seeded(freshDb);
  const worker = await freshDb.worker();
  const workerPool = freshDb.workerPool();
  const capture = captureLogs();
  const log = createLogger({
    clock: new FixedClock(WORKER_NOW),
    policy: redactionPolicy(sensitiveColumns(schema)),
    level: 'trace',
    destination: capture.destination,
  });
  const runner = createJobRunner({
    pool,
    clock: new FixedClock(WORKER_NOW),
    log,
    taskHandlers: handlers.tasks ?? [],
    cronHandlers: handlers.crons ?? [],
    events: events.events,
  });
  const drain = () =>
    runOnce({ ...runner.options, pgPool: workerPool, noHandleSignals: true });
  /** Adds a job as the queue's role, for payloads no command would enqueue. */
  const add = (task: string, payload: unknown) =>
    worker.query('select graphile_worker.add_job($1, $2::json)', [
      task,
      JSON.stringify(payload),
    ]);
  const jobs = async () =>
    (
      await migrator.query<{ task: string; attempts: number }>(
        'select task_identifier as task, attempts from graphile_worker.jobs order by id',
      )
    ).rows;
  const due = () =>
    migrator.query(
      `update graphile_worker._private_jobs set run_at = now() - interval '1 second'`,
    );
  const enqueue = (note = 'synthetic note') =>
    runCommand(pool, context({ orgId: ORG_A }), enqueuePing(note), {}, events);
  const records = () => capture.records() as Record<string, unknown>[];
  /** This repository's records, without the ones graphile-worker writes through the adapter. */
  const ours = (level: string) =>
    records().filter(
      (record) =>
        record['level'] === level && record['msg'] !== 'graphile-worker',
    );
  return {
    migrator,
    pool,
    drain,
    add,
    jobs,
    due,
    enqueue,
    capture,
    records,
    ours,
  };
}

const envelope = (payload: unknown) => ({
  orgId: ORG_A,
  actor: { kind: 'person', id: SYNTHETIC_ACTOR },
  requestId: SYNTHETIC_REQUEST_ID,
  source: 'admin',
  payload,
});

describe('a queued job', () => {
  dbTest(
    'writes through its command as system job.<task>, with the enqueuer request ID',
    async ({ freshDb }) => {
      let seen: JobContext | undefined;
      const handler = defineTaskHandler(ping, async ({ parentId }, job) => {
        seen = job;
        await job.run(syntheticTouch, { parentId });
      });
      const t = await setup(freshDb, { tasks: [handler] });
      await t.enqueue();
      await t.drain();

      expect(await t.jobs()).toEqual([]);
      await t.migrator.query('begin');
      await t.migrator.query('select set_config($1, $2, true)', [
        'tactus.org_id',
        ORG_A,
      ]);
      const audit = await t.migrator.query(
        `select actor_kind, actor_purpose, request_id, db_role from audit_log
         where table_name = 'synthetic_parent' and row_id = $1 and op = 'update'`,
        [PARENT],
      );
      const event = await t.migrator.query(
        `select source, request_id from domain_event where command = 'synthetic.touch'`,
      );
      await t.migrator.query('rollback');
      expect(audit.rows).toEqual([
        {
          actor_kind: 'system',
          actor_purpose: 'job.synthetic.ping',
          request_id: SYNTHETIC_REQUEST_ID,
          db_role: 'tactus_app',
        },
      ]);
      expect(event.rows).toEqual([
        { source: 'admin', request_id: SYNTHETIC_REQUEST_ID },
      ]);
      expect(seen).toMatchObject({
        task: 'synthetic.ping',
        attempt: 1,
        maxAttempts: 25,
        orgId: ORG_A,
        requestId: SYNTHETIC_REQUEST_ID,
        source: 'admin',
        initiator: { kind: 'person', id: SYNTHETIC_ACTOR },
      });
      expect(seen?.jobId).toMatch(/^[0-9]+$/);
      expect(seen?.clock.now()).toEqual(WORKER_NOW);
    },
  );

  dbTest(
    "is forbidden a command that doesn't list its purpose, and stays queued",
    async ({ freshDb }) => {
      const handler = defineTaskHandler(ping, async ({ parentId }, job) => {
        await job.run(touch(), { parentId });
      });
      const t = await setup(freshDb, { tasks: [handler] });
      await t.enqueue();
      await t.drain();

      expect(await t.jobs()).toEqual([{ task: 'synthetic.ping', attempts: 1 }]);
      expect(t.ours('error')).toEqual([
        expect.objectContaining({
          task: 'synthetic.ping',
          attempt: 1,
          errorName: 'CommandForbidden',
          code: 'forbidden',
        }),
      ]);
    },
  );

  dbTest("logs a rejected command's code", async ({ freshDb }) => {
    const handler = defineTaskHandler(ping, () => {
      throw new CommandRejected('synthetic_rule');
    });
    const t = await setup(freshDb, { tasks: [handler] });
    await t.enqueue();
    await t.drain();
    expect(t.ours('error')).toEqual([
      expect.objectContaining({
        errorName: 'CommandRejected',
        code: 'synthetic_rule',
      }),
    ]);
  });

  dbTest(
    "can't point an org job's command at another org",
    async ({ freshDb }) => {
      const handler = defineTaskHandler(ping, async ({ parentId }, job) => {
        await job.run(syntheticTouch, { parentId }, { orgId: ORG_B });
      });
      const t = await setup(freshDb, { tasks: [handler] });
      await t.enqueue();
      await t.drain();
      expect(t.ours('error')).toEqual([
        expect.objectContaining({
          errorName: 'CommandMisuseError',
          code: 'command_misuse',
        }),
      ]);
    },
  );

  dbTest(
    'that fails once is retried, leaving one error record',
    async ({ freshDb }) => {
      let calls = 0;
      const leak = canary('thrown');
      const handler = defineTaskHandler(failOnce, () => {
        calls += 1;
        if (calls === 1) throw new TypeError(leak);
        return Promise.resolve();
      });
      const t = await setup(freshDb, { tasks: [handler] });
      const note = canary('payload');
      await t.add('synthetic.fail_once', envelope({ note }));
      await t.drain();
      expect(await t.jobs()).toEqual([
        { task: 'synthetic.fail_once', attempts: 1 },
      ]);
      await t.due();
      await t.drain();

      expect(calls).toBe(2);
      expect(await t.jobs()).toEqual([]);
      expect(t.ours('error')).toEqual([
        {
          level: 'error',
          time: WORKER_NOW.toString(),
          msg: 'job failed',
          task: 'synthetic.fail_once',
          jobId: expect.stringMatching(/^[0-9]+$/) as unknown,
          requestId: SYNTHETIC_REQUEST_ID,
          attempt: 1,
          errorName: 'TypeError',
        },
      ]);
      // graphile-worker logged the failure and both runs too, through the adapter, without text.
      expect(t.records()).toContainEqual({
        level: 'error',
        time: WORKER_NOW.toString(),
        msg: 'graphile-worker',
        scope: 'worker',
      });
      expectNoCanaries(t.capture.text(), [leak, note]);
    },
  );

  for (const [name, payload] of [
    ['no envelope', { parentId: NEW_PARENT, note: 'x' }],
    ['a payload its schema refuses', envelope({ parentId: 'nope', note: 'x' })],
    [
      'an uppercase request ID',
      {
        ...envelope({ parentId: NEW_PARENT, note: 'x' }),
        requestId: SYNTHETIC_REQUEST_ID.toUpperCase(),
      },
    ],
    ['null', null],
  ] as const) {
    dbTest(
      `with ${name} completes with one warning and never runs`,
      async ({ freshDb }) => {
        const spy = vi.fn(() => Promise.resolve());
        const t = await setup(freshDb, {
          tasks: [defineTaskHandler(ping, spy)],
        });
        await t.add('synthetic.ping', payload);
        await t.drain();

        expect(spy).not.toHaveBeenCalled();
        expect(await t.jobs()).toEqual([]);
        expect(t.ours('warn')).toEqual([
          {
            level: 'warn',
            time: WORKER_NOW.toString(),
            msg: 'job payload is invalid',
            task: 'synthetic.ping',
            jobId: expect.stringMatching(/^[0-9]+$/) as unknown,
            reason: 'invalid_payload',
          },
        ]);
      },
    );
  }

  dbTest("without a source defaults to 'automation'", async ({ freshDb }) => {
    let source: unknown;
    const t = await setup(freshDb, {
      tasks: [
        defineTaskHandler(failOnce, (_payload, job) => {
          source = job.source;
          return Promise.resolve();
        }),
      ],
    });
    // JSON.stringify drops an undefined key.
    await t.add('synthetic.fail_once', {
      ...envelope({ note: 'x' }),
      source: undefined,
    });
    await t.drain();
    expect(source).toBe('automation');
  });

  dbTest(
    'never logs its payload, on success, failure, or retry',
    async ({ freshDb }) => {
      const notes = [
        canary('note'),
        canary('note'),
        canary('message'),
      ] as const;
      let fail = false;
      const handler = defineTaskHandler(ping, (_payload, job) => {
        job.log.info('running');
        if (fail) throw new Error(notes[2]);
        return Promise.resolve();
      });
      const t = await setup(freshDb, { tasks: [handler] });
      await t.enqueue(notes[0]);
      await t.drain();
      fail = true;
      await t.enqueue(notes[1]);
      await t.drain();
      await t.due();
      await t.drain();

      expect(t.ours('error')).toHaveLength(2);
      expect(t.ours('info')).toContainEqual(
        expect.objectContaining({
          msg: 'running',
          task: 'synthetic.ping',
          requestId: SYNTHETIC_REQUEST_ID,
        }),
      );
      expectNoCanaries(t.capture.text(), notes);
    },
  );
});

// graphile-worker stores a thrown error's message in last_error, which has no row level security or
// audit trail, and a query failure's message quotes every bound parameter (hard rule 4).
describe('a failed job', () => {
  const lastErrors = async (
    migrator: Awaited<ReturnType<typeof setup>>['migrator'],
  ) =>
    (
      await migrator.query<{ last_error: string }>(
        'select last_error from graphile_worker.jobs',
      )
    ).rows.map((row) => row.last_error);

  const note = canary('private_note');
  const email = `${canary('email')}@example.test`;
  /** Fails its foreign key, with a `sensitive` value among the bound parameters. */
  const addOrphan = defineCommand<
    'synthetic.add_orphan',
    object,
    null,
    SyntheticEvent
  >({
    type: 'synthetic.add_orphan',
    scope: 'org',
    input: z.object({}),
    system: ['job.synthetic.ping', 'job.synthetic.tick'],
    authorize: () => Promise.resolve(),
    async handler(tx, ctx) {
      await tx.insert(syntheticSchema.syntheticChild).values({
        orgId: ctx.orgId ?? '',
        id: NEW_PARENT,
        parentId: NEW_PARENT_2,
        phone: email,
        privateNote: note,
      });
      return null;
    },
  });

  /** Runs the command, keeping what it threw, so a test can show it quoted the values. */
  async function addAndKeep(job: JobContext, thrown: unknown[]) {
    try {
      await job.run(addOrphan, {}, { orgId: ORG_A });
    } catch (error) {
      thrown.push(error);
      throw error;
    }
  }

  for (const kind of ['queued', 'cron'] as const) {
    dbTest(
      `(${kind}) on a failed query stores no value in last_error, and is retried`,
      async ({ freshDb }) => {
        const thrown: unknown[] = [];
        const t = await setup(
          freshDb,
          kind === 'queued'
            ? {
                tasks: [
                  defineTaskHandler(ping, (_payload, job) =>
                    addAndKeep(job, thrown),
                  ),
                ],
              }
            : {
                crons: [
                  defineCron({
                    name: 'synthetic.tick',
                    pattern: '0 7 * * *',
                    handler: (_args, job) => addAndKeep(job, thrown),
                  }),
                ],
              },
        );
        if (kind === 'queued') await t.enqueue();
        else {
          await t.add('synthetic.tick', {
            _cron: { ts: '2026-11-01T07:00:00.000Z', backfilled: false },
          });
        }
        await t.drain();

        // Positive control: the query's own error quotes both.
        const [error] = thrown;
        expect(error).toBeInstanceOf(Error);
        expect(String(error)).toContain(note);
        expect(String(error)).toContain(email);
        expect(await lastErrors(t.migrator)).toEqual(['job failed']);
        expectNoCanaries(t.capture.text(), [note, email]);

        await t.due();
        await t.drain();
        expect(thrown).toHaveLength(2);
        expect(await t.jobs()).toMatchObject([{ attempts: 2 }]);
      },
    );
  }

  dbTest('stores no thrown message in last_error', async ({ freshDb }) => {
    const leak = canary('thrown');
    const t = await setup(freshDb, {
      tasks: [
        defineTaskHandler(ping, () => Promise.reject(new TypeError(leak))),
      ],
    });
    await t.enqueue();
    await t.drain();
    expect(await lastErrors(t.migrator)).toEqual(['job failed']);
  });
});

describe('a cron job', () => {
  dbTest(
    'gets firesAt, no org, a fresh request ID, and source system',
    async ({ freshDb }) => {
      const runs: { args: unknown; job: JobContext }[] = [];
      const tick = defineCron({
        name: 'synthetic.tick',
        pattern: '0 7 * * *',
        handler: (args, job) => {
          runs.push({ args, job });
          return Promise.resolve();
        },
      });
      const t = await setup(freshDb, { crons: [tick] });
      const payload = {
        _cron: { ts: '2026-11-01T07:00:00.000Z', backfilled: false },
      };
      await t.add('synthetic.tick', payload);
      await t.add('synthetic.tick', payload);
      await t.drain();

      const [first, second] = runs;
      expect(first?.args).toEqual({
        firesAt: Temporal.Instant.from('2026-11-01T07:00:00Z'),
        backfilled: false,
      });
      expect(first?.job).toMatchObject({
        task: 'synthetic.tick',
        orgId: null,
        source: 'system',
        initiator: { kind: 'system', purpose: 'job.synthetic.tick' },
      });
      // uuidv7 from the injected clock: its first 48 bits are WORKER_NOW's milliseconds.
      const millis = WORKER_NOW.epochMilliseconds
        .toString(16)
        .padStart(12, '0');
      expect(first?.job.requestId.replaceAll('-', '').slice(0, 12)).toBe(
        millis,
      );
      expect(first?.job.requestId).not.toBe(second?.job.requestId);
    },
  );

  dbTest('fans out per org, writing under each', async ({ freshDb }) => {
    const orgsOfSynthetic = () => [ORG_A, ORG_B];
    const ids: Record<string, string> = {
      [ORG_A]: NEW_PARENT,
      [ORG_B]: NEW_PARENT_2,
    };
    const tick = defineCron({
      name: 'synthetic.tick',
      pattern: '0 7 * * *',
      async handler(_args, job) {
        for (const orgId of orgsOfSynthetic()) {
          await job.run(addParent, { id: ids[orgId] ?? '' }, { orgId });
        }
      },
    });
    const t = await setup(freshDb, { crons: [tick] });
    await t.add('synthetic.tick', {
      _cron: { ts: '2026-11-01T07:00:00.000Z', backfilled: true },
    });
    await t.drain();

    expect(await t.jobs()).toEqual([]);
    for (const orgId of orgsOfSynthetic()) {
      await t.migrator.query('begin');
      await t.migrator.query('select set_config($1, $2, true)', [
        'tactus.org_id',
        orgId,
      ]);
      const { rows } = await t.migrator.query(
        `select id from synthetic_parent where label = 'ticked'`,
      );
      await t.migrator.query('rollback');
      expect(rows).toEqual([{ id: ids[orgId] }]);
    }
  });

  dbTest('with no _cron completes with one warning', async ({ freshDb }) => {
    const spy = vi.fn(() => Promise.resolve());
    const tick = defineCron({
      name: 'synthetic.tick',
      pattern: '0 7 * * *',
      handler: spy,
    });
    const t = await setup(freshDb, { crons: [tick] });
    await t.add('synthetic.tick', { _cron: { ts: 'soon', backfilled: false } });
    await t.drain();
    expect(spy).not.toHaveBeenCalled();
    expect(await t.jobs()).toEqual([]);
    expect(t.ours('warn')).toEqual([
      expect.objectContaining({ reason: 'invalid_payload' }),
    ]);
  });
});

dbTest('a worker with no tasks at all still runs', async ({ freshDb }) => {
  const t = await setup(freshDb, {});
  await t.drain();
  expect(t.ours('error')).toEqual([]);
});

test('cronHandlers turns into valid parsedCronItems', () => {
  const tick = defineCron({
    name: 'synthetic.tick',
    pattern: '*/5 * * * *',
    backfillPeriodMs: 60_000,
    handler: () => Promise.resolve(),
  });
  const clock = new FixedClock(WORKER_NOW);
  const options = {
    pool: undefined as never,
    clock,
    log: createLogger({ clock, policy: redactionPolicy([]) }),
    taskHandlers: [],
  };
  const { parsedCronItems } = createJobRunner({
    ...options,
    cronHandlers: [tick],
  });
  expect(parsedCronItems).toMatchObject([
    {
      task: 'synthetic.tick',
      identifier: 'synthetic.tick',
      options: { backfillPeriod: 60_000 },
    },
  ]);
  expect(
    createJobRunner({ ...options, cronHandlers }).parsedCronItems,
  ).toHaveLength(cronHandlers.length);
  expect(() => parseCronItems([])).not.toThrow();
  expect(createGraphileLogger(options.log)).toBeDefined();
});
