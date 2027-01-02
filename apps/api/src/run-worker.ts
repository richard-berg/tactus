// The worker process (#156, ADR-005): graphile-worker's queue as tactus_worker, and jobs' commands
// as tactus_app. The environment is checked here; worker.ts supplies the clock, logger, and jobs.
import { EventEmitter } from 'node:events';
import type { Clock } from '@tactus/clock';
import type {
  CronHandler,
  TaskHandler,
  NotificationSender,
} from '@tactus/commands';
import { createJobRunner } from '@tactus/commands/jobs';
import type { NotifyConfig, ReportKindRegistry } from '@tactus/notify';
import { checkRolePosture, type RoleKey } from '@tactus/db';
import {
  defaultImportRegistration,
  importFlagsFromEnv,
  importSchemaRegistry,
} from '@tactus/import/api';
import type { Logger, Message } from '@tactus/observability';
import { run, runOnce, type WorkerEvents } from 'graphile-worker';
import { Pool } from 'pg';
import { z } from 'zod';
import {
  authBootstrapCron,
  authBootstrapCronName,
  parseBootstrapEmails,
} from './jobs/auth-bootstrap.ts';
import { createWorkerActivation } from './jobs/activation.ts';
import {
  createWakeController,
  type WakeSources,
} from './jobs/wake-controller.ts';
import { deadJobsCron, deadJobsCronName } from './jobs/dead-jobs.ts';

const DatabaseUrl = z.string().regex(/^postgres(ql)?:\/\/./);
const ImportMode = z.enum(['off', 'local']).default('off');
const Concurrency = z
  .string()
  .regex(/^[0-9]+$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(32))
  .default(5);

interface WorkerOptions {
  reports?: ReportKindRegistry;
  notifyConfig?: NotifyConfig;
  sendNotification?: NotificationSender;
  env: Readonly<Record<string, string | undefined>>;
  /** The command line after the script: nothing, or `--once`. */
  args: readonly string[];
  clock: Clock;
  log: Logger;
  reportFailure?: <M extends string>(
    message: Message<M>,
    jobId?: string,
  ) => void;
  /** `process`, for `SIGTERM` and `SIGINT`. */
  signals: Pick<EventEmitter, 'once' | 'off'>;
  taskHandlers: readonly TaskHandler[];
  cronHandlers: readonly CronHandler[];
}

// The admission check needs the runner's exact registrations before it can
// open any pools. Bind the handlers only after checking the database roles.
function builtInCrons(emails: readonly string[]) {
  const crons: {
    name: string;
    bind(deps: { queue: Pool; app: Pool; log: Logger }): CronHandler;
  }[] = [
    {
      name: deadJobsCronName,
      bind: ({ queue, log }) => deadJobsCron(queue, log),
    },
  ];
  if (emails.length)
    crons.push({
      name: authBootstrapCronName,
      bind: ({ app }) => authBootstrapCron(emails, app),
    });
  return crons;
}

/**
 * In-process adapter for isolated local imports. No CLI or service enables
 * this automatically. Keep the normal role checks and Graphile claim path.
 * An activation drains all eligible work and schedules no additional crons.
 */
export function createLocalWorkerActivation(
  options: Omit<WorkerOptions, 'args' | 'sendNotification'>,
) {
  const local: WorkerOptions = {
    env: { ...options.env },
    args: ['--once'],
    clock: options.clock,
    log: options.log,
    signals: options.signals,
    taskHandlers: [...options.taskHandlers],
    cronHandlers: [...options.cronHandlers],
    ...(options.reports && { reports: options.reports }),
    ...(options.notifyConfig && { notifyConfig: options.notifyConfig }),
    ...(options.reportFailure && { reportFailure: options.reportFailure }),
  };
  const settings = parseSettings(local);
  if (
    'problem' in settings ||
    settings.importMode !== 'local' ||
    local.env.TACTUS_ENV !== 'local'
  )
    throw new TypeError('local worker activation requires local imports');
  const { tasks } = importSchemaRegistry(
    defaultImportRegistration(settings.importFlags),
  );
  return createWorkerActivation({
    clock: local.clock,
    taskHandlers: [
      ...local.taskHandlers,
      ...Object.values(tasks).map((task) => ({ task })),
    ],
    cronHandlers: [...local.cronHandlers, ...builtInCrons(settings.emails)],
    async drain() {
      if ((await executeWorker(local, 'activation')) !== 0)
        throw new Error('local worker failed');
    },
  });
}

/** Bind the controller to the same local environment, registry and clock. */
export function createLocalWorkerController(
  options: Omit<WorkerOptions, 'args' | 'sendNotification'>,
  sources: WakeSources,
) {
  return createWakeController(
    options.clock,
    createLocalWorkerActivation(options),
    sources,
  );
}

