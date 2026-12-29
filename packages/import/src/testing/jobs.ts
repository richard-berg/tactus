import { createJobRunner, type JobRunnerOptions } from '@tactus/commands/jobs';
import type { FreshDb } from '@tactus/test-db';
import { runOnce } from 'graphile-worker';

/** Synchronously run eligible jobs in this private database. Leave a failed
 * attempt in place until the test explicitly asks to drain again. */
export function importJobDrain(
  freshDb: FreshDb,
  migrator: Awaited<ReturnType<FreshDb['migrator']>>,
  options: JobRunnerOptions,
) {
  const runner = createJobRunner(options);
  const { log: logger } = options;
  const workerPool = freshDb.workerPool();
  workerPool.on('error', () => {
    logger.error('worker pool failed');
  });
  workerPool.on('connect', (client) =>
    client.on('error', () => {
      logger.error('worker connection failed');
    }),
  );
  return async () => {
    for (let step = 0; step < 8; step++) {
      await migrator.query(
        "update graphile_worker._private_jobs set run_at=now()-interval '1 second'",
      );
      await runOnce({
        ...runner.options,
        pgPool: workerPool,
        noHandleSignals: true,
      });
      if (
        !(
          await migrator.query(
            "select 1 from graphile_worker.jobs where task_identifier like 'import.%' and attempts=0",
          )
        ).rows.length
      )
        return;
    }
    throw new Error('Import queue failed to drain');
  };
}
