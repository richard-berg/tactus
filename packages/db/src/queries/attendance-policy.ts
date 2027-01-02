// SQL builders and the read helper for the attendance policy (#62): which events a ladder's scope
// counts, and who was expected, marked, or answered at each. #119's `AttendanceScore` composes
// `policyFacts()` too. Built only with the `sql` template; every value is a bound parameter. The
// attendance note and the RSVP note are never selected.
//
// Both builders read the current tenant only, and their aliases carry the `ps_` and `pf_` prefixes, so
// a caller's column expression passed as `at` can't be captured by an inner alias.
import type { TimeTravel } from '@tactus/clock';
import {
  normalizeAttendancePolicy,
  type AbsenceRounding,
  AttendancePolicy,
  type EscalationScope,
} from '@tactus/domain';
import { asc, and, eq, type SQL, sql } from 'drizzle-orm';
import type { DbExecutor } from '../facts.ts';
import { rsvp } from '../schema/attendance.ts';
import {
  escalationLadder,
  escalationStep,
} from '../schema/attendance-policy.ts';
import { event, eventType, production } from '../schema/schedule.ts';
import { instantOf, uuidOf, type At, type Ref } from '../sql-values.ts';
import { encodeInstant, type InstantRange } from '../temporal.ts';
import {
  absencePointsSql,
  countedAttendance,
  countsForAttendance,
  recordedAsOf,
  timeTravelFilter,
} from './attendance.ts';
import { effectiveRosterStatuses } from './rosters.ts';
import { effectiveInvitationMode, effectiveWeight } from './schedule.ts';

/**
 * Decision 3: `'past'` once the event has ended, `'in_progress'` from its start, else `'future'`.
 */
export function policyPhaseSql(startsAt: SQL, endsAt: SQL, at: At): SQL {
  const instant = instantOf(at);
  return sql`(case when ${endsAt} <= ${instant} then 'past'
    when ${startsAt} <= ${instant} then 'in_progress' else 'future' end)`;
}

const countedEvent = countsForAttendance(
  { status: sql`ps_event.status`, startsAt: sql`ps_event.starts_at` },
  { tracksAttendance: sql`ps_type.tracks_attendance` },
  {
    state: sql`ps_production.state`,
    cancelledAt: sql`ps_production.cancelled_at`,
  },
);

/**
 * A parenthesized subquery of `(event_id, production_id, starts_at, ends_at, weight)`: the counted
 * events of an `AttendanceScore` scope (#119) that have started by `at`, as `policyFacts()`'s
 * `scopeEvents`. Counted as `policyScopeEvents()` counts them (decision 2), so never standalone ones.
 * `production` takes that production's events; `range` takes those of every production that start in
 * `[from, to)`. A null production or range has none. `orgId` filters every table by tenant.
 */
export function attendanceScoreEvents(opts: {
  scope: { production: string | null } | { range: InstantRange | null };
  at: At;
  orgId: SQL;
}): SQL {
  const bound = (at: InstantRange['to']) =>
    sql`${at ? encodeInstant(at) : null}::timestamptz`;
  let within: SQL;
  if ('production' in opts.scope) {
    within = sql`ps_event.production_id = ${opts.scope.production}::uuid`;
  } else {
    const from = bound(opts.scope.range?.from ?? null);
    const to = bound(opts.scope.range?.to ?? null);
    within = sql`${from} is not null and ps_event.starts_at >= ${from}
      and (${to} is null or ps_event.starts_at < ${to})`;
  }
  const weight = effectiveWeight(
    { weightOverride: sql`ps_event.weight_override` },
    { defaultWeight: sql`ps_type.default_weight` },
  );
  return sql`(select ps_event.id as event_id, ps_event.production_id, ps_event.starts_at,
      ps_event.ends_at, ${weight} as weight
    from ${event} ps_event
    join ${production} ps_production
      on ps_production.org_id = ps_event.org_id and ps_production.id = ps_event.production_id
    join ${eventType} ps_type
      on ps_type.org_id = ps_event.org_id and ps_type.id = ps_event.event_type_id
    where ps_event.org_id = ${opts.orgId} and ps_production.org_id = ${opts.orgId}
      and ps_type.org_id = ${opts.orgId}
      and ${countedEvent}
      and ps_event.starts_at <= ${instantOf(opts.at)} and ${within})`;
}

