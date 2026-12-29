import { z } from 'zod';
import type { AudienceExpression } from './audience/index.ts';

export const WeeklyCadence = z.strictObject({
  weekdays: z
    .array(z.int().min(1).max(7))
    .min(1)
    .max(7)
    .refine((days) => days.every((day, i) => day > (days[i - 1] ?? 0))),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
export type WeeklyCadence = z.infer<typeof WeeklyCadence>;

export type ReportRecipient =
  | { kind: 'audience'; expression: AudienceExpression }
  | { kind: 'position'; positionId: string };

export const REPORT_OUTCOMES = ['sent', 'nothing_to_send', 'failed'] as const;
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];
export const REPORT_ERROR_KINDS = [
  'plan_error',
  'invalid_parameters',
  'unknown_kind',
] as const;
export type ReportErrorKind = (typeof REPORT_ERROR_KINDS)[number];
