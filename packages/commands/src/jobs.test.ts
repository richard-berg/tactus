// Job enqueueing (#114, ADR-005, C4): `defineTask()` and `tx.enqueue()`, through
// `tactus_enqueue_job()`, in the command's transaction.
import { Temporal } from '@tactus/clock';
import { directoryText } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from './context.ts';
import { defineCommand } from './define.ts';
import { CommandMisuseError } from './errors.ts';
import { defineTask, type EnqueueOptions } from './jobs.ts';
import { runCommand } from './run.ts';
import { systemActor } from './system.ts';
import {
  context,
  events,
  NEW_PARENT,
  seeded,
  type SyntheticEvent,
} from './testing/fixtures.ts';

const ping = defineTask('synthetic.ping', { parentId: z.uuid() });
const LATER = Temporal.Instant.from('2026-11-02T08:00:00.000001Z');
const LATEST = Temporal.Instant.from('2026-11-03T08:00:00Z');

/** Emits `synthetic.parent_added`, then enqueues `synthetic.ping` with the input's options. */
function enqueuer(
  options: EnqueueOptions = {},
  {
    payload = { parentId: NEW_PARENT },
    thenThrow = false,
  }: { payload?: unknown; thenThrow?: boolean } = {},
) {
  return defineCommand<'synthetic.ping_parent', object, null, SyntheticEvent>({
    type: 'synthetic.ping_parent',
    scope: 'org',
    input: z.object({}),
    system: ['seed.synthetic'],
    authorize: () => Promise.resolve(),
    async handler(tx) {
      await tx.emit({
        type: 'synthetic.parent_added',
        parentId: NEW_PARENT,
        label: 'pinged',
      });
      await tx.enqueue(ping, payload as { parentId: string }, options);
      if (thenThrow) throw new Error('the handler failed after enqueueing');
      return null;
    },
  });
}

const orgA = context({ orgId: ORG_A });

interface JobRow {
  task_identifier: string;
  payload: unknown;
  run_at: string;
  key: string | null;
  queue_name: string | null;
  max_attempts: number;
  priority: number;
}

/**
 * Every job in graphile_worker.jobs, read as the migrator (the app has no access). The view leaves
 * out the payload, so it comes from the private table.
 */
async function jobs(migrator: Client): Promise<JobRow[]> {
  const { rows } = await migrator.query<JobRow>(
    `select j.task_identifier, p.payload,
       to_char(j.run_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as run_at,
       j.key, j.queue_name, j.max_attempts, j.priority
     from graphile_worker.jobs j join graphile_worker._private_jobs p using (id)
     order by j.id`,
  );
  return rows;
}

const at = (instant: Temporal.Instant) =>
  instant
    .round({ smallestUnit: 'microsecond', roundingMode: 'trunc' })
    .toString({ fractionalSecondDigits: 6 });