/**
 * A parenthesized subquery of `(event_id, production_id, starts_at, ends_at, weight, mandatory)`: the counted
 * events of a ladder's scope around the anchor event (decisions 2 and 10). Counted events belong
 * to productions in the anchor's ensemble and pass `countsForAttendance()`, including its
 * production cancellation cutoff.
 * - `production`: the anchor's production's.
 * - `season`: those of every production in the anchor's production's season.
 * - `rolling_window`: those starting in `[at − windowDays days, at]`; a day is 24 hours.
 *
 * `at` and `windowDays` matter only to `rolling_window`. A standalone or unseen anchor has no events.
 */
export function policyScopeEvents(opts: {
  scope: EscalationScope;
  anchorEventId: Ref;
  at: At;
  windowDays: number | null;
}): SQL {
  const anchor = uuidOf(opts.anchorEventId);
  const at = instantOf(opts.at);
  const within = {
    production: sql`ps_event.production_id = ps_anchor.production_id`,
    season: sql`ps_production.season_id = ps_anchor_production.season_id`,
    rolling_window: sql`ps_event.starts_at between
      ${at} - make_interval(hours => 24 * ${opts.windowDays}::int) and ${at}`,
  }[opts.scope];
  const weight = effectiveWeight(
    { weightOverride: sql`ps_event.weight_override` },
    { defaultWeight: sql`ps_type.default_weight` },
  );
  const mode = effectiveInvitationMode(
    { invitationModeOverride: sql`ps_event.invitation_mode_override` },
    { invitationModeOverride: sql`ps_production.invitation_mode_override` },
    { defaultInvitationMode: sql`ps_type.default_invitation_mode` },
  );
  return sql`(select ps_event.id as event_id, ps_event.production_id, ps_event.starts_at,
      ps_event.ends_at, ${weight} as weight, ${mode} = 'must_attend' as mandatory
    from ${event} ps_anchor
    join ${production} ps_anchor_production
      on ps_anchor_production.org_id = ps_anchor.org_id
      and ps_anchor_production.id = ps_anchor.production_id
    join ${production} ps_production
      on ps_production.org_id = ps_anchor.org_id
      and ps_production.ensemble_id = ps_anchor_production.ensemble_id
    join ${event} ps_event
      on ps_event.org_id = ps_production.org_id and ps_event.production_id = ps_production.id
    join ${eventType} ps_type
      on ps_type.org_id = ps_event.org_id and ps_type.id = ps_event.event_type_id
    where ps_anchor.org_id = public.tactus_org_id() and ps_anchor.id = ${anchor}
      and ${countedEvent} and ${within})`;
}

/**
 * A parenthesized subquery with one row per `(org_person_id, event_id)` of `scopeEvents` where the
 * person is expected (effectively `on_roster` at the event's start, decision 1) or has a mark visible
 * at `at`: `org_person_id`, `event_id`, `expected`, `phase`, `weight`, `mark_value_def_id`,
 * `mark_category`, `mark_credit`, `mark_flag_in_debrief`, `mark_source`, `mark_points`, `rsvp_value`,
 * `rsvp_prior`, and `rsvp_source`. The `mark_*` columns are NULL with no visible mark, and `rsvp_value`
 * and `rsvp_source` with no visible RSVP.
 *
 * Reports pass the request's `timeTravel` (null for live reads). Explicit as-of queries such as
 * audience scores omit it to filter at `at`. Imported RSVPs are always visible. `rsvp_prior`
 * (decision 6) is true for a visible `no` whose value was set by the event's start, or imported.
 * `at` may be a column expression (join this `LATERAL` then). `orgPersonId` keeps one person's rows,
 * and `orgId` filters every table by tenant explicitly.
 */
