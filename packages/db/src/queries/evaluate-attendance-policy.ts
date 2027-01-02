// Shared by the command read API and report planning. Keep the exact same tally in both paths.
import type { Clock, TimeTravel } from '@tactus/clock';
import {
  absencePoints,
  addDecimals,
  AttendancePolicyOverride,
  compileAttendanceConditions,
  type AttendanceConditionFact,
  type AttendanceCondition,
  isAtRisk,
  isUnmarked,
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
import type { DbExecutor as ReadTx } from '../facts.ts';
import { getOrgSettings } from '../people.ts';
import { event, eventType, production } from '../schema/schedule.ts';
import { decodeInstant, encodeInstant } from '../temporal.ts';
import { countsForAttendance } from './attendance.ts';
import {
  getAttendancePolicy,
  attendancePolicyByVersion,
  policyFacts,
  policyPhaseSql,
  policyScopeEvents,
} from './attendance-policy.ts';

type EventLine = {
  event_id: string;
  starts_at: string;
  ends_at: string;
  weight: string;
  mandatory: boolean;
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
  if (!anchor) return null;
  const { productionId, ensembleId, seasonId } = anchor;
  if (
    !anchor.counts ||
    productionId === null ||
    ensembleId === null ||
    seasonId === null
  ) {
    return 'event_not_counted' as const;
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
  explain: ReturnType<typeof compileAttendanceConditions> | undefined,
): Person {
  let soFar = '0';
  let projected = '0';
  const expectedEventIds: string[] = [];
  const flagged = new Map<string, number>();
  const absences: Person['absences'] = [];
  const scored: AttendanceConditionFact[] = [];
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
    const credit = marked ? fact.mark_credit : '0';
    const cost = points(credit);
    soFar = addDecimals(soFar, cost);
    if (fact.mark_flag_in_debrief && fact.mark_value_def_id !== null) {
      flagged.set(
        fact.mark_value_def_id,
        (flagged.get(fact.mark_value_def_id) ?? 0) + 1,
      );
    }
    const absence: AttendanceConditionFact['absence'] =
      unmarked || fact.mark_category === 'absent'
        ? { kind: fact.rsvp_prior ? 'marked' : 'awol', unmarked }
        : null;
    if (explain) {
      scored.push({
        eventId: fact.event_id,
        credit,
        weight: line.weight,
        points: cost,
        mandatory: line.mandatory,
        absence,
      });
    }
    if (absence) {
      absences.push({
        eventId: fact.event_id,
        ...absence,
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
    ...(explain ? { conditions: explain(scored, soFar) } : {}),
    stepPosition: stepFor(soFar, steps),
    atRisk:
      expectedEventIds.length > 0 && isAtRisk({ soFar, projected, ...atRisk }),
  };
}

/**
 * Evaluate a counted event in the current tenant. Callers translate missing and
 * non-counted events into their own errors. The command API also maps validation issues.
 */
export async function evaluateAttendancePolicy(
  tx: ReadTx,
  ctx: { clock: Clock; timeTravel: TimeTravel | null; orgId: string },
  input: {
    versionId?: string;
    anchorEventId: string;
    conditions?: readonly AttendanceCondition[];
    override?: {
      atRiskThreshold?: string | null;
      atRiskCountsProjected?: boolean;
    };
  },
): Promise<PolicyEvaluation | 'event_not_counted' | null> {
  const override = AttendancePolicyOverride.parse(input.override ?? {});
  const explain =
    input.conditions === undefined
      ? undefined
      : compileAttendanceConditions(input.conditions);
  const now = ctx.clock.now();
  const anchor = await countedAnchor(tx, ctx.orgId, input.anchorEventId);
  if (!anchor || anchor === 'event_not_counted') return anchor;
  const ladder: AttendancePolicy | null =
    input.versionId !== undefined
      ? await attendancePolicyByVersion(
          tx,
          anchor.ensembleId,
          input.versionId,
          now,
        )
      : await getAttendancePolicy(
          tx,
          anchor.ensembleId,
          { instant: now },
          anchor.productionId,
        );
  if (input.versionId !== undefined && !ladder) return null;
  const { absenceRounding: rounding } = await getOrgSettings(tx);
  const kind = ladder?.scope ?? 'production';
  const windowDays = ladder?.windowDays ?? null;
  const atRisk = {
    threshold:
      override.atRiskThreshold === undefined
        ? (ladder?.atRiskThreshold ?? null)
        : override.atRiskThreshold,
    countsProjected:
      override.atRiskCountsProjected ?? ladder?.atRiskCountsProjected ?? true,
  };
  const scopeEvents = policyScopeEvents({
    scope: kind,
    anchorEventId: input.anchorEventId,
    at: now,
    windowDays,
  });
  const { rows: lines } = await tx.execute<EventLine>(
    sql`select s.event_id, s.starts_at, s.ends_at, s.weight, s.mandatory,
        ${policyPhaseSql(sql`s.starts_at`, sql`s.ends_at`, now)} as phase
      from ${scopeEvents} s order by s.starts_at, s.event_id`,
  );
  const { rows: facts } = await tx.execute<FactLine>(
    sql`select f.org_person_id, f.event_id, f.expected, f.mark_value_def_id, f.mark_category,
        f.mark_credit, f.mark_flag_in_debrief, f.rsvp_value, f.rsvp_prior
      from ${policyFacts({ scopeEvents, at: now, rounding, timeTravel: ctx.timeTravel, orgId: sql`${ctx.orgId}::uuid` })} f`,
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
          explain,
        ),
      ),
  };
}
