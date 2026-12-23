// Starts Sentry, and with it OpenTelemetry, before the app's modules load:
// `node --import ./dist/instrument.js dist/main.js` (ADR-018). Without `SENTRY_DSN` it does nothing.
import * as Sentry from '@sentry/node';
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { redactionPolicy } from '@tactus/observability';
import { sentryOptions } from '@tactus/observability/sentry';
import { z } from 'zod';
import { createAppLogger } from './logging.ts';

const SampleRate = z
  .string()
  .regex(/^[0-9]*\.?[0-9]+$/)
  .transform(Number)
  .pipe(z.number().min(0).max(1))
  .default(0);

const policy = redactionPolicy(sensitiveColumns(schema));
const rate = SampleRate.safeParse(process.env['SENTRY_TRACES_SAMPLE_RATE']);
if (!rate.success) {
  createAppLogger(process.env, { clock: new SystemClock(), policy }).fatal(
    'SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1',
  );
  process.exit(1);
}

// The DSN is operator configuration (S4). It's never logged.
const dsn = process.env['SENTRY_DSN'];
if (dsn) {
  Sentry.init(
    sentryOptions({
      dsn,
      environment: process.env['TACTUS_ENV'] ?? 'local',
      release: process.env['TACTUS_RELEASE'] ?? 'unknown',
      tracesSampleRate: rate.data,
      policy,
    }),
  );
}
