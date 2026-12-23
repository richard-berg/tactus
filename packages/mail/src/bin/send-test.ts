// Composition root of the send-test CLI: pnpm --filter @tactus/mail send-test --to <address>
import { SystemClock } from '@tactus/clock';
import { createGuardedClient } from '@tactus/http-guard';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { sendTest } from '../send-test.ts';

async function main(): Promise<void> {
  const clock = new SystemClock();
  const logger = createLogger({ clock, policy: redactionPolicy([]) });
  const client = createGuardedClient({
    timeoutMs: 10_000,
    maxResponseBytes: 64 * 1024,
    maxRedirects: 0,
    userAgent: 'Tactus-Mail/1.0',
  });
  try {
    await sendTest(process.env, process.argv.slice(2), {
      clock,
      logger,
      fetch: (request) => client.fetch(request),
    });
  } catch (err) {
    logger.error({ err }, 'test message not sent');
    process.exitCode = 1;
  }
}

await main();