describe('tx.enqueue()', () => {
  dbTest(
    'leaves one job with the envelope and the defaults when the command commits',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await runCommand(pool, orgA, enqueuer(), {}, events);
      expect(await jobs(migrator)).toEqual([
        {
          task_identifier: 'synthetic.ping',
          payload: {
            orgId: ORG_A,
            actor: { kind: 'person', id: SYNTHETIC_ACTOR },
            requestId: SYNTHETIC_REQUEST_ID,
            source: 'admin',
            payload: { parentId: NEW_PARENT },
          },
          run_at: at(SYNTHETIC_NOW),
          key: null,
          queue_name: null,
          max_attempts: 25,
          priority: 0,
        },
      ]);
    },
  );

  dbTest('applies every option', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await runCommand(
      pool,
      orgA,
      enqueuer({
        runAt: LATER,
        jobKey: 'synthetic:ping',
        jobKeyMode: 'replace',
        queueName: 'synthetic',
        maxAttempts: 3,
        priority: -5,
      }),
      {},
      events,
    );
    expect(await jobs(migrator)).toMatchObject([
      {
        run_at: at(LATER),
        key: 'synthetic:ping',
        queue_name: 'synthetic',
        max_attempts: 3,
        priority: -5,
      },
    ]);
  });

  dbTest(
    'a system actor command carries its actor and purpose in the envelope',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await runCommand(
        pool,
        context({
          orgId: ORG_A,
          actor: systemActor('seed.synthetic'),
          source: 'system',
        }),
        enqueuer(),
        {},
        events,
      );
      expect((await jobs(migrator)).map((job) => job.payload)).toEqual([
        {
          orgId: ORG_A,
          actor: { kind: 'system', purpose: 'seed.synthetic' },
          requestId: SYNTHETIC_REQUEST_ID,
          source: 'system',
          payload: { parentId: NEW_PARENT },
        },
      ]);
    },
  );

  dbTest(
    'preserve_run_at keeps the first run_at for the same job key',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const runAt of [LATER, LATEST]) {
        await runCommand(
          pool,
          orgA,
          enqueuer({
            runAt,
            jobKey: 'synthetic:ping',
            jobKeyMode: 'preserve_run_at',
          }),
          {},
          events,
        );
      }
      expect(
        (await jobs(migrator)).map((job) => [job.key, job.run_at]),
      ).toEqual([['synthetic:ping', at(LATER)]]);
    },
  );

  dbTest('leaves no job when the command rolls back', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await expect(
      runCommand(pool, orgA, enqueuer({}, { thenThrow: true }), {}, events),
    ).rejects.toThrow('the handler failed after enqueueing');
    expect(await jobs(migrator)).toEqual([]);
  });

  dbTest(
    "a payload that fails the task's schema enqueues nothing and names no value",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const leak = canary('job-payload');
      const error: unknown = await runCommand(
        pool,
        orgA,
        enqueuer({}, { payload: { parentId: leak } }),
        {},
        events,
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CommandMisuseError);
      expect(error).toMatchObject({ reason: 'invalid_job_payload' });
      expectNoCanaries(error, [leak]);
      expect(await jobs(migrator)).toEqual([]);
    },
  );

  for (const [name, options] of [
    ['a job key with a newline', { jobKey: 'a\nb' }],
    ['an empty job key', { jobKey: '' }],
    ['a job key over 512 characters', { jobKey: 'k'.repeat(513) }],
    ['an unknown job key mode', { jobKeyMode: 'merge' }],
    ['a queue name over 128 characters', { queueName: 'q'.repeat(129) }],
    ['zero max attempts', { maxAttempts: 0 }],
    ['fractional max attempts', { maxAttempts: 1.5 }],
    ['a priority out of range', { priority: 32768 }],
    ['a run time that is not an instant', { runAt: '2026-11-02T08:00:00Z' }],
  ] as const) {
    dbTest(`refuses ${name}`, async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await expect(
        runCommand(
          pool,
          orgA,
          enqueuer(options as unknown as EnqueueOptions),
          {},
          events,
        ),
      ).rejects.toMatchObject({ reason: 'invalid_enqueue_options' });
      expect(await jobs(migrator)).toEqual([]);
    });
  }

  dbTest(
    "a platform command's job carries forOrg()'s tenant, or none outside it",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const platform = defineCommand<
        'synthetic.ping_platform',
        object,
        null,
        SyntheticEvent
      >({
        type: 'synthetic.ping_platform',
        scope: 'platform',
        input: z.object({}),
        authorize: () => Promise.resolve(),
        async handler(tx) {
          await tx.enqueue(ping, { parentId: NEW_PARENT });
          await tx.forOrg(ORG_B, (inner) =>
            inner.enqueue(ping, { parentId: NEW_PARENT }),
          );
          return null;
        },
      });
      const ctx: CommandContext = context({ orgId: null });
      await runCommand(pool, ctx, platform, {}, events);
      expect(
        (await jobs(migrator)).map(
          (job) => (job.payload as { orgId: string | null }).orgId,
        ),
      ).toEqual([null, ORG_B]);
    },
  );
});

describe('defineTask()', () => {
  test('accepts the payload rule (C2)', () => {
    const task = defineTask('synthetic.ping_named', {
      parentId: z.uuid(),
      label: directoryText(),
      at: z.iso.datetime(),
      kind: z.enum(['a', 'b']),
    });
    expect(task.name).toBe('synthetic.ping_named');
    expect(
      task.schema.parse({
        parentId: NEW_PARENT,
        label: 'x',
        at: '2026-11-01T00:00:00Z',
        kind: 'a',
        extra: 'dropped',
      }),
    ).not.toHaveProperty('extra');
  });

  test('rejects a z.string() leaf, which could carry any value', () => {
    expect(() => defineTask('synthetic.ping', { note: z.string() })).toThrow(
      expect.objectContaining({ path: 'note' }),
    );
    expect(() =>
      defineTask('synthetic.ping', {
        nested: z.object({ notes: z.array(z.string()) }),
      }),
    ).toThrow(expect.objectContaining({ path: 'nested.notes[]' }));
  });

  for (const name of [
    'synthetic',
    'Synthetic.ping',
    'synthetic..ping',
    'synthetic.ping.',
    'synthetic-ping.x',
    `synthetic.${'p'.repeat(119)}`,
  ]) {
    test(`rejects the name ${JSON.stringify(name)}`, () => {
      expect(() => defineTask(name, {})).toThrow(TypeError);
    });
  }

  test('accepts a name of exactly 128 characters', () => {
    expect(defineTask(`synthetic.${'p'.repeat(118)}`, {}).name).toHaveLength(
      128,
    );
  });
});
