// The attendance policy (#62, ADR-024): value lists, the ladder's input contract, the pure rules the
// evaluator applies (projection, escalation steps, at-risk), the evaluation's shape, and the Cantori
// preset. Points are exact decimal strings. Error messages are fixed text that never quotes input.
import { z } from 'zod';
import {
  ABSENCE_KINDS,
  AttendanceExplanation,
} from './attendance-conditions.ts';
export { ABSENCE_KINDS } from './attendance-conditions.ts';
import type { RsvpValue } from './attendance.ts';
import { ESCALATION_SCOPES, Threshold } from './attendance-policy-settings.ts';
export {
  ATTENDANCE_POLICY_PRESETS,
  ESCALATION_SCOPES,
  MAX_ESCALATION_STEPS,
  type EscalationScope,
} from './attendance-policy-settings.ts';
import { addDecimals, compareDecimals } from './decimal.ts';

/** Where an event stands at the evaluation's instant (decision 3). */
export const POLICY_PHASES = ['past', 'in_progress', 'future'] as const;
export type PolicyPhase = (typeof POLICY_PHASES)[number];

/** The credit an RSVP projects for a future event (R4). Other values project nothing. */
export const RSVP_PROJECTED_CREDIT = { no: '0', partial: '0.5' } as const;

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

// Reject NUL before either a command or an HTTP request reaches PostgreSQL text.
const policyText = (error: string) =>
  z.string({ error }).refine((value) => !value.includes('\u0000'), { error });

const PolicyName = policyText('Invalid name')
  .trim()
  .min(1, { error: 'Invalid name' })
  .max(80, { error: 'Invalid name' });

const EscalationStep = z.object({
  threshold: Threshold,
  name: PolicyName,
  /** Org policy text, rendered escaped. It should name positions, not people. */
  guidance: policyText('Invalid guidance').max(2000, {
    error: 'Invalid guidance',
  }),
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

/** Use the same exact decimal representation for saved policies and comparisons. */
export function normalizeAttendancePolicy(
  policy: AttendancePolicy,
): AttendancePolicy {
  return {
    ...policy,
    atRiskThreshold:
      policy.atRiskThreshold === null
        ? null
        : addDecimals(policy.atRiskThreshold, '0'),
    steps: policy.steps.map((step) => ({
      ...step,
      threshold: addDecimals(step.threshold, '0'),
    })),
  };
}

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
      conditions: AttendanceExplanation.optional(),
    }),
  ),
});
export type PolicyEvaluation = z.infer<typeof PolicyEvaluation>;
