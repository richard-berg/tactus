// Schedule events (#32). Payloads carry IDs, names and titles as directoryText(), states, statuses,
// field names, instants, and flags; never `custom` values, whose classes vary. `event.changed` and
// `event.cancelled` match the public webhook names (ADR-028).
import { z } from 'zod';
import {
  EVENT_FIELDS,
  EVENT_STATUSES,
  EVENT_TYPE_FIELDS,
  PRODUCTION_FIELDS,
  PRODUCTION_STATES,
} from '../schedule.ts';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

export const eventTypeDefined = defineEvent('event_type.defined', {
  eventTypeId: z.uuid(),
  name: directoryText(),
});

export const eventTypeChanged = defineEvent('event_type.changed', {
  eventTypeId: z.uuid(),
  changedFields: z.array(z.enum(EVENT_TYPE_FIELDS)),
});

export const productionCreated = defineEvent('production.created', {
  productionId: z.uuid(),
  ensembleId: z.uuid(),
  seasonId: z.uuid(),
  name: directoryText(),
  state: z.enum(PRODUCTION_STATES),
});

export const productionChanged = defineEvent('production.changed', {
  productionId: z.uuid(),
  /** Names `custom` when any custom value changed, never which. */
  changedFields: z.array(z.enum(PRODUCTION_FIELDS)),
});

export const productionStateChanged = defineEvent('production.state_changed', {
  productionId: z.uuid(),
  from: z.enum(PRODUCTION_STATES),
  to: z.enum(PRODUCTION_STATES),
  direction: z.enum(['forward', 'backward']),
});

export const eventCreated = defineEvent('event.created', {
  eventId: z.uuid(),
  /** `null` for a standalone event. */
  productionId: z.uuid().nullable(),
  eventTypeId: z.uuid(),
  title: directoryText(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  allDay: z.boolean(),
  status: z.enum(EVENT_STATUSES),
});

export const eventChanged = defineEvent('event.changed', {
  eventId: z.uuid(),
  /** Names `custom` when any custom value changed, never which. */
  changedFields: z.array(z.enum(EVENT_FIELDS)),
  /** Whether the start, end, or call time changed, which set `schedule_changed_at`. */
  scheduleChanged: z.boolean(),
});

export const eventCancelled = defineEvent('event.cancelled', {
  eventId: z.uuid(),
  productionId: z.uuid().nullable(),
  /** The status before, `scheduled` or `tentative`. */
  from: z.enum(EVENT_STATUSES),
});

export const scheduleEvents = [
  eventTypeDefined,
  eventTypeChanged,
  productionCreated,
  productionChanged,
  productionStateChanged,
  eventCreated,
  eventChanged,
  eventCancelled,
] as const;
