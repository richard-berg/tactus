// The composition root: the only place the real clock and logger are created (ADR-014, ADR-018).
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { createApp } from './app.ts';
import { PORT_MESSAGE, parsePort, startServer } from './server.ts';

async function main(): Promise<void> {
  const clock = new SystemClock();
  const logger = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });

  let port: number;
  try {
    port = parsePort(process.env['PORT']);
  } catch {
    logger.fatal(PORT_MESSAGE);
    process.exitCode = 1;
    return;
  }

  const server = await startServer(createApp({ clock, logger }), { port });
  logger.info({ port: server.port }, 'listening');

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down');
    server.close().then(
      () => {
        process.exitCode = 0;
      },
      (err: unknown) => {
        logger.error({ err }, 'shutdown failed');
        process.exitCode = 1;
      },
    );
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

await main();