/** The settings, or the literal message for the first bad one. */
export function parseSettings({
  env,
  args,
}: Pick<WorkerOptions, 'env' | 'args'>) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--once')) {
    return { problem: 'the only argument is --once' } as const;
  }
  const queueUrl = DatabaseUrl.safeParse(env['DATABASE_URL_WORKER']);
  if (!queueUrl.success) {
    return {
      problem: 'DATABASE_URL_WORKER must be a postgres:// connection string',
    } as const;
  }
  const appUrl = DatabaseUrl.safeParse(env['DATABASE_URL']);
  if (!appUrl.success) {
    return {
      problem: 'DATABASE_URL must be a postgres:// connection string',
    } as const;
  }
  const concurrency = Concurrency.safeParse(env['TACTUS_WORKER_CONCURRENCY']);
  if (!concurrency.success) {
    return {
      problem: 'TACTUS_WORKER_CONCURRENCY must be an integer from 1 to 32',
    } as const;
  }
  const emails = parseBootstrapEmails(env['TACTUS_BOOTSTRAP_EMAILS']);
  if (!emails)
    return {
      problem: 'TACTUS_BOOTSTRAP_EMAILS contains an invalid entry',
    } as const;
  const importMode = ImportMode.safeParse(env['TACTUS_IMPORT_WORKER']);
  if (!importMode.success)
    return { problem: 'TACTUS_IMPORT_WORKER must be off or local' } as const;
  let importFlags;
  try {
    importFlags = importFlagsFromEnv(env);
  } catch {
    return {
      problem: 'TACTUS_MONDAY_IMPORT_ORGS contains an invalid entry',
    } as const;
  }
  return {
    emails,
    importMode: importMode.data,
    importFlags,
    once: args.length === 1,
    queueUrl: queueUrl.data,
    appUrl: appUrl.data,
    concurrency: concurrency.data,
  };
}

/** An error's name and code, never its message: database errors can quote values. */
function errorFields(error: unknown) {
  const code: unknown =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    ...(typeof code === 'string' ? { code } : {}),
  };
}

function openPool(
  connectionString: string,
  max: number,
  failed: (error: Error) => void,
): Pool {
  const pool = new Pool({ connectionString, max });
  // pg-pool forwards idle clients' errors. Handle the pool event without reporting twice.
  pool.on('error', () => undefined);
  pool.on('connect', (client) => client.on('error', failed));
  return pool;
}

async function postureProblems(pool: Pool, role: RoleKey) {
  const client = await pool.connect();
  try {
    return await checkRolePosture(client, role);
  } finally {
    client.release();
  }
}

function listenForShutdown(signals: WorkerOptions['signals'], log: Logger) {
  const controller = new AbortController();
  const stop = () => {
    log.info('shutting down');
    controller.abort();
  };
  signals.once('SIGTERM', stop);
  signals.once('SIGINT', stop);
  return {
    signal: controller.signal,
    [Symbol.dispose]() {
      signals.off('SIGTERM', stop);
      signals.off('SIGINT', stop);
    },
  };
}

/**
 * Runs the worker until it's signalled, or with `--once`, until no job is due. Returns the exit
 * code. On `SIGTERM` or `SIGINT`, running jobs finish and no other starts. `--once` schedules no
 * cron items: graphile-worker does that only in a long-running worker.
 */
export function runWorker(options: WorkerOptions): Promise<number> {
  return executeWorker(options, 'cli');
}

