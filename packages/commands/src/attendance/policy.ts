// The attendance policy (#62): `attendance_policy.configure`, which sets an ensemble's escalation
// ladder, and `evaluateAttendancePolicy()`, the one definition of every attendance-policy number. The
// debrief (#63) and the reports only present it. The evaluator reads as of `ctx.clock`, never writes,
// and never selects a note or a leave reason.
import type { Clock, TimeTravel } from '@tactus/clock';
import {
  evaluateAttendancePolicy as readPolicy,
  getAttendancePolicy,
  schema,
  uuidv7,
  type DbExecutor,
} from '@tactus/db';
import {
  addDecimals,
  AttendancePolicyInput,
  AttendancePolicyOverride,
  compareDecimals,
  MAX_ESCALATION_STEPS,
  type AttendancePolicy,
  type PolicyEvaluation,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import {
  CommandInputError,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { administerOrg } from '../permissions/directory.ts';
import { tenantOf } from '../people/profile.ts';

const { ensemble, escalationLadder, escalationStep } = schema;

export const ConfigureAttendancePolicyInput = AttendancePolicyInput.extend({
  ensembleId: z.uuid({ error: 'Invalid ID' }),
});
export type ConfigureAttendancePolicyInput = z.infer<
  typeof ConfigureAttendancePolicyInput
>;

function refuse(code: string, problemDetails?: { stepIndex: number }): never {
  throw new CommandRejected(code, {
    status: 422,
    ...(problemDetails ? { problemDetails } : {}),
  });
}

/** Whether `stored`, whose thresholds read back normalized, already says what `policy` does. */
function isSamePolicy(
  stored: AttendancePolicy,
  policy: AttendancePolicyInput,
): boolean {
  const number = (value: string | null) =>
    value === null ? null : addDecimals(value, '0');
  return isDeepStrictEqual(stored, {
    ...policy,
    id: stored.id,
    ensembleId: stored.ensembleId,
    atRiskThreshold: number(policy.atRiskThreshold),
    steps: policy.steps.map((step) => ({
      ...step,
      threshold: addDecimals(step.threshold, '0'),
    })),
  });
}

/**
 * Creates the ensemble's ladder, or replaces it and all its steps, and emits
 * `attendance_policy.configured`. An identical policy writes and emits nothing. Another org's ensemble
 * is `CommandNotFound`. #132 calls this inside the import commit.
 */
export async function configureAttendancePolicy(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ConfigureAttendancePolicyInput,
): Promise<{ ladderId: string; changed: boolean }> {
  const orgId = tenantOf(ctx);
  const { ensembleId, ...policy } = input;
  const thisEnsemble = and(
    eq(ensemble.orgId, orgId),
    eq(ensemble.id, ensembleId),
  );
  const [found] = await tx
    .select({ id: ensemble.id })
    .from(ensemble)
    .where(thisEnsemble);
  if (!found) throw new CommandNotFound();
  if (policy.scope === 'rolling_window' && policy.windowDays === null) {
    refuse('window_days_required');
  }
  if (policy.scope !== 'rolling_window' && policy.windowDays !== null) {
    refuse('window_days_not_allowed');
  }
  if (policy.steps.length > MAX_ESCALATION_STEPS) refuse('too_many_steps');
  policy.steps.forEach((step, stepIndex) => {
    const previous = policy.steps[stepIndex - 1];
    if (previous && compareDecimals(step.threshold, previous.threshold) <= 0) {
      refuse('thresholds_not_increasing', { stepIndex });
    }
  });

  // A no-op is found before the lock, which would count as a write (invariant 41).
  const unlocked = await getAttendancePolicy(tx, ensembleId);
  if (unlocked && isSamePolicy(unlocked, policy)) {
    return { ladderId: unlocked.id, changed: false };
  }
  // Locked, so two configures of one ensemble run one after the other; then read again.
  await tx
    .select({ id: ensemble.id })
    .from(ensemble)
    .where(thisEnsemble)
    .for('no key update');
  const current = await getAttendancePolicy(tx, ensembleId);
  const ladderId = current?.id ?? uuidv7(ctx.clock);
  const values = {
    name: policy.name,
    scope: policy.scope,
    windowDays: policy.windowDays,
    atRiskThreshold: policy.atRiskThreshold,
    atRiskCountsProjected: policy.atRiskCountsProjected,
  };
  if (current) {
    await tx
      .delete(escalationStep)
      .where(
        and(
          eq(escalationStep.orgId, orgId),
          eq(escalationStep.ladderId, ladderId),
        ),
      );
    await tx
      .update(escalationLadder)
      .set(values)
      .where(
        and(
          eq(escalationLadder.orgId, orgId),
          eq(escalationLadder.id, ladderId),
        ),
      );
  } else {
    await tx
      .insert(escalationLadder)
      .values({ orgId, id: ladderId, ensembleId, ...values });
  }
  if (policy.steps.length > 0) {
    await tx.insert(escalationStep).values(
      policy.steps.map((step, i) => ({
        orgId,
        id: uuidv7(ctx.clock),
        ladderId,
        position: i + 1,
        ...step,
      })),
    );
  }
  await tx.emit({
    type: 'attendance_policy.configured',
    ladderId,
    ensembleId,
    stepCount: policy.steps.length,
  });
  return { ladderId, changed: true };
}

export const configureAttendancePolicyCommand = defineCommand({
  type: 'attendance_policy.configure',
  scope: 'org',
  input: ConfigureAttendancePolicyInput,
  authorize: administerOrg,
  handler: configureAttendancePolicy,
});

/** A read transaction's database, as `withReadTransaction()` passes it. */
export type ReadTx = DbExecutor;

/**
 * Each person's absence points so far, projected points, absences (AWOL or marked, with running
 * totals), escalation step, and at-risk status, around an anchor event, as of `ctx.clock.now()`
 * (the pretend instant under time travel), under the ladder of the anchor's ensemble. With no ladder
 * the scope is the production, with no steps and no at-risk threshold. `override` replaces the
 * ladder's at-risk settings (R4). Run it inside `withReadTransaction()`.
 *
 * A cancelled, standalone, or non-tracking anchor is `event_not_counted`; an anchor the org can't see
 * is `CommandNotFound`.
 */
export async function evaluateAttendancePolicy(
  tx: ReadTx,
  ctx: { clock: Clock; timeTravel: TimeTravel | null; orgId: string },
  input: {
    anchorEventId: string;
    override?: {
      atRiskThreshold?: string | null;
      atRiskCountsProjected?: boolean;
    };
  },
): Promise<PolicyEvaluation> {
  const override = AttendancePolicyOverride.safeParse(input.override ?? {});
  if (!override.success) {
    throw new CommandInputError(
      override.error.issues.map((issue) => ({
        path: ['override', ...issue.path.map(String)],
        code: issue.code,
      })),
    );
  }
  const result = await readPolicy(tx, ctx, input);
  if (!result) throw new CommandNotFound();
  if (result === 'event_not_counted') throw new CommandRejected(result);
  return result;
}
