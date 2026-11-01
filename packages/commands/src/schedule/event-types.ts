// `event_type.create` and `event_type.update` (#32). Weights are exact decimal strings (`'2.00'`).
import { schema, uuidv7 } from '@tactus/db';
import {
  CreateEventTypeInput,
  EVENT_TYPE_FIELDS,
  UpdateEventTypeInput,
  type EventTypeField,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName } from '../structure/shared.ts';
import { findEventType } from './shared.ts';

const { eventType } = schema;

/** Inserts an event type and emits `event_type.defined`. A taken name is `name_taken`. */
export async function createEventType(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateEventTypeInput,
): Promise<{ eventTypeId: string }> {
  const orgId = tenantOf(ctx);
  const eventTypeId = uuidv7(ctx.clock);
  await rejectTakenName('event_type_name_idx', () =>
    tx.insert(eventType).values({
      orgId,
      id: eventTypeId,
      name: input.name,
      color: input.color,
      tracksAttendance: input.tracksAttendance,
      defaultWeight: input.defaultWeight,
      defaultInvitationMode: input.defaultInvitationMode,
    }),
  );
  await tx.emit({ type: 'event_type.defined', eventTypeId, name: input.name });
  return { eventTypeId };
}

export const createEventTypeCommand = defineCommand({
  type: 'event_type.create',
  scope: 'org',
  input: CreateEventTypeInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createEventType,
});

const COLUMNS = {
  name: 'name',
  color: 'color',
  tracksAttendance: 'tracks_attendance',
  defaultWeight: 'default_weight',
  defaultInvitationMode: 'default_invitation_mode',
} as const satisfies Record<
  Exclude<keyof UpdateEventTypeInput, 'eventTypeId'>,
  EventTypeField
>;

/**
 * Changes an event type, only in the given fields that differ, and emits `event_type.changed` with
 * their column names. If nothing differs it writes and emits nothing. A taken name is `name_taken`.
 */
export async function updateEventType(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateEventTypeInput,
): Promise<{ changed: EventTypeField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findEventType(tx, orgId, input.eventTypeId);
  const set: Partial<typeof eventType.$inferInsert> = {};
  const names = new Set<EventTypeField>();
  for (const key of Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]) {
    const value = input[key];
    if (value !== undefined && value !== current[key]) {
      Object.assign(set, { [key]: value });
      names.add(COLUMNS[key]);
    }
  }
  const changed = EVENT_TYPE_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  await rejectTakenName('event_type_name_idx', () =>
    tx
      .update(eventType)
      .set(set)
      .where(and(eq(eventType.orgId, orgId), eq(eventType.id, current.id))),
  );
  await tx.emit({
    type: 'event_type.changed',
    eventTypeId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateEventTypeCommand = defineCommand({
  type: 'event_type.update',
  scope: 'org',
  input: UpdateEventTypeInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateEventType,
});