async function executeWorker(
  options: WorkerOptions,
  caller: 'activation' | 'cli',
): Promise<number> {
  const { clock, log, signals, taskHandlers, cronHandlers } = options;
  const queueFailure = { claim: false, result: false };
  function fail<M extends string>(
    message: Message<M>,
    fields: Record<string, unknown> = {},
  ): number {
    log.fatal(fields, message);
    // A failed result write can itself stop the runner. Don't report that stop again.
    if (!queueFailure.result) options.reportFailure?.(message);
    return 1;
  }
  const settings = parseSettings(options);
  if ('problem' in settings) {
    return fail(settings.problem);
  }
  // Local import preparation can yield before the first pool opens.
  using shutdown = listenForShutdown(signals, log);
  const { signal } = shutdown;
  const stopping = () => signal.aborted;
  let imports;
  if (settings.importMode === 'local') {
    try {
      // Keep connectors and storage clients out of the default worker.
      const env = { ...options.env };
      const { prepareLocalImports } = await import('./jobs/imports.ts');
      imports = await prepareLocalImports(env, settings.importFlags);
    } catch {
      return fail('invalid local import worker configuration');
    }
  }
  if (stopping()) return 0;
  const { once, concurrency } = settings;

  const whenStopped = (stop: () => Promise<unknown>) => {
    // A second stop rejects; the first one's outcome is what counts.
    const act = () => void stop().catch(() => undefined);
    if (stopping()) act();
    else signal.addEventListener('abort', act, { once: true });
  };

  const connectionErrors = new WeakSet<Error>();
  const connectionFailed = (error: Error) => {
    connectionErrors.add(error);
    log.error(errorFields(error), 'a database connection failed');
    options.reportFailure?.('a database connection failed');
  };

  // graphile-worker holds one more connection to listen, and completes jobs on another.
  const queue = openPool(settings.queueUrl, concurrency + 2, connectionFailed);
  const app = openPool(settings.appUrl, concurrency, connectionFailed);
  try {
    const problems = [
      ...(await postureProblems(queue, 'worker')),
      ...(await postureProblems(app, 'app')),
    ];
    if (problems.length > 0) {
      return fail('the database role posture check failed', { problems });
    }
    if (stopping()) return 0;
    const jobs = createJobRunner({
      ...(options.reports && { reports: options.reports }),
      ...(options.notifyConfig && { notifyConfig: options.notifyConfig }),
      pool: app,
      ...(options.sendNotification && {
        sendNotification: options.sendNotification,
      }),
      clock,
      log,
      taskHandlers: [
        ...taskHandlers,
        ...(imports?.({ pool: app, clock, logger: log }) ?? []),
      ],
      cronHandlers: [
        ...cronHandlers,
        ...builtInCrons(settings.emails).map((cron) =>
          cron.bind({ queue, app, log }),
        ),
      ],
      onCronError: () =>
        options.reportFailure?.('failed to schedule cron jobs'),
    });
    const events: WorkerEvents = new EventEmitter();
    let shuttingDown = false;
    events.on('pool:gracefulShutdown', () => {
      shuttingDown = true;
    });
    // Report the original event. During shutdown Graphile omits failed writes
    // from the result, even though a job may still be locked in the queue.
    const resultFailed = () => {
      queueFailure.result = true;
      const message = 'failed to record a job result';
      log.error(message);
      options.reportFailure?.(message);
    };
    events.on('pool:fatalError', resultFailed);
    events.on('worker:fatalError', ({ worker }) => {
      // Graphile also rejects and traces synchronous failures after a task.
      void worker.release(true);
      resultFailed();
    });
    events.on('job:error', ({ job }) => {
      options.reportFailure?.('job failed', job.id);
    });
    // A long-running worker retries these failures without rejecting the runner's promise.
    events.on('worker:getJob:error', ({ worker }) => {
      queueFailure.claim = true;
      // Unless it will retry, Graphile 0.18 rejects this idle worker after the event
      // and prints the raw error via console.trace. Resolve it before that rejection.
      if (once || shuttingDown) void worker.release(true);
      const message = 'failed to acquire a job';
      log.error(message);
      options.reportFailure?.(message);
    });
    events.on('pool:listen:error', ({ error }) => {
      // Graphile also forwards the LISTEN client's own error event.
      if (error instanceof Error && connectionErrors.has(error)) return;
      options.reportFailure?.('failed to listen for jobs');
    });
    events.on('resetLocked:failure', () => {
      options.reportFailure?.('failed to reset stale job locks');
    });
    const shared = {
      events,
      ...jobs.options,
      pgPool: queue,
      concurrency,
      noHandleSignals: true,
    };
    // graphile-worker checks the queue's schema here, and fails as tactus_worker can't migrate it.
    if (once) {
      // runOnce() has no stop(), so take its pool from the event.
      events.on('pool:create', ({ workerPool }) => {
        queueMicrotask(() => {
          whenStopped(async () => workerPool.gracefulShutdown());
        });
      });
      await runOnce(shared);
      // Graphile may resolve despite a failed claim or result write. Keep
      // CLI reporting semantics, but never acknowledge an uncertain drain.
      return caller === 'activation' &&
        (queueFailure.claim || queueFailure.result)
        ? 1
        : 0;
    }
    const running = await run({
      ...shared,
      parsedCronItems: jobs.parsedCronItems,
    });
    let stopped: Promise<void> | undefined;
    whenStopped(() => (stopped = running.stop()));
    log.info('the worker is running');
    await running.promise;
    await stopped;
    if (!stopping()) {
      return fail('the worker stopped on its own');
    }
    return 0;
  } catch (error) {
    return fail('the worker failed', errorFields(error));
  } finally {
    await Promise.all([queue.end(), app.end()]);
  }
}
