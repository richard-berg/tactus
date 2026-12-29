// Shared with the web editor. Avoid initializing the full domain schema graph in a browser.
import { z } from 'zod';
import type { AttendancePolicyInput } from './attendance-policy.ts';

/** What the ladder's points are counted over (decision 10). */
export const ESCALATION_SCOPES = [
  'production',
  'season',
  'rolling_window',
] as const;
export type EscalationScope = (typeof ESCALATION_SCOPES)[number];

/** The most steps a ladder holds; `attendance_policy.configure` refuses more (`too_many_steps`). */
export const MAX_ESCALATION_STEPS = 10;

/** A positive threshold, `numeric(6,2)`. */
export const Threshold = z
  .string({ error: 'Invalid threshold' })
  .regex(/^\d{1,4}(\.\d{1,2})?$/, { error: 'Invalid threshold' })
  .refine((value) => /[1-9]/.test(value), { error: 'Invalid threshold' });

/** Presets an org may start from (ADR-024). Guidance names positions, never people. */
export const ATTENDANCE_POLICY_PRESETS = {
  cantori: {
    name: 'Cantori attendance policy',
    scope: 'production',
    windowDays: null,
    atRiskThreshold: '3',
    atRiskCountsProjected: true,
    steps: [
      {
        threshold: '2',
        name: '2nd absence',
        guidance: 'A section leader sends a friendly reminder of the policy.',
      },
      {
        threshold: '3',
        name: '3rd absence',
        guidance: 'Section leaders check in in person.',
      },
      {
        threshold: '4',
        name: '4th absence',
        guidance:
          'The section coordinator talks with the singer about the concert.',
      },
      {
        threshold: '5',
        name: '5th absence',
        guidance:
          'The music director and section coordinator decide whether the singer performs.',
      },
    ],
  },
} as const satisfies Record<string, AttendancePolicyInput>;
