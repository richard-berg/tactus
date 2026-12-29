// `@tactus/commands/jobs`: turns handlers and crons into graphile-worker's task list (#156,
// ADR-005). In apps/api, only the worker may import it: what it runs, it runs as a system actor.
import { timeContext, Temporal, type Clock } from '@tactus/clock';
import { SYSTEM_PURPOSE_PATTERN, uuidv7, WORKER_SCHEMA } from '@tactus/db';
import { deliverEmailTask, EVENT_SOURCES } from '@tactus/domain';
import { canReceiveReport } from '@tactus/notify';
import { graphileLogFactory, type Logger } from '@tactus/observability';
import {
  Logger as GraphileLogger,
  type JobHelpers,
  type TaskList,
} from 'graphile-worker';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  CommandForbidden,
  CommandMisuseError,
  CommandRejected,
} from '../errors.ts';
import { orgTickTask } from '../notify/tick.ts';
import type { NotificationSender } from '../notify/delivery.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import { systemActor } from '../system.ts';
import {
  jobRegistryProblems,
  parsedCronItems,
  type CronHandler,
  type JobContext,
  type TaskHandler,
} from './define.ts';

/** graphile-worker asserts it has a task to look for, so a worker with none gets this one. */
const IDLE_TASK = 'tactus.idle';

/** graphile-worker's logger, writing to `log` without graphile's message text or metadata. */
export function createGraphileLogger(
  log: Logger,
  onCronError?: () => void,
): GraphileLogger {
  const factory = graphileLogFactory(log);
  return new GraphileLogger((scope) => {
    const write = factory(scope);
    return (level, message) => {
      write(level);
      // Graphile 0.18 retries cron without an error event or a distinct log scope.
      // Match only its fixed prefix. The rest may contain raw database errors.
      if (
        level === 'error' &&
        message.startsWith('Cron hit an error; restarting in ')
      ) {
        onCronError?.();
      }
    };
  });
}

const envelopeSchema = z.object({
  orgId: z.uuid().nullable(),
  actor: z.discriminatedUnion('kind', [
    z.object({
      kind: z.enum(['person', 'service_account', 'credential']),
      id: z.uuid(),
    }),
    z.object({ kind: z.literal('anonymous') }),
    z.object({
      kind: z.literal('system'),
      purpose: z.string().regex(SYSTEM_PURPOSE_PATTERN),
    }),
  ]),
  requestId: z.uuid().lowercase(),
  source: z.enum(EVENT_SOURCES).default('automation'),
  payload: z.unknown(),
});

const cronSchema = z.object({
  _cron: z.object({
    ts: z.iso.datetime().transform((ts) => Temporal.Instant.from(ts)),
    backfilled: z.boolean(),
  }),
});

export interface JobRunnerOptions {
  reports?: NonNullable<JobContext['reports']>;
  notifyConfig?: NonNullable<JobContext['notifyConfig']>;
  sendNotification?: NotificationSender;
  /** A `tactus_app` pool, for the commands jobs run. */
  pool: Pool;
  clock: Clock;
  log: Logger;
  taskHandlers: readonly TaskHandler[];
  cronHandlers: readonly CronHandler[];
  onCronError?: () => void;
  /** For tests: the event schema commands emit under, instead of the product's. */
  events?: z.ZodType<{ type: string }>;
}

/** The context a job's envelope, or its cron schedule, gives it. */
type Origin = Pick<JobContext, 'orgId' | 'requestId' | 'source' | 'initiator'>;

/** A job that parsed: its context, and the call into its handler. */
interface Parsed {
  origin: Origin;
  invoke(job: JobContext): Promise<void>;
}

/**
 * The graphile-worker options that run `taskHandlers` and `cronHandlers`. A payload that fails to
 * parse is logged and completes, since a retry can't fix it. A handler that throws is logged
 * without its message, stack, or payload, and an error with a fixed message is thrown in its place,
 * so graphile-worker retries the job and stores nothing of the original. Throws a
 * `TypeError` if the handlers and crons clash (`jobRegistryProblems()`).
 */
