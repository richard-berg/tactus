// The worker's composition root (#156, ADR-005): `node dist/worker.js [--once]`, from the API's
// image (ADR-002). It creates the real clock and logger; run-worker.ts does the rest.
import { flushWorkerReports, reportWorkerFailure } from './instrument.ts';
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { redactionPolicy } from '@tactus/observability';
import { createAppLogger } from './logging.ts';
import { createGuardedClient } from '@tactus/http-guard';
import {
  createMailProvider,
  createOrgMailer,
  notificationSender,
  parseMailConfig,
  MailConfigError,
  MailSendError,
} from '@tactus/mail';

async function main(): Promise<void> {
  // Finish instrumentation before loading Graphile and the job registry.
  const { cronHandlers, taskHandlers } = await import('@tactus/commands');
  const { runWorker } = await import('./run-worker.ts');
  const clock = new SystemClock();
  const log = createAppLogger(process.env, {
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  // A worker with no email jobs needs no mail configuration or SMTP connections.
  let provider: ReturnType<typeof createMailProvider> | undefined;
  const sendNotification = notificationSender({
    async send(tx, ctx, mail) {
      if (!provider) {
        const guarded = createGuardedClient({
          timeoutMs: 15000,
          maxResponseBytes: 1048576,
          maxRedirects: 0,
          userAgent: 'Tactus Mail',
        });
        try {
          provider = createMailProvider(parseMailConfig(process.env), {
            clock,
            logger: log,
            fetch: (request) => guarded.fetch(request),
          });
        } catch (error) {
          if (error instanceof MailConfigError)
            throw new MailSendError('config');
          throw error;
        }
      }
      return createOrgMailer({ provider, logger: log }).send(tx, ctx, mail);
    },
  });
  try {
    process.exitCode = await runWorker({
      sendNotification,
      env: process.env,
      args: process.argv.slice(2),
      clock,
      log,
      reportFailure: reportWorkerFailure,
      signals: process,
      taskHandlers,
      cronHandlers,
    });
  } finally {
    provider?.close?.();
    await flushWorkerReports();
  }
}

await main();