export function policyFacts(opts: {
  scopeEvents: SQL;
  at: At;
  timeTravel?: TimeTravel | null;
  rounding: AbsenceRounding | SQL;
  orgPersonId?: string | SQL;
  orgId?: SQL;
}): SQL {
  const filters = {
    ...(opts.orgPersonId === undefined
      ? {}
      : { orgPersonId: opts.orgPersonId }),
    ...(opts.orgId === undefined ? {} : { orgId: opts.orgId }),
  };
  const marks = countedAttendance({ rounding: opts.rounding, ...filters });
  const statuses = effectiveRosterStatuses({
    eventId: sql`pf_event.event_id`,
    ...filters,
  });
  const visible = (table: Parameters<typeof recordedAsOf>[0]) =>
    opts.timeTravel === undefined
      ? recordedAsOf(table, opts.at)
      : (timeTravelFilter(table, opts.timeTravel) ?? sql`true`);
  const markAsOf = visible({
    recordedAt: sql`pf_counted.recorded_at`,
    attendanceValueDefId: sql`pf_counted.attendance_value_def_id`,
  });
  const rsvpAsOf = visible({
    recordedAt: sql`pf_rsvp.recorded_at`,
    value: sql`pf_rsvp.value`,
    source: sql`pf_rsvp.source`,
  });
  return sql`(select pf_row.org_person_id, pf_event.event_id, pf_row.expected,
      ${policyPhaseSql(sql`pf_event.starts_at`, sql`pf_event.ends_at`, opts.at)} as phase,
      pf_event.weight, pf_row.mark_value_def_id, pf_row.mark_category, pf_row.mark_credit,
      pf_row.mark_flag_in_debrief, pf_row.mark_source, pf_row.mark_points,
      pf_rsvp.value as rsvp_value,
      coalesce(pf_rsvp.value = 'no'
        and (coalesce(pf_rsvp.answer_imported, pf_rsvp.source = 'import')
          or coalesce(pf_rsvp.answer_changed_at, pf_rsvp.recorded_at) <= pf_event.starts_at), false)
        as rsvp_prior,
      pf_rsvp.source as rsvp_source
    from ${opts.scopeEvents} pf_event
    join lateral (
      select coalesce(pf_expected.org_person_id, pf_mark.org_person_id) as org_person_id,
        pf_expected.org_person_id is not null as expected,
        pf_mark.attendance_value_def_id as mark_value_def_id,
        pf_mark.category as mark_category, pf_mark.credit as mark_credit,
        pf_mark.flag_in_debrief as mark_flag_in_debrief, pf_mark.source as mark_source,
        pf_mark.absence_points as mark_points
      from (select pf_status.org_person_id from ${statuses} pf_status
          where pf_status.category = 'on_roster') pf_expected
      full join (select pf_counted.* from ${marks} pf_counted
          where pf_counted.event_id = pf_event.event_id and ${markAsOf}) pf_mark
        on pf_mark.org_person_id = pf_expected.org_person_id
    ) pf_row on true
    left join ${rsvp} pf_rsvp
      on pf_rsvp.org_id = ${opts.orgId ?? sql`public.tactus_org_id()`} and pf_rsvp.event_id = pf_event.event_id
      and pf_rsvp.org_person_id = pf_row.org_person_id and ${rsvpAsOf})`;
}

/**
 * A parenthesized subquery of `(org_person_id, event_id, weight, credit, points)`: the `policyFacts()`
 * rows that score so far (decision 4). A visible mark scores its own credit (NULL: not counted) and
 * points; an expected person with no mark at a past event has an unmarked absence, credit 0. An
 * in-progress or future event without a mark scores nothing. `scopeEvents` must hold no future event
 * for this to be "so far": a mark on one would score.
 */
export function policyScores(opts: Parameters<typeof policyFacts>[0]): SQL {
  const unmarked = absencePointsSql(
    sql`0::numeric`,
    sql`pf_fact.weight`,
    opts.rounding,
  );
  return sql`(select pf_fact.org_person_id, pf_fact.event_id, pf_fact.weight,
      case when pf_fact.mark_value_def_id is null then 0::numeric
        else pf_fact.mark_credit end as credit,
      case when pf_fact.mark_value_def_id is null then ${unmarked}
        else pf_fact.mark_points end as points
    from ${policyFacts(opts)} pf_fact
    where pf_fact.mark_value_def_id is not null
      or (pf_fact.expected and pf_fact.phase = 'past'))`;
}

