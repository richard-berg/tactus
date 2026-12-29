// Test-only (#156): the worker with synthetic tasks, in a process of its own so it can be signalled.
// It reads the environment and arguments as worker.ts does. Never built.
import { FixedClock, Temporal } from '@tactus/clock';
import {
  defineCommand,
  defineCron,
  defineTask,
  defineTaskHandler,
} from '@tactus/commands';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { syntheticSchema } from '@tactus/test-db/fixtures';
import { z } from 'zod';
import { runWorker } from '../run-worker.ts';

const ping = defineTask('synthetic.ping', { wait: z.boolean() });

const tick = defineCron({
  name: 'synthetic.tick',
  pattern: '* * * * *',
  backfillPeriodMs: 120_000,
  handler: () => {
    process.send?.('ticked');
    return Promise.resolve();
  },
});

const touch = defineCommand({
  type: 'synthetic.touch',
  scope: 'org',
  input: z.object({}),
  system: ['job.synthetic.ping'],
  allowNoEvent: true,
  authorize: () => Promise.resolve(),
  async handler(tx) {
    // RLS limits this to the job's org.
    await tx.update(syntheticSchema.syntheticParent).set({ label: 'touched' });
    return null;
  },
});

/** Resolves when the parent test sends `release`. */
const released = () =>
  new Promise<void>((resolve) => {
    process.once('message', () => {
      resolve();
    });
  });

function main(): Promise<number> {
  const clock = new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z'));
  return runWorker({
    env: process.env,
    args: process.argv.slice(2),
    clock,
    log: createLogger({ clock, policy: redactionPolicy([]) }),
    signals: process,
    reportFailure(message, jobId) {
      process.send?.({ message, jobId });
    },
    taskHandlers: [
      defineTaskHandler(ping, async ({ wait }, job) => {
        if (wait) {
          const latch = released();
          process.send?.('started');
          await latch;
        }
        const failure = process.env['TEST_JOB_FAILURE'];
        if (failure) throw new Error(failure);
        await job.run(touch, {});
      }),
    ],
    cronHandlers: process.env['TEST_CRON'] === '1' ? [tick] : [],
  });
}

const running = main();
// Registered after runWorker()'s own listener, so the worker has seen the signal by now.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => process.send?.('signalled'));
}
process.exitCode = await running;
// The IPC channel would otherwise keep the process alive.
process.disconnect?.();
