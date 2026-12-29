// The attendance policy (#62, ADR-024): value lists, the ladder's input contract, the pure rules the
// evaluator applies (projection, escalation steps, at-risk), the evaluation's shape, and the Cantori
// preset. Points are exact decimal strings. Error messages are fixed text that never quotes input.
import { z } from 'zod';
import type { RsvpValue } from './attendance.ts';
import { addDecimals, compareDecimals } from './decimal.ts';

/** What the ladder's points are counted over (decision 10). */
export const ESCALATION_SCOPES = [
  'production',
  'season',
  'rolling_window',
] as const;
export type EscalationScope = (typeof ESCALATION_SCOPES)[number];

/** Where an event stands at the evaluation's instant (decision 3). */
export const POLICY_PHASES = ['past', 'in_progress', 'future'] as const;
export type PolicyPhase = (typeof POLICY_PHASES)[number];

/** `marked`: absent after a prior "no" RSVP; `awol`: without one (decision 6). */
export const ABSENCE_KINDS = ['marked', 'awol'] as const;
export type AbsenceKind = (typeof ABSENCE_KINDS)[number];

/** The credit an RSVP projects for a future event (R4). Other values project nothing. */
export const RSVP_PROJECTED_CREDIT = { no: '0', partial: '0.5' } as const;

/** The most steps a ladder holds; `attendance_policy.configure` refuses more (`too_many_steps`). */
export const MAX_ESCALATION_STEPS = 10;

/** R3: at counted events an expected person without a mark is absent once the event ends. */
export function isUnmarked({
  expected,
  past,
  marked,
}: {
  expected: boolean;
  past: boolean;
  marked: boolean;
}): boolean {
  return expected && past && !marked;
}

/** Decision 5: the credit `rsvpValue` projects, or null when it projects nothing. */
export function projectedCredit(rsvpValue: RsvpValue | null): string | null {
  if (rsvpValue === 'no' || rsvpValue === 'partial') {
    return RSVP_PROJECTED_CREDIT[rsvpValue];
  }
  return null;
}

/** Decision 8: the position of the highest step whose threshold is at most `points`, or null. */
export function stepFor(
  points: string,
  steps: readonly { position: number; threshold: string }[],
): number | null {
  let reached: { position: number; threshold: string } | null = null;
  for (const step of steps) {
    if (compareDecimals(step.threshold, points) > 0) continue;
    if (!reached || compareDecimals(step.threshold, reached.threshold) > 0) {
      reached = step;
    }
  }
  return reached?.position ?? null;
}

/**
 * Decision 9's threshold test. The caller also requires the person to be expected at an event in
 * scope. A null threshold puts nobody at risk.
 */
export function isAtRisk({
  soFar,
  projected,
  threshold,
  countsProjected,
}: {
  soFar: string;
  projected: string;
  threshold: string | null;
  countsProjected: boolean;
}): boolean {
  if (threshold === null) return false;
  const points = countsProjected ? addDecimals(soFar, projected) : soFar;
  return compareDecimals(points, threshold) >= 0;
}

/** A positive threshold, `numeric(6,2)`. */
const Threshold = z
  .string({ error: 'Invalid threshold' })
  .regex(/^\d{1,4}(\.\d{1,2})?$/, { error: 'Invalid threshold' })
  .refine((value) => /[1-9]/.test(value), { error: 'Invalid threshold' });

const PolicyName = z
  .string({ error: 'Invalid name' })
  .trim()
  .min(1, { error: 'Invalid name' })
  .max(80, { error: 'Invalid name' });

const EscalationStep = z.object({
  threshold: Threshold,
  name: PolicyName,
  /** Org policy text, rendered escaped. It should name positions, not people. */
  guidance: z
    .string({ error: 'Invalid guidance' })
    .max(2000, { error: 'Invalid guidance' }),
});

const policyShape = {
  name: PolicyName,
  scope: z.enum(ESCALATION_SCOPES),
  windowDays: z
    .int({ error: 'Invalid window' })
    .min(1, { error: 'Invalid window' })
    .max(366, { error: 'Invalid window' })
    .nullable(),
  atRiskThreshold: Threshold.nullable(),
  atRiskCountsProjected: z.boolean(),
  // Only an input-size cap: the command applies MAX_ESCALATION_STEPS, with its own code.
  steps: z.array(EscalationStep).max(100, { error: 'Invalid steps' }),
};

export const AttendancePolicyInput = z.object(policyShape);
export type AttendancePolicyInput = z.infer<typeof AttendancePolicyInput>;

const id = z.uuid({ error: 'Invalid ID' });

export const AttendancePolicy = z.object({
  id,
  ensembleId: id,
  ...policyShape,
});
export type AttendancePolicy = z.infer<typeof AttendancePolicy>;

/** What a report schedule may override for one evaluation (R4). */
export const AttendancePolicyOverride = z.object({
  atRiskThreshold: Threshold.nullable().optional(),
  atRiskCountsProjected: z.boolean().optional(),
});

/** A computed number of points, which may exceed a threshold's digits. */
const Points = z.string().regex(/^\d+(\.\d+)?$/, { error: 'Invalid points' });
/** An instant as `encodeInstant()` writes it, which `Temporal.Instant.from()` reads. */
const instant = z.string();
const step = z.int().positive().nullable();

/** What `evaluateAttendancePolicy()` returns. Every value is `directory`. */
export const PolicyEvaluation = z.object({
  asOf: instant,
  ladder: AttendancePolicy.nullable(),
  /** After overrides. */
  atRisk: z.object({
    threshold: Threshold.nullable(),
    countsProjected: z.boolean(),
  }),
  scope: z.object({
    kind: z.enum(ESCALATION_SCOPES),
    productionId: id.nullable(),
    seasonId: id.nullable(),
    windowDays: z.int().nullable(),
  }),
  /** By `(startsAt, eventId)`. */
  events: z.array(
    z.object({
      eventId: id,
      startsAt: instant,
      endsAt: instant,
      weight: Points,
      phase: z.enum(POLICY_PHASES),
    }),
  ),
  /** By `orgPersonId`. */
  people: z.array(
    z.object({
      orgPersonId: id,
      expectedEventIds: z.array(id),
      pointsSoFar: Points,
      pointsProjected: Points,
      pointsTotal: Points,
      /** Marks so far whose value has `flag_in_debrief`. */
      flagged: z.array(
        z.object({
          attendanceValueDefId: id,
          count: z.int().positive(),
        }),
      ),
      absences: z.array(
        z.object({
          eventId: id,
          kind: z.enum(ABSENCE_KINDS),
          unmarked: z.boolean(),
          points: Points,
          pointsAfter: Points,
          stepPosition: step,
        }),
      ),
      /** From `pointsSoFar`. */
      stepPosition: step,
      atRisk: z.boolean(),
    }),
  ),
});
export type PolicyEvaluation = z.infer<typeof PolicyEvaluation>;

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
