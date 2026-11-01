import { z } from 'zod';
import { assertPayloadShape } from './payload.ts';

/** `<entity>.<past_participle>` in lower snake case, such as `production.created`. */
export const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
export const MAX_EVENT_TYPE_LENGTH = 64;

/** Where a write came from (ADR-022, amended by C3). */
export const EVENT_SOURCES = [
  'admin',
  'self',
  'rsvp',
  'form',
  'automation',
  'import',
  'system',
] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export type EventSchema<
  T extends string,
  S extends z.ZodRawShape,
> = z.ZodObject<{ type: z.ZodLiteral<T> } & S>;

export interface EventDefinition<
  T extends string = string,
  S extends z.ZodRawShape = z.ZodRawShape,
> {
  readonly type: T;
  /** Parses a whole event, `type` included. Unknown keys are stripped. */
  readonly schema: EventSchema<T, S>;
}

/** The event a definition describes. */
export type EventOf<D> =
  D extends EventDefinition<infer T, infer S>
    ? z.infer<EventSchema<T, S>>
    : never;

/**
 * Defines a domain event. Throws, at definition time, on a type name that isn't
 * `<entity>.<past_participle>` or a payload that could carry anything but `directory` data
 * (`assertPayloadShape()`). Payloads may only gain optional fields; a breaking change gets a new
 * type name.
 */
export function defineEvent<T extends string, S extends z.ZodRawShape>(
  type: T,
  shape: S,
): EventDefinition<T, S> {
  if (type.length > MAX_EVENT_TYPE_LENGTH || !EVENT_TYPE_PATTERN.test(type)) {
    throw new TypeError(
      'event type must be <entity>.<past_participle> in lower snake case, at most 64 characters',
    );
  }
  if ('type' in shape) {
    throw new TypeError('event payload must not declare a type field');
  }
  assertPayloadShape(shape);
  const schema = z.object({ type: z.literal(type), ...shape }) as EventSchema<
    T,
    S
  >;
  return { type, schema };
}

/**
 * The schema of a union of events, discriminated on `type`. Product code uses
 * `domainEventSchema`; tests build synthetic unions with this.
 */
export function eventSchemaOf<const D extends readonly EventDefinition[]>(
  definitions: D,
): z.ZodType<EventOf<D[number]>> {
  const [first, ...rest] = definitions.map((d) => d.schema);
  const schema =
    first === undefined
      ? z.never()
      : rest.length === 0
        ? first
        : z.discriminatedUnion('type', [first, ...rest]);
  return schema as unknown as z.ZodType<EventOf<D[number]>>;
}
