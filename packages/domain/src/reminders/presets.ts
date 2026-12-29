import { z } from 'zod';
import type { AudienceExpression, Expr } from '../audience/index.ts';
import {
  ProductionOffsetMinutes,
  ReminderEventTypeIds,
  type ReminderTrigger,
} from '../notifications.ts';
import { WeeklyCadence } from '../scheduling.ts';

export const REMINDER_PRESET_KEYS = [
  'unanswered_rsvp_nag',
  'welcome_new',
  'welcome_returner',
] as const;
export type ReminderPreset = (typeof REMINDER_PRESET_KEYS)[number];

const common = z.strictObject({
  replyToPositionId: z.uuid().nullable().optional(),
  active: z.boolean().optional(),
});
export const InstallReminderPresetInput = z.discriminatedUnion('preset', [
  z.strictObject({
    preset: z.literal('unanswered_rsvp_nag'),
    overrides: common
      .extend({
        cadence: WeeklyCadence.optional(),
        contextEventTypeIds: ReminderEventTypeIds.optional(),
      })
      .optional(),
  }),
  z.strictObject({
    preset: z.enum(['welcome_new', 'welcome_returner']),
    overrides: common
      .extend({
        offsetMinutes: ProductionOffsetMinutes.optional(),
        ensembleId: z.uuid().nullable().optional(),
      })
      .optional(),
  }),
]);
export type InstallReminderPresetInput = z.infer<
  typeof InstallReminderPresetInput
>;

function roster(kind: 'subject' | 'subjectPrevious' | 'current'): Expr {
  return {
    kind: 'roster',
    production: { kind },
    state: { category: 'on_roster' },
  };
}
const and = (...of: Expr[]): AudienceExpression => ({
  version: 1,
  root: { kind: 'and', of },
});
const not = (of: Expr): Expr => ({ kind: 'not', of });

export function reminderPreset(input: InstallReminderPresetInput): {
  trigger: ReminderTrigger;
  audience: AudienceExpression;
  capDays?: number;
} {
  if (input.preset === 'unanswered_rsvp_nag')
    return {
      trigger: {
        kind: 'recurring',
        cadence: input.overrides?.cadence ?? { weekdays: [2], time: '07:30' },
        contextProduction: { kind: 'current' },
        contextEventTypeIds: input.overrides?.contextEventTypeIds ?? null,
      },
      audience: and(roster('current'), {
        kind: 'notResponded',
        target: {
          production: { kind: 'current' },
          match: 'any',
          upcoming: true,
        },
      }),
      capDays: 6,
    };

  const accepted: Expr = {
    kind: 'auditionStage',
    category: 'accepted',
    season: { kind: 'subject' },
  };
  const satOut = not(roster('subjectPrevious'));
  return {
    trigger: {
      kind: 'production_start_relative',
      offsetMinutes: input.overrides?.offsetMinutes ?? -14 * 1440,
      ensembleId: input.overrides?.ensembleId ?? null,
    },
    audience:
      input.preset === 'welcome_new'
        ? and(roster('subject'), accepted, satOut)
        : and(roster('subject'), satOut, not(accepted)),
  };
}
