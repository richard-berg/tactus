import { evaluationEvents } from './evaluation.ts';
import { z } from 'zod';
import { importEvents } from './import.ts';
import { audienceEvents } from './audience.ts';
import { attendancePolicyEvents } from './attendance-policy.ts';
import { attendanceEvents } from './attendance.ts';
import { auditionEvents } from './auditions.ts';
import { customFieldEvents } from './custom-fields.ts';
import { leaveEvents } from './leave.ts';
import { notificationEvents } from './notifications.ts';
import {
  EVENT_SOURCES,
  eventSchemaOf,
  type EventDefinition,
  type EventOf,
} from './define.ts';
import { peopleEvents } from './people.ts';
import { reportEvents } from './reports.ts';
import { rosterEvents } from './rosters.ts';
import { scheduleEvents } from './schedule.ts';
import { structureEvents } from './structure.ts';
import { taxonomyEvents } from './taxonomy.ts';

export * from './attendance-policy.ts';
export * from './attendance.ts';
export * from './audience.ts';
export * from './auditions.ts';
export * from './custom-fields.ts';
export * from './define.ts';
export * from './evaluation.ts';
export * from './import.ts';
export * from './leave.ts';
export * from './notifications.ts';
export { assertPayloadShape, directoryText } from './payload.ts';
export * from './people.ts';
export * from './reports.ts';
export * from './rosters.ts';
export * from './schedule.ts';
export * from './structure.ts';
export * from './taxonomy.ts';

/**
 * Every product event. Each task that adds events defines them in `src/events/<area>.ts` and lists
 * them here, so the union, the uniqueness test, and readers all see them.
 */
const definitions = [
  ...peopleEvents,
  ...structureEvents,
  ...customFieldEvents,
  ...scheduleEvents,
  ...taxonomyEvents,
  ...attendanceEvents,
  ...attendancePolicyEvents,
  ...reportEvents,
  ...rosterEvents,
  ...auditionEvents,
  ...importEvents,
  ...leaveEvents,
  ...notificationEvents,
  ...audienceEvents,
  ...evaluationEvents,
] as const satisfies readonly EventDefinition[];

export const eventDefinitions: readonly EventDefinition[] = definitions;

/** The discriminated union (on `type`) of every product event. */
export type DomainEvent = EventOf<(typeof definitions)[number]>;

export const domainEventSchema: z.ZodType<DomainEvent> =
  eventSchemaOf(definitions);

/** A stored `domain_event` row, as readers see it. A `system` actor has a purpose and no ID (#114). */
export const DomainEventEnvelope = z.object({
  id: z.uuid(),
  orgId: z.uuid(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  source: z.enum(EVENT_SOURCES),
  command: z.string(),
  seq: z.int().positive(),
  actor: z
    .object({
      kind: z.string(),
      id: z.uuid().nullable(),
      purpose: z.string().nullable(),
    })
    .nullable(),
  requestId: z.uuid().nullable(),
  /** A bigint transaction ID, as a decimal string. */
  xactId: z.string().regex(/^[0-9]+$/),
  occurredAt: z.iso.datetime({ offset: true }),
});
export type DomainEventEnvelope = z.infer<typeof DomainEventEnvelope>;
