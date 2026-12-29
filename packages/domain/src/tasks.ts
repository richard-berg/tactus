import { z } from 'zod';
import { assertPayloadShape } from './events/payload.ts';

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
