// Real Node process and SDK, with a transport that never leaves the process.
import * as Sentry from '@sentry/node';
import { FixedClock, Temporal } from '@tactus/clock';
import { DrizzleQueryError } from 'drizzle-orm';
import { createLogger, redactionPolicy } from '../index.ts';
import { installFatalHandlers, sentryOptions } from '../sentry.ts';

const [, , mode, origin, secret] = process.argv;
const policy = redactionPolicy([]);
if (mode === 'sentry') {
  Sentry.init(
    sentryOptions({
      dsn: 'https://public@o0.ingest.invalid/0',
      environment: 'test',
      release: 'test',
      tracesSampleRate: 0,
      policy,
      transport: () => ({
        send(envelope) {
          process.stdout.write(JSON.stringify(envelope) + '\n');
          return Promise.resolve({});
        },
        flush: () => Promise.resolve(true),
      }),
    }),
  );
}

installFatalHandlers(
  createLogger({
    clock: new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z')),
    policy,
  }),
);

// A live handle must not prevent exit.
setInterval(() => undefined, 60_000);
const failure = new DrizzleQueryError('select $1', [secret]);
if (origin === 'unhandled rejection') {
  void Promise.reject(failure);
} else {
  setImmediate(() => {
    throw failure;
  });
}
