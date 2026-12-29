// The attendance policy (#62): `attendance_policy.configure`, which sets an ensemble's escalation
// ladder, and `evaluateAttendancePolicy()`, the one definition of every attendance-policy number. The
// debrief (#63) and the reports only present it. The evaluator reads as of `ctx.clock`, never writes,
// and never selects a note or a leave reason.
import type { Clock, TimeTravel } from '@tactus/clock';
import {
  countsForAttendance,
  decodeInstant,
  encodeInstant,
  getAttendancePolicy,
  getOrgSettings,
  policyFacts,
  policyPhaseSql,
  policyScopeEvents,
  schema,
  uuidv7,
  type DbExecutor,
} from '@tactus/db';
import {
  absencePoints,
  addDecimals,
  AttendancePolicyInput,
  AttendancePolicyOverride,
  compareDecimals,
  isAtRisk,
  isUnmarked,
  MAX_ESCALATION_STEPS,
  projectedCredit,
  stepFor,
  type AttendancePolicy,
  type AbsenceRounding,
  type AttendanceCategory,
  type PolicyEvaluation,
  type PolicyPhase,
  type RsvpValue,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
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
  event,
  eventType,
  production,
} = schema;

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
 * is `CommandNotFound`. Imports use `create_if_missing` to keep any policy that won the lock.
 */
