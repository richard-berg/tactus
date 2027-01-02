// Configure an ensemble's escalation ladder and translate policy read errors for commands (#62).
// The evaluator in @tactus/db also supplies the rehearsal debrief (#63).
import { Temporal, type Clock, type TimeTravel } from '@tactus/clock';
import {
  evaluateAttendancePolicy as readPolicy,
  getConfiguredAttendancePolicy,
  truncateInstant,
  schema,
  uuidv7,
  type DbExecutor,
} from '@tactus/db';
import {
  AttendancePolicyInput,
  AttendancePolicyOverride,
  AttendanceConditions,
  compareDecimals,
  MAX_ESCALATION_STEPS,
  normalizeAttendancePolicy,
  type AttendancePolicy,
  type PolicyEvaluation,
} from '@tactus/domain';
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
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

const {
  ensemble,
  escalationLadder,
  escalationStep,
  production,
  attendancePolicyVersion,
  attendancePolicyAdoption,
} = schema;

export const ConfigureAttendancePolicyInput = AttendancePolicyInput.extend({
  ensembleId: z.uuid({ error: 'Invalid ID' }),
  effectiveAt: z.iso
    .datetime()
    .refine((value) => {
      try {
        const instant = Temporal.Instant.from(value);
        return instant.equals(truncateInstant(instant));
      } catch {
        return false;
      }
    })
    .optional(),
  adoptProductionIds: z.array(z.uuid().toLowerCase()).max(1000).optional(),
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

/** Saving and read-only simulation must accept exactly the same step order. */
export function assertStepThresholds(steps: readonly { threshold: string }[]) {
  if (steps.length > MAX_ESCALATION_STEPS) refuse('too_many_steps');
  steps.forEach((step, stepIndex) => {
    const previous = steps[stepIndex - 1];
    if (previous && compareDecimals(step.threshold, previous.threshold) <= 0) {
      refuse('thresholds_not_increasing', { stepIndex });
    }
  });
}

/** Whether `stored`, whose thresholds read back normalized, already says what `policy` does. */
function isSamePolicy(
  stored: AttendancePolicy,
  policy: AttendancePolicyInput,
): boolean {
  return isDeepStrictEqual(
    stored,
    normalizeAttendancePolicy({
      ...policy,
      id: stored.id,
      ensembleId: stored.ensembleId,
    }),
  );
}

/**
 * Creates the ensemble's ladder, or replaces it and all its steps, and emits
 * `attendance_policy.configured`. An identical policy writes and emits nothing. Another org's ensemble
 * is `CommandNotFound`. Imports use `create_if_missing` to keep any policy that won the lock.
 */
export async function configureAttendancePolicy(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ConfigureAttendancePolicyInput,
  mode: 'replace' | 'create_if_missing' = 'replace',
): Promise<{ ladderId: string; changed: boolean }> {
  const orgId = tenantOf(ctx);
  const { ensembleId, effectiveAt, adoptProductionIds = [], ...policy } = input;
  const [found] = await tx
    .select({ id: ensemble.id })
    .from(ensemble)
    .where(and(eq(ensemble.orgId, orgId), eq(ensemble.id, ensembleId)));
  if (!found) throw new CommandNotFound();
  if (policy.scope === 'rolling_window' && policy.windowDays === null) {
    refuse('window_days_required');
  }
  if (policy.scope !== 'rolling_window' && policy.windowDays !== null) {
    refuse('window_days_not_allowed');
  }
  assertStepThresholds(policy.steps);

  // Serialize even the first configure. The next statement sees the previous commit,
  // and an identical policy takes no row lock or transaction ID (invariant 41).
  const key = `tactus.attendance_policy:${orgId.toLowerCase()}:${found.id}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  const current = await getConfiguredAttendancePolicy(tx, ensembleId);
  if (current && mode === 'create_if_missing')
    return { ladderId: current.id, changed: false };
  const adopted = [...new Set(adoptProductionIds)].sort();
  const now = truncateInstant(ctx.now);
  const appliesAt = effectiveAt ? Temporal.Instant.from(effectiveAt) : now;
  const future = Temporal.Instant.compare(appliesAt, now) > 0;
  // Legacy binaries require a real ladder. Do not create it before activation.
  if (!current && future) refuse('initial_policy_must_be_active');
  const ladderId = current?.id ?? uuidv7(ctx.clock);
  const versions = and(
    eq(attendancePolicyVersion.orgId, orgId),
    eq(attendancePolicyVersion.ladderId, ladderId),
  );
  const at = async (instant: Temporal.Instant) => {
    const [version] = await tx
      .select()
      .from(attendancePolicyVersion)
      .where(and(versions, lte(attendancePolicyVersion.effectiveAt, instant)))
      .orderBy(
        desc(attendancePolicyVersion.effectiveAt),
        desc(attendancePolicyVersion.revision),
      )
      .limit(1);
    return version;
  };
  const active = current ? await at(now) : undefined;
  const target = current && effectiveAt ? await at(appliesAt) : active;
  // An edit cannot predate the definition that first covered the ensemble.
  if (current && !target) refuse('policy_history_unavailable');
  const historyOnly =
    future ||
    (active && Temporal.Instant.compare(active.effectiveAt, appliesAt) > 0);
  // Re-saving the effective policy after activation refreshes a stale legacy
  // projection through the same authorized and audited command.
  if (
    current &&
    target &&
    isSamePolicy(normalizeAttendancePolicy(target.definition), policy) &&
    (!effectiveAt || target.effectiveAt.equals(appliesAt)) &&
    (historyOnly || isSamePolicy(current, policy))
  ) {
    if (!adopted.length) return { ladderId, changed: false };
    const prior = await tx
      .select({ id: attendancePolicyAdoption.productionId })
      .from(attendancePolicyAdoption)
      .where(
        and(
          eq(attendancePolicyAdoption.orgId, orgId),
          eq(attendancePolicyAdoption.versionId, target.id),
        ),
      );
    if (isDeepStrictEqual(prior.map((row) => row.id).sort(), adopted))
      return { ladderId, changed: false };
  }
  if (adopted.length) {
    if (policy.scope !== 'production')
      refuse('adoption_requires_production_scope');
    const rows = await tx
      .select({ state: production.state })
      .from(production)
      .where(
        and(
          eq(production.orgId, orgId),
          eq(production.ensembleId, ensembleId),
          inArray(production.id, adopted),
        ),
      )
      .orderBy(production.id)
      .for('share');
    if (rows.length !== adopted.length) throw new CommandNotFound();
    if (
      rows.some((row) => row.state === 'completed' || row.state === 'cancelled')
    )
      refuse('inactive_production');
  }
  const versionId =
    adopted.length || historyOnly ? uuidv7(ctx.clock) : undefined;
  if (historyOnly && versionId) {
    const [last] = await tx
      .select({ revision: attendancePolicyVersion.revision })
      .from(attendancePolicyVersion)
      .where(versions)
      .orderBy(desc(attendancePolicyVersion.revision))
      .limit(1);
    await tx.insert(attendancePolicyVersion).values({
      orgId,
      id: versionId,
      ladderId,
      revision: (last?.revision ?? 0) + 1,
      effectiveAt: appliesAt,
      recordedAt: now,
      baseline: false,
      definition: normalizeAttendancePolicy({
        ...policy,
        id: ladderId,
        ensembleId: found.id,
      }),
    });
  } else {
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
  }
  await tx.emit({
    type: 'attendance_policy.configured',
    ladderId,
    ensembleId,
    stepCount: policy.steps.length,
    ...(effectiveAt ? { effectiveAt: appliesAt.toString() } : {}),
    ...(versionId ? { versionId } : {}),
    ...(adopted.length ? { adoptedProductionIds: adopted } : {}),
  });
  if (versionId && adopted.length) {
    await tx.insert(attendancePolicyAdoption).values(
      adopted.map((productionId) => ({
        orgId,
        id: uuidv7(ctx.clock),
        versionId,
        productionId,
      })),
    );
  }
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
 * A cancelled, standalone, or non-tracking anchor is `event_not_counted`, as is one starting at
 * or after its production's cancellation. An anchor the org can't see is `CommandNotFound`.
 */
export async function evaluateAttendancePolicy(
  tx: ReadTx,
  ctx: { clock: Clock; timeTravel: TimeTravel | null; orgId: string },
  input: Parameters<typeof readPolicy>[2],
): Promise<PolicyEvaluation> {
  if (
    input.versionId !== undefined &&
    !z.uuid().safeParse(input.versionId).success
  )
    throw new CommandInputError([
      { path: ['versionId'], code: 'invalid_format' },
    ]);
  const override = AttendancePolicyOverride.safeParse(input.override ?? {});
  if (!override.success) {
    throw new CommandInputError(
      override.error.issues.map((issue) => ({
        path: ['override', ...issue.path.map(String)],
        code: issue.code,
      })),
    );
  }
  if (
    input.conditions !== undefined &&
    !AttendanceConditions.safeParse(input.conditions).success
  ) {
    throw new CommandInputError([
      { path: ['conditions'], code: 'invalid_conditions' },
    ]);
  }
  const result = await readPolicy(tx, ctx, input);
  if (!result) throw new CommandNotFound();
  if (result === 'event_not_counted') throw new CommandRejected(result);
  return result;
}
