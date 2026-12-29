// The worker's composition root (#156, ADR-005): `node dist/worker.js [--once]`, from the API's
// image (ADR-002). It creates the real clock and logger; run-worker.ts does the rest.
import { flushWorkerReports, reportWorkerFailure } from './instrument.ts';
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { redactionPolicy } from '@tactus/observability';
import { createAppLogger } from './logging.ts';

async function main(): Promise<void> {
  // Finish instrumentation before loading Graphile and the job registry.
  const { cronHandlers, taskHandlers } = await import('@tactus/commands');
  const { runWorker } = await import('./run-worker.ts');
  const clock = new SystemClock();
  const log = createAppLogger(process.env, {
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  process.exitCode = await runWorker({
    env: process.env,
    args: process.argv.slice(2),
    clock,
    log,
    reportFailure: reportWorkerFailure,
    signals: process,
    taskHandlers,
    cronHandlers,
  });
  await flushWorkerReports();
}

await main();