export function createJobRunner(options: JobRunnerOptions) {
  const { pool, clock, log, taskHandlers, cronHandlers, events } = options;
  const tasks = [...new Set(taskHandlers.map(({ task }) => task))];
  const problems = jobRegistryProblems({ tasks, taskHandlers, cronHandlers });
  if (problems.length > 0) {
    throw Object.assign(new TypeError('the job registry is inconsistent'), {
      problems,
    });
  }

  function context(
    task: string,
    helpers: JobHelpers,
    origin: Origin,
  ): JobContext {
    const { id: jobId, attempts, max_attempts } = helpers.job;
    const { orgId, requestId, source } = origin;
    const read: NonNullable<JobContext['read']> = (instant, fn) => {
      if (!orgId) throw new CommandMisuseError('scope_needs_org');
      const ctx = {
        ...timeContext(clock, { instant }),
        orgId,
        requestId,
        actor: systemActor(`job.${task}`),
      };
      return withReadTransaction(pool, ctx, (tx) => fn(tx, ctx));
    };
    return {
      ...origin,
      ...(options.reports && { reports: options.reports }),
      ...(options.notifyConfig && { notifyConfig: options.notifyConfig }),
      ...(task === orgTickTask.name && { read }),
      task,
      jobId,
      attempt: attempts,
      maxAttempts: max_attempts,
      clock,
      log: log.child({ task, jobId, requestId }),
      async run(command, input, runOptions) {
        const target = runOptions?.orgId ?? orgId;
        if (orgId !== null && target !== orgId) {
          throw new CommandMisuseError('job_org_mismatch');
        }
        return runCommand(
          pool,
          {
            ...timeContext(clock, null),
            requestId,
            actor: systemActor(`job.${task}`),
            orgId: command.scope === 'platform' ? null : target,
            source: runOptions?.source ?? source,
          },
          command,
          input,
          {
            ...(events && { events }),
            ...(options.reports && { reports: options.reports }),
            ...(task === deliverEmailTask.name && {
              job: {
                attempt: attempts,
                // Keep the command's timestamp frozen, including during a lock wait.
                // Only the authorization check needs the wall clock after that wait.
                async checkReportAccess(tx, schedule, subject, orgPersonId) {
                  if (!options.reports) return false;
                  return canReceiveReport(
                    tx,
                    options.reports,
                    schedule,
                    subject,
                    orgPersonId,
                    clock.now(),
                  );
                },
                ...(options.sendNotification && {
                  sendNotification: options.sendNotification,
                }),
              },
            }),
          },
        );
      },
    };
  }

  const wrap =
    (task: string, parse: (payload: unknown) => Parsed | undefined) =>
    async (payload: unknown, helpers: JobHelpers): Promise<void> => {
      const { id: jobId, attempts: attempt } = helpers.job;
      let requestId: string | undefined;
      try {
        const parsed = parse(payload);
        if (!parsed) {
          log.warn(
            { task, jobId, reason: 'invalid_payload' },
            'job payload is invalid',
          );
          return;
        }
        ({ requestId } = parsed.origin);
        await parsed.invoke(context(task, helpers, parsed.origin));
      } catch (error) {
        const failure = {
          errorName: error instanceof Error ? error.name : typeof error,
          ...(error instanceof CommandRejected ||
          error instanceof CommandForbidden ||
          error instanceof CommandMisuseError
            ? { code: error.code }
            : {}),
        };
        log.error(
          { task, jobId, requestId, attempt, ...failure },
          'job failed',
        );
        // Never the error itself, or as a cause: graphile-worker stores the message in last_error,
        // which has no RLS or audit trail, and a failed query's message quotes its bound values.
        throw Object.assign(new Error('job failed'), failure);
      }
    };

  const taskList: TaskList = {};
  for (const entry of taskHandlers) {
    const { task } = entry;
    taskList[task.name] = wrap(task.name, (raw) => {
      const envelope = envelopeSchema.safeParse(raw);
      if (!envelope.success) return undefined;
      const { payload, actor, ...origin } = envelope.data;
      const parsed = task.schema.safeParse(payload);
      if (!parsed.success) return undefined;
      return {
        origin: { ...origin, initiator: actor },
        invoke: (job) => entry.handler(parsed.data, job),
      };
    });
  }
  for (const cron of cronHandlers) {
    taskList[cron.name] = wrap(cron.name, (raw) => {
      const parsed = cronSchema.safeParse(raw);
      if (!parsed.success) return undefined;
      const { ts: firesAt, backfilled } = parsed.data._cron;
      return {
        origin: {
          orgId: null,
          requestId: uuidv7(clock),
          source: 'system',
          initiator: systemActor(`job.${cron.name}`),
        },
        invoke: (job) => cron.handler({ firesAt, backfilled }, job),
      };
    });
  }
  if (Object.keys(taskList).length === 0) {
    taskList[IDLE_TASK] = () => Promise.resolve();
  }

  return {
    /** For `run()` and `runOnce()`, with the queue's pool. */
    options: {
      // Pinned, so GRAPHILE_WORKER_SCHEMA can't move it.
      schema: WORKER_SCHEMA,
      taskList,
      logger: createGraphileLogger(log, options.onCronError),
      // Batched, even with no delay, because a stop awaits its batches. Without batching nothing
      // awaits the write that completes or fails a job, and closing the pool can drop it.
      preset: {
        worker: { completeJobBatchDelay: 0, failJobBatchDelay: 0 },
      },
    },
    parsedCronItems: parsedCronItems(cronHandlers),
  };
}
