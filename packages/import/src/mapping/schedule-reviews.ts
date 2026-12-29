// Shared with the HTTP app without loading schedule mapping or worker operations.
import {
  ChoirGeniusEventType,
  CreateEventTypeInput,
  EventTitle,
  EventTypeName,
  IsoDate,
  ProductionName,
  PROFILE_PRESETS,
  SeasonName,
  Weight,
} from '@tactus/domain';
import { z } from 'zod';

const typeChoice = CreateEventTypeInput.omit({
  defaultInvitationMode: true,
})
  .extend({
    productionRole: z.enum(['performance', 'rehearsal', 'standalone']),
  })
  .strict();
export type ProductionRole = z.infer<typeof typeChoice>['productionRole'];

export const eventTypeReview = {
  kind: 'schedule.event_type',
  proposal: ChoirGeniusEventType.extend({
    name: ChoirGeniusEventType.shape.name.nullable(),
    conflictingTarget: typeChoice.optional(),
  }),
  value: typeChoice,
};
export const weightRules = {
  kind: 'schedule.weight_rules',
  proposal: z.strictObject({ preset: z.enum(PROFILE_PRESETS) }),
  value: z.strictObject({
    rules: z.array(
      z.strictObject({
        titleContains: z.string().trim().normalize('NFC').min(1).max(200),
        weight: z.number().refine((n) => Weight.safeParse(n).success),
      }),
    ),
  }),
};
export const unplaced = {
  kind: 'schedule.unplaced_events',
  proposal: z.strictObject({ count: z.int().nonnegative() }),
  value: z.strictObject({ action: z.literal('standalone') }),
  readOnly: true,
};

export const productionReview = {
  kind: 'schedule.production',
  proposal: z.strictObject({
    title: z.string().min(1),
    startsOn: IsoDate,
    endsOn: IsoDate,
    // Older stored previews contain just the source title and dates.
    season: SeasonName.optional(),
    source: z.enum(['monday', 'choirgenius']).optional(),
    events: z
      .array(
        z.strictObject({
          date: IsoDate,
          title: EventTitle,
          type: EventTypeName,
          weight: z.string().refine((value) => Weight.safeParse(value).success),
        }),
      )
      .optional(),
  }),
  value: z.strictObject({
    name: ProductionName,
    kind: z.enum(['cycle', 'one_off']),
    include: z.boolean(),
  }),
};

export const scheduleKinds = [
  eventTypeReview,
  productionReview,
  weightRules,
  unplaced,
] as const;
