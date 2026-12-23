// The worker's composition root (#156, ADR-005): `node dist/worker.js [--once]`, from the API's
// image (ADR-002). It creates the real clock and logger; run-worker.ts does the rest.
import { SystemClock } from '@tactus/clock';
import { cronHandlers, taskHandlers } from '@tactus/commands';
import { schema, sensitiveColumns } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { runWorker } from './run-worker.ts';

async function main(): Promise<void> {
  const clock = new SystemClock();
  const log = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  process.exitCode = await runWorker({
    env: process.env,
    args: process.argv.slice(2),
    clock,
    log,
    signals: process,
    taskHandlers,
    cronHandlers,
  });
}

await main();
