// Starts Sentry, and with it OpenTelemetry, before the app's modules load:
// `node --import ./dist/instrument.js dist/main.js` (ADR-018). Without `SENTRY_DSN` it does nothing.
import * as Sentry from '@sentry/node';
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { redactionPolicy, type Message } from '@tactus/observability';
import { sentryOptions } from '@tactus/observability/sentry';
import { z } from 'zod';
import { createAppLogger } from './logging.ts';

const SampleRate = z
  .string()
  .regex(/^[0-9]*\.?[0-9]+$/)
  .transform(Number)
  .pipe(z.number().min(0).max(1))
  .default(0);

/**
 * The DSNs the SDK accepts: `http(s)://<key>[:<secret>]@<host>[:<port>]/[<path>/]<project ID>`. The
 * SDK prints any other to the console, key and all, and carries on without reporting.
 */
const Dsn = z
  .string()
  .trim()
  .regex(
    /^(?:https?:\/\/\w+(?::\w+)?@(?:\[[:.%\w]+\]|[\w.-]+)(?::\d+)?\/(?:[^\s?#]*\/)?\d+)?$/,
  )
  .default('');

const policy = redactionPolicy(sensitiveColumns(schema));

/** For a bad setting: writes its literal fatal record and ends the process. */
function refuse<M extends string>(message: Message<M>): never {
  createAppLogger(process.env, { clock: new SystemClock(), policy }).fatal(
    message,
  );
  process.exit(1);
}

const rate = SampleRate.safeParse(process.env['SENTRY_TRACES_SAMPLE_RATE']);
if (!rate.success) {
  refuse('SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1');
}

// The DSN is operator configuration (S4). It's never logged.
const dsn = Dsn.safeParse(process.env['SENTRY_DSN']);
if (!dsn.success) {
  refuse('SENTRY_DSN is not a valid DSN');
}
if (dsn.data !== '') {
  Sentry.init(
    sentryOptions({
      dsn: dsn.data,
      environment: process.env['TACTUS_ENV'] ?? 'local',
      release: process.env['TACTUS_RELEASE'] ?? 'unknown',
      tracesSampleRate: rate.data,
      policy,
    }),
  );
}
