// Preloaded by the API and imported first by the worker (ADR-018). Both need the
// fatal handlers, even without a DSN.
import * as Sentry from '@sentry/node';
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { redactionPolicy, type Message } from '@tactus/observability';
import {
  installFatalHandlers,
  sentryOptions,
} from '@tactus/observability/sentry';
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

function logger() {
  return createAppLogger(process.env, { clock: new SystemClock(), policy });
}

/** For a bad setting: writes its literal fatal record and ends the process. */
function refuse<M extends string>(message: Message<M>): never {
  logger().fatal(message);
  process.exit(1);
}

const rate = SampleRate.safeParse(
  process.env['SENTRY_TRACES_SAMPLE_RATE'] || undefined,
);
if (!rate.success) {
  refuse('SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1');
}

// The DSN is operator configuration (S4). It's never logged.
const dsn = Dsn.safeParse(process.env['SENTRY_DSN']);
if (!dsn.success) {
  refuse('SENTRY_DSN is not a valid DSN');
}
// Never start SDK integrations on a disposable preview, even with a stray DSN.
if (process.env['TACTUS_ENV'] !== 'preview' && dsn.data !== '') {
  try {
    Sentry.init(
      sentryOptions({
        dsn: dsn.data,
        environment: process.env['TACTUS_ENV'] ?? 'local',
        release: process.env['TACTUS_RELEASE'] ?? 'unknown',
        tracesSampleRate: rate.data,
        policy,
      }),
    );
  } catch {
    // SDK setup errors can include the entire proxy URL, including credentials.
    refuse('Sentry initialization failed');
  }
}

installFatalHandlers(logger());

/** Report only fixed worker diagnostics, never a job payload or database connection error. */
export function reportWorkerFailure<M extends string>(
  message: Message<M>,
  jobId?: string,
): void {
  try {
    if (Sentry.isInitialized()) {
      Sentry.captureMessage(message, {
        level: 'error',
        tags: { component: 'worker', jobId },
      });
    }
  } catch {
    // Reporting must not affect retries or shutdown.
  }
}

/**
 * Called after runWorker has finished and set process.exitCode. Even a successful
 * flush can leave a response socket open. Let Node exit naturally when possible,
 * but cap the remaining lifetime without changing the worker's exit code.
 */
export async function flushWorkerReports(): Promise<void> {
  if (!Sentry.isInitialized()) return;
  const timeout = 2000;
  const deadline = setTimeout(() => process.exit(), timeout);
  try {
    await Sentry.flush(timeout);
  } catch {
    // Reporting is best-effort.
  } finally {
    deadline.unref();
  }
}
