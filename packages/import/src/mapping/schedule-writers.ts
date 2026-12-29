import {
  CommandNotFound,
  createEvent,
  createEventType,
  createProduction,
  setEventStatus,
  transitionProduction,
  updateEvent,
  updateEventType,
  updateProduction,
} from '@tactus/commands';
import { schema } from '@tactus/db';
import {
  CreateEventInput,
  CreateEventTypeInput,
  CreateProductionInput,
  PRODUCTION_STATES,
  ProductionName,
  productionTransition,
  Weight,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineWriter, type EntityWriter } from '../framework/index.ts';
import { resolve, updated } from './writers.ts';

const productionRefs = CreateProductionInput.pick({
  ensembleId: true,
  seasonId: true,
}).strict();
const eventRefs = z.strictObject({
  eventTypeId: z.uuid(),
  productionId: z.uuid().optional(),
});

export const scheduleWriters: readonly EntityWriter<unknown>[] = [
  defineWriter({
    op: 'event_type.upsert',
    entityType: 'event_type',
    input: CreateEventTypeInput.strict(),
    async write(tx, ctx, { input, existingId }) {
      if (existingId) {
        // CG has no invitation setting. Preserve the org's choice on replay.
        const { name, color, tracksAttendance, defaultWeight } = input;
        return updated(
          existingId,
          await updateEventType(tx, ctx, {
            eventTypeId: existingId,
            name,
            color,
            tracksAttendance,
            defaultWeight,
          }),
        );
      }
      const { eventTypeId } = await createEventType(tx, ctx, input);
      return { id: eventTypeId, outcome: 'created' };
    },
  }),
  defineWriter({
    op: 'production.upsert',
    entityType: 'production',
    input: z.strictObject({
      name: ProductionName,
      state: z.enum(['confirmed', 'completed']),
    }),
    async write(tx, ctx, { input, refs, existingId }) {
      const fields = { name: input.name, ...resolve(productionRefs, refs) };
      if (!existingId) {
        const { productionId } = await createProduction(tx, ctx, {
          ...fields,
          state: 'confirmed',
        });
        if (input.state === 'completed')
          await transitionProduction(tx, ctx, {
            productionId,
            to: input.state,
          });
        return { id: productionId, outcome: 'created' };
      }

      const result = await updateProduction(tx, ctx, {
        productionId: existingId,
        ...fields,
      });
      // Hold the state lock from the direction check through the transition.
      const { production } = schema;
      if (ctx.orgId === null) throw new CommandNotFound();
      const [current] = await tx
        .select({ state: production.state })
        .from(production)
        .where(
          and(eq(production.orgId, ctx.orgId), eq(production.id, existingId)),
        )
        .for('no key update');
      if (!current) throw new CommandNotFound();
      const move = productionTransition(
        z.enum(PRODUCTION_STATES).parse(current.state),
        input.state,
      );
      if (!move.ok || move.direction !== 'forward')
        return updated(existingId, result);
      await transitionProduction(tx, ctx, {
        productionId: existingId,
        to: input.state,
      });
      return { id: existingId, outcome: 'updated' };
    },
  }),
  defineWriter({
    op: 'event.upsert',
    entityType: 'event',
    input: CreateEventInput.pick({ title: true, timing: true })
      .extend({
        status: z.enum(['scheduled', 'cancelled']).optional(),
        weightOverride: Weight.nullable(),
      })
      .strict(),
    async write(tx, ctx, { input, refs, existingId }) {
      const { eventTypeId, productionId } = resolve(eventRefs, refs);
      const ids = { eventTypeId, productionId: productionId ?? null };
      if (!existingId) {
        const { eventId } = await createEvent(tx, ctx, { ...input, ...ids });
        return { id: eventId, outcome: 'created' };
      }
      const { status, ...fields } = input;
      // CG supplies the event's times but has no call time.
      const result = await updateEvent(
        tx,
        ctx,
        { eventId: existingId, ...fields, ...ids },
        { preserveCallAt: true },
      );
      // An absent cancellation flag does not restore a cancelled event.
      if (
        status !== undefined &&
        (await setEventStatus(tx, ctx, { eventId: existingId, status })).changed
      )
        return { id: existingId, outcome: 'updated' };
      return updated(existingId, result);
    },
  }),
];
