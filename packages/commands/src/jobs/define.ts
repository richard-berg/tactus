// Task handlers and cron items (#156, ADR-005): what runs a job. graphile-worker is loaded only by
// runner.ts, so defining a handler doesn't load it.
import { Temporal, type Clock } from '@tactus/clock';
import { isSystemPurpose, type Actor, type DbExecutor } from '@tactus/db';
import type {
  NotifyConfig,
  PlanContext,
  ReportKindRegistry,
} from '@tactus/notify';
import type { EventSource } from '@tactus/domain';
import type { Logger } from '@tactus/observability';
import { parseCronItems } from 'graphile-worker';
import type { z } from 'zod';
import type { CommandDefinition } from '../define.ts';
import { TASK_NAME_PATTERN, type TaskDefinition } from '../jobs.ts';

export interface JobContext {
  readonly reports?: ReportKindRegistry;
  readonly notifyConfig?: NotifyConfig;
  /** Only notify.org_tick receives a pinned, read-only transaction in its own org. */
  readonly read?: <T>(
    instant: Temporal.Instant,
    fn: (tx: DbExecutor, ctx: PlanContext) => Promise<T>,
  ) => Promise<T>;
  /** The task name. */
  readonly task: string;
  readonly jobId: string;
  /** 1-based. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** From the `JobEnvelope`; `null` for a cron job. */
  readonly orgId: string | null;
  /** The envelope's, so a job's audit rows link to the request that caused it. */
  readonly requestId: string;
  /** The envelope's, defaulting to `automation`; `system` for a cron job. */
  readonly source: EventSource;
  /** The envelope's actor. Recorded, never used for authorization. */
  readonly initiator: Actor;
  /** The worker's injected clock. */
  readonly clock: Clock;
  /** Bound to `{ task, jobId, requestId }`. */
  readonly log: Logger;
  /**
   * `runCommand()` as `systemActor('job.' + task)`, with this job's org, request ID, and source
   * (or `options.source`).
   * The command must list that purpose in `system`. A job without an org names one per call, to fan
   * out; a job with one can't name another. A platform command runs with no org.
   */
  run<I, O>(
    command: CommandDefinition<string, I, O>,
    input: I,
    options?: { orgId?: string; source?: EventSource },
  ): Promise<O>;
}

export interface TaskHandler {
  readonly task: TaskDefinition;
  /** `payload` has passed `task.schema`. A method, so a handler of a specific payload fits. */
  handler(payload: Record<string, unknown>, job: JobContext): Promise<void>;
}

/** The handler of `task`. Add it to `taskHandlers` in `registry.ts`; a structure test checks. */
export function defineTaskHandler<S extends z.ZodRawShape>(
  task: TaskDefinition<string, S>,
  handler: (
    payload: z.output<z.ZodObject<S>>,
    job: JobContext,
  ) => Promise<void>,
): TaskHandler {
  return { task, handler };
}

const CRON = Symbol.for('tactus.cron');

export interface CronHandler {
  readonly [CRON]: true;
  /** Also the task name. */
  readonly name: string;
  /** graphile-worker crontab syntax, in UTC. */
  readonly pattern: string;
  readonly backfillPeriodMs: number;
  handler(
    args: { firesAt: Temporal.Instant; backfilled: boolean },
    job: JobContext,
  ): Promise<void>;
}

/** graphile-worker's parsed form of a cron. Throws on a pattern it can't parse. */
export function parsedCronItems(crons: readonly CronHandler[]) {
  return parseCronItems(
    crons.map(({ name, pattern, backfillPeriodMs }) => ({
      task: name,
      match: pattern,
      options: { backfillPeriod: backfillPeriodMs },
    })),
  );
}

/**
 * A cron item. Its handler gets the instant it was scheduled for. Add it to `cronHandlers` in
 * `registry.ts`. Throws on a name that isn't a task name, or a pattern that doesn't parse.
 */
export function defineCron(def: {
  name: string;
  pattern: string;
  handler: CronHandler['handler'];
  /** How far back a restarted worker schedules missed runs. Default 0: not at all. */
  backfillPeriodMs?: number;
}): CronHandler {
  if (!TASK_NAME_PATTERN.test(def.name)) {
    throw new TypeError(
      'cron name must be <area>.<name> in dot-separated lower snake case',
    );
  }
  const cron: CronHandler = {
    [CRON]: true,
    name: def.name,
    pattern: def.pattern,
    handler: def.handler,
    backfillPeriodMs: def.backfillPeriodMs ?? 0,
  };
  parsedCronItems([cron]);
  return cron;
}

export function isCronHandler(value: unknown): value is CronHandler {
  return typeof value === 'object' && value !== null && CRON in value;
}

/** The names that appear more than once. */
function repeated(names: readonly string[]): string[] {
  return [...new Set(names.filter((name, i) => names.indexOf(name) !== i))];
}

/**
 * What's wrong with a set of tasks, handlers, and crons; empty means nothing is. A task needs
 * exactly one handler, names must be unique across tasks and crons, and `job.<name>` must be a
 * system purpose, so a name is at most 60 characters.
 */
export function jobRegistryProblems({
  tasks,
  taskHandlers,
  cronHandlers,
}: {
  tasks: readonly TaskDefinition[];
  taskHandlers: readonly TaskHandler[];
  cronHandlers: readonly CronHandler[];
}): string[] {
  const taskNames = tasks.map((task) => task.name);
  const handled = taskHandlers.map(({ task }) => task.name);
  const cronNames = cronHandlers.map((cron) => cron.name);
  const problems = (names: readonly string[], problem: string) =>
    names.map((name) => `${name}: ${problem}`);
  return [
    ...problems(repeated(taskNames), 'defined more than once'),
    ...problems(repeated(handled), 'more than one handler'),
    ...problems(repeated(cronNames), 'more than one cron'),
    ...problems(
      taskNames.filter((name) => !handled.includes(name)),
      'no handler',
    ),
    ...problems(
      taskHandlers
        .filter(({ task }) => !tasks.includes(task))
        .map(({ task }) => task.name),
      'handler for a task that is not defined',
    ),
    ...problems(
      cronNames.filter((name) => handled.includes(name)),
      'a task and a cron share the name',
    ),
    ...problems(
      [...new Set([...handled, ...cronNames])].filter(
        (name) => !isSystemPurpose(`job.${name}`),
      ),
      'job.<name> is not a valid system purpose',
    ),
  ];
}
