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
import { AppOrigin } from '@tactus/domain';
import { z } from 'zod';

async function main(): Promise<void> {
  // Finish instrumentation before loading Graphile and the job registry.
  const { cronHandlers, taskHandlers } = await import('@tactus/commands');
  const { productReports } = await import('./reports.ts');
  const { runWorker } = await import('./run-worker.ts');
  const clock = new SystemClock();
  const log = createAppLogger(process.env, {
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  // Capture-only deliveries need no mail configuration. Share only the transport.
  let provider: ReturnType<typeof createMailProvider> | undefined;
  function getProvider() {
    if (provider) return provider;
    try {
      const config = parseMailConfig(process.env);
      const guarded = createGuardedClient({
        timeoutMs: 15000,
        maxResponseBytes: 1048576,
        maxRedirects: 0,
        userAgent: 'Tactus Mail',
      });
      provider = createMailProvider(config, {
        clock,
        logger: log,
        fetch: (request) => guarded.fetch(request),
      });
      return provider;
    } catch (error) {
      if (error instanceof MailConfigError) throw new MailSendError('config');
      throw error;
    }
  }
  const sendNotification = notificationSender(
    createOrgMailer({ provider: getProvider, logger: log }),
  );
  try {
    const config = z
      .object({ appOrigin: AppOrigin, mailDomain: z.hostname() })
      .safeParse({
        appOrigin: process.env['TACTUS_APP_ORIGIN'],
        mailDomain: process.env['TACTUS_NOTIFY_MAIL_DOMAIN'],
      });
    process.exitCode = await runWorker({
      reports: productReports(),
      ...(config.success && { notifyConfig: config.data }),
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