/** The legacy projection. Use only for edit deduplication and rollback checks. */
export async function getConfiguredAttendancePolicy(
  db: DbExecutor,
  ensembleId: string,
): Promise<AttendancePolicy | null> {
  // One statement, so a concurrent replacement can't mix two ladders' rows.
  const rows = await db
    .select({ ladder: escalationLadder, step: escalationStep })
    .from(escalationLadder)
    .leftJoin(
      escalationStep,
      and(
        eq(escalationStep.orgId, escalationLadder.orgId),
        eq(escalationStep.ladderId, escalationLadder.id),
      ),
    )
    .where(
      and(
        eq(escalationLadder.orgId, sql`public.tactus_org_id()`),
        eq(escalationLadder.ensembleId, ensembleId),
      ),
    )
    .orderBy(asc(escalationStep.position));
  const ladder = rows[0]?.ladder;
  if (!ladder) return null;
  return normalizeAttendancePolicy({
    id: ladder.id,
    ensembleId: ladder.ensembleId,
    name: ladder.name,
    scope: ladder.scope as EscalationScope,
    windowDays: ladder.windowDays,
    atRiskThreshold: ladder.atRiskThreshold,
    atRiskCountsProjected: ladder.atRiskCountsProjected,
    steps: rows.flatMap(({ step }) =>
      step === null
        ? []
        : [
            {
              threshold: step.threshold,
              name: step.name,
              guidance: step.guidance,
            },
          ],
    ),
  });
}

/** Existing settings were preserved on upgrade, but no prior definitions were recorded. */
export class PolicyHistoryUnavailable extends Error {
  constructor() {
    super('Attendance policy history is unavailable');
  }
}

/** Compare only versions recorded by the browsing instant, even when scheduled. */
export async function attendancePolicyByVersion(
  db: DbExecutor,
  ensembleId: string,
  versionId: string,
  recordedBy: At = sql`current_setting('tactus.now')::timestamptz`,
) {
  const {
    rows: [row],
  } = await db.execute<{ definition: unknown }>(sql`
    select v.definition from public.attendance_policy_version v
    join public.escalation_ladder l on l.org_id=v.org_id and l.id=v.ladder_id
    where v.org_id=public.tactus_org_id() and l.ensemble_id=${ensembleId}::uuid
      and v.id=${versionId}::uuid and v.recorded_at <= ${instantOf(recordedBy)}`);
  return row
    ? normalizeAttendancePolicy(AttendancePolicy.parse(row.definition))
    : null;
}

/**
 * Use the evaluation instant. Production-scoped edits apply to new productions
 * and explicitly adopted ones. Unknown creation times count as existing.
 * A backdated change cannot automatically adopt productions already created
 * when it was saved. Scheduled changes wait for the effective instant.
 */
export async function getAttendancePolicy(
  db: DbExecutor,
  ensembleId: string,
  timeTravel: TimeTravel | null = null,
  productionId?: string,
): Promise<AttendancePolicy | null> {
  const at = timeTravel
    ? instantOf(timeTravel.instant)
    : sql`current_setting('tactus.now')::timestamptz`;
  const applies =
    productionId === undefined
      ? sql`true`
      : sql`(
    v.definition->>'scope' <> 'production'
    or v.revision = 1
    or exists (
      select 1 from public.attendance_policy_adoption a
      where a.org_id=v.org_id and a.version_id=v.id and a.production_id=${productionId}::uuid
    )
    or exists (
      select 1 from public.domain_event e
      where e.org_id=v.org_id and e.type='production.created'
        and e.payload->>'productionId'=${productionId}::uuid::text
        and e.occurred_at >= greatest(v.effective_at, v.recorded_at)
    )
  )`;
  const {
    rows: [row],
  } = await db.execute<{ definition: unknown; unavailable: boolean }>(sql`
    with versions as (
      select v.*
      from public.attendance_policy_version v
      join public.escalation_ladder l on l.org_id=v.org_id and l.id=v.ladder_id
      where v.org_id=public.tactus_org_id() and l.ensemble_id=${ensembleId}::uuid
    )
    select (exists(select 1 from versions where baseline and effective_at > ${at})
      or (not exists(select 1 from versions) and exists(
        select 1 from public.escalation_ladder l
        where l.org_id=public.tactus_org_id() and l.ensemble_id=${ensembleId}::uuid
      ))) as unavailable,
      (select v.definition from versions v where v.effective_at <= ${at} and ${applies}
       order by v.effective_at desc, v.revision desc limit 1) as definition`);
  if (!row || row.unavailable) throw new PolicyHistoryUnavailable();
  return row.definition
    ? normalizeAttendancePolicy(AttendancePolicy.parse(row.definition))
    : null;
}
