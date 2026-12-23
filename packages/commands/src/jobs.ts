// Jobs (#114, ADR-005, C4): task definitions and `tx.enqueue()`. Running jobs is jobs/ (#156).
import { Temporal } from '@tactus/clock';
import { encodeInstant, SESSION_SETTINGS, type Actor } from '@tactus/db';
import { assertPayloadShape, type EventSource } from '@tactus/domain';
import { z } from 'zod';
import type { CommandTx } from './define.ts';
import { CommandMisuseError } from './errors.ts';
import { extensions } from './internal.ts';

/** `<area>.<name>`, dot-separated lower snake case, such as `audience.refresh_org`. */
export const TASK_NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
export const MAX_TASK_NAME_LENGTH = 128;

const TASK = Symbol.for('tactus.task');

/** A job type: its graphile-worker task identifier and its payload schema. */
export interface TaskDefinition<
  N extends string = string,
  S extends z.ZodRawShape = z.ZodRawShape,
> {
  readonly [TASK]: true;
  readonly name: N;
  /** Parses the payload. Unknown keys are stripped. */
  readonly schema: z.ZodObject<S>;
}

/** What a caller passes to `tx.enqueue()` for `task`. */
export type TaskPayload<T> =
  T extends TaskDefinition<string, infer S> ? z.input<z.ZodObject<S>> : never;

/**
 * Defines a job type. Its payload follows the same rule as events (`assertPayloadShape()`, C2),
 * because graphile-worker's tables have no RLS or audit trail. Throws a `TypeError` at definition
 * time on a malformed name or a payload that could carry anything but `directory` data.
 */
export function defineTask<N extends string, S extends z.ZodRawShape>(
  name: N,
  shape: S,
): TaskDefinition<N, S> {
  if (name.length > MAX_TASK_NAME_LENGTH || !TASK_NAME_PATTERN.test(name)) {
    throw new TypeError(
      'task name must be <area>.<name> in dot-separated lower snake case, at most 128 characters',
    );
  }
  assertPayloadShape(shape);
  return { [TASK]: true, name, schema: z.object(shape) };
}

export function isTaskDefinition(value: unknown): value is TaskDefinition {
  return typeof value === 'object' && value !== null && TASK in value;
}

export interface EnqueueOptions {
  /** Default: the command's instant. */
  runAt?: Temporal.Instant;
  /** At most 512 printable ASCII characters. */
  jobKey?: string;
  /** Default: `replace`. */
  jobKeyMode?: 'replace' | 'preserve_run_at' | 'unsafe_dedupe';
  /** At most 128 printable ASCII characters. Keep the set of names small (graphile-worker's advice). */
  queueName?: string;
  /** 1..32767; default 25. */
  maxAttempts?: number;
  /** -32768..32767; default 0. Lower runs first. */
  priority?: number;
}

/** What's stored as graphile-worker's payload. #156 restores the command context from it. */
export interface JobEnvelope<P> {
  /** The tenant the job was enqueued in: the command's org, or `forOrg()`'s; `null` for none. */
  orgId: string | null;
  actor: Actor;
  requestId: string;
  source: EventSource;
  payload: P;
}

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const JOB_KEY_MODES: readonly unknown[] = [
  'replace',
  'preserve_run_at',
  'unsafe_dedupe',
];

const printable = (value: unknown, max: number) =>
  typeof value === 'string' &&
  value.length <= max &&
  PRINTABLE_ASCII.test(value);
const int2 = (value: unknown, min: number) =>
  Number.isInteger(value) &&
  (value as number) >= min &&
  (value as number) <= 32767;

function validOptions(options: EnqueueOptions): boolean {
  const { runAt, jobKey, jobKeyMode, queueName, maxAttempts, priority } =
    options;
  return (
    (runAt === undefined || runAt instanceof Temporal.Instant) &&
    (jobKey === undefined || printable(jobKey, 512)) &&
    (jobKeyMode === undefined || JOB_KEY_MODES.includes(jobKeyMode)) &&
    (queueName === undefined || printable(queueName, 128)) &&
    (maxAttempts === undefined || int2(maxAttempts, 1)) &&
    (priority === undefined || int2(priority, -32768))
  );
}

/** Only the actor's own fields, so nothing else on the object reaches the queue. */
function envelopeActor(actor: Actor): Actor {
  switch (actor.kind) {
    case 'anonymous':
      return { kind: actor.kind };
    case 'system':
      return { kind: actor.kind, purpose: actor.purpose };
    default:
      return { kind: actor.kind, id: actor.id };
  }
}

// `tx.enqueue()`: one job, in the command's transaction, through `tactus_enqueue_job()`.
extensions.txOperations.push((_tx, client, ctx): Partial<CommandTx> => ({
  async enqueue(task, payload, options = {}) {
    const parsed = task.schema.safeParse(payload);
    if (!parsed.success) throw new CommandMisuseError('invalid_job_payload');
    if (!validOptions(options)) {
      throw new CommandMisuseError('invalid_enqueue_options');
    }
    // The current tenant, so a job enqueued inside `forOrg()` carries that org.
    const { rows } = await client.query<{ org_id: string | null }>(
      `select nullif(current_setting($1, true), '') as org_id`,
      [SESSION_SETTINGS.orgId],
    );
    const envelope: JobEnvelope<unknown> = {
      orgId: rows[0]?.org_id ?? null,
      actor: envelopeActor(ctx.actor),
      requestId: ctx.requestId,
      source: ctx.source,
      payload: parsed.data,
    };
    await client.query(
      `select public.tactus_enqueue_job($1, $2::jsonb, $3::timestamptz, $4, $5, $6, $7::int2, $8::int2)`,
      [
        task.name,
        JSON.stringify(envelope),
        options.runAt === undefined ? null : encodeInstant(options.runAt),
        options.jobKey ?? null,
        options.jobKeyMode ?? null,
        options.queueName ?? null,
        options.maxAttempts ?? null,
        options.priority ?? null,
      ],
    );
  },
}));