export async function configureAttendancePolicy(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ConfigureAttendancePolicyInput,
  mode: 'replace' | 'create_if_missing' = 'replace',
): Promise<{ ladderId: string; changed: boolean }> {
  const orgId = tenantOf(ctx);
  const { ensembleId, ...policy } = input;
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
  if (policy.steps.length > MAX_ESCALATION_STEPS) refuse('too_many_steps');
  policy.steps.forEach((step, stepIndex) => {
    const previous = policy.steps[stepIndex - 1];
    if (previous && compareDecimals(step.threshold, previous.threshold) <= 0) {
      refuse('thresholds_not_increasing', { stepIndex });
    }
  });

  // Serialize even the first configure. The next statement sees the previous commit,
  // and an identical policy takes no row lock or transaction ID (invariant 41).
  const key = `tactus.attendance_policy:${orgId.toLowerCase()}:${found.id}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  const current = await getAttendancePolicy(tx, ensembleId);
  if (
    current &&
    (mode === 'create_if_missing' || isSamePolicy(current, policy))
  ) {
    return { ladderId: current.id, changed: false };
  }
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

type EventLine = {
  event_id: string;
  starts_at: string;
  ends_at: string;
  weight: string;
  phase: PolicyPhase;
};

type FactLine = {
  org_person_id: string;
  event_id: string;
  expected: boolean;
  mark_value_def_id: string | null;
  mark_category: AttendanceCategory | null;
  mark_credit: string | null;
  mark_flag_in_debrief: boolean | null;
  rsvp_value: RsvpValue | null;
  rsvp_prior: boolean;
};

type Person = PolicyEvaluation['people'][number];

/** The anchor's production, if the event counts toward a policy (decision 2). */
async function countedAnchor(tx: ReadTx, orgId: string, anchorEventId: string) {
  const [anchor] = await tx
    .select({
      counts: countsForAttendance(event, eventType, production),
      productionId: production.id,
      ensembleId: production.ensembleId,
      seasonId: production.seasonId,
    })
    .from(event)
    .innerJoin(
      eventType,
      and(
        eq(eventType.orgId, event.orgId),
        eq(eventType.id, event.eventTypeId),
      ),
    )
    .leftJoin(
      production,
      and(
        eq(production.orgId, event.orgId),
        eq(production.id, event.productionId),
      ),
    )
    .where(and(eq(event.orgId, orgId), eq(event.id, anchorEventId)));
  if (!anchor) throw new CommandNotFound();
  const { productionId, ensembleId, seasonId } = anchor;
  if (
    !anchor.counts ||
    productionId === null ||
    ensembleId === null ||
    seasonId === null
  ) {
    throw new CommandRejected('event_not_counted');
  }
  return { productionId, ensembleId, seasonId };
}

/** One person's tallies from their facts, given in the events' order (decisions 4–9). */
function tally(
  orgPersonId: string,
  facts: readonly { fact: FactLine; line: EventLine }[],
  rounding: AbsenceRounding,
  steps: readonly { position: number; threshold: string }[],
  atRisk: PolicyEvaluation['atRisk'],
): Person {
  let soFar = '0';
  let projected = '0';
  const expectedEventIds: string[] = [];
  const flagged = new Map<string, number>();
  const absences: Person['absences'] = [];
  for (const { fact, line } of facts) {
    if (fact.expected) expectedEventIds.push(fact.event_id);
    const marked = fact.mark_value_def_id !== null;
    const points = (credit: string | null) =>
      absencePoints({ credit, weight: line.weight, rounding });
    if (line.phase === 'future') {
      // A mark, such as a leave mark, wins over the RSVP.
      const credit = marked
        ? fact.mark_credit
        : projectedCredit(fact.rsvp_value);
      projected = addDecimals(projected, points(credit));
      continue;
    }
    const unmarked = isUnmarked({
      expected: fact.expected,
      past: line.phase === 'past',
      marked,
    });
    if (!marked && !unmarked) continue;
    const cost = points(marked ? fact.mark_credit : '0');
    soFar = addDecimals(soFar, cost);
    if (fact.mark_flag_in_debrief && fact.mark_value_def_id !== null) {
      flagged.set(
        fact.mark_value_def_id,
        (flagged.get(fact.mark_value_def_id) ?? 0) + 1,
      );
    }
    if (unmarked || fact.mark_category === 'absent') {
      absences.push({
        eventId: fact.event_id,
        kind: fact.rsvp_prior ? 'marked' : 'awol',
        unmarked,
        points: cost,
        pointsAfter: soFar,
        stepPosition: stepFor(soFar, steps),
      });
    }
  }
  return {
    orgPersonId,
    expectedEventIds,
    pointsSoFar: soFar,
    pointsProjected: projected,
    pointsTotal: addDecimals(soFar, projected),
    flagged: [...flagged]
      .map(([attendanceValueDefId, count]) => ({ attendanceValueDefId, count }))
      .toSorted((a, b) =>
        a.attendanceValueDefId < b.attendanceValueDefId ? -1 : 1,
      ),
    absences,
    stepPosition: stepFor(soFar, steps),
    atRisk:
      expectedEventIds.length > 0 && isAtRisk({ soFar, projected, ...atRisk }),
  };
}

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
  const now = ctx.clock.now();
  const anchor = await countedAnchor(tx, ctx.orgId, input.anchorEventId);
  const ladder: AttendancePolicy | null = await getAttendancePolicy(
    tx,
    anchor.ensembleId,
  );
  const { absenceRounding: rounding } = await getOrgSettings(tx);
  const kind = ladder?.scope ?? 'production';
  const windowDays = ladder?.windowDays ?? null;
  const atRisk = {
    threshold:
      override.data.atRiskThreshold === undefined
        ? (ladder?.atRiskThreshold ?? null)
        : override.data.atRiskThreshold,
    countsProjected:
      override.data.atRiskCountsProjected ??
      ladder?.atRiskCountsProjected ??
      true,
  };
  const scopeEvents = policyScopeEvents({
    scope: kind,
    anchorEventId: input.anchorEventId,
    at: now,
    windowDays,
  });
  const { rows: lines } = await tx.execute<EventLine>(
    sql`select s.event_id, s.starts_at, s.ends_at, s.weight,
        ${policyPhaseSql(sql`s.starts_at`, sql`s.ends_at`, now)} as phase
      from ${scopeEvents} s order by s.starts_at, s.event_id`,
  );
  const { rows: facts } = await tx.execute<FactLine>(
    sql`select f.org_person_id, f.event_id, f.expected, f.mark_value_def_id, f.mark_category,
        f.mark_credit, f.mark_flag_in_debrief, f.rsvp_value, f.rsvp_prior
      from ${policyFacts({ scopeEvents, at: now, rounding, timeTravel: ctx.timeTravel })} f`,
  );

  const byPerson = new Map<string, Map<string, FactLine>>();
  for (const fact of facts) {
    const own = byPerson.get(fact.org_person_id) ?? new Map<string, FactLine>();
    byPerson.set(fact.org_person_id, own.set(fact.event_id, fact));
  }
  const steps = (ladder?.steps ?? []).map((step, i) => ({
    position: i + 1,
    threshold: step.threshold,
  }));
  return {
    asOf: encodeInstant(now),
    ladder,
    atRisk,
    scope: {
      kind,
      productionId: kind === 'production' ? anchor.productionId : null,
      seasonId: kind === 'season' ? anchor.seasonId : null,
      windowDays,
    },
    events: lines.map((line) => ({
      eventId: line.event_id,
      startsAt: encodeInstant(decodeInstant(line.starts_at)),
      endsAt: encodeInstant(decodeInstant(line.ends_at)),
      weight: line.weight,
      phase: line.phase,
    })),
    people: [...byPerson]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([orgPersonId, own]) =>
        tally(
          orgPersonId,
          lines.flatMap((line) => {
            const fact = own.get(line.event_id);
            return fact ? [{ fact, line }] : [];
          }),
          rounding,
          steps,
          atRisk,
        ),
      ),
  };
}
