// SQL builders and the read helper for the attendance policy (#62): which events a ladder's scope
// counts, and who was expected, marked, or answered at each. #119's `AttendanceScore` composes
// `policyFacts()` too. Built only with the `sql` template; every value is a bound parameter. The
// attendance note and the RSVP note are never selected.
//
// Both builders read the current tenant only, and their aliases carry the `ps_` and `pf_` prefixes, so
// a caller's column expression passed as `at` can't be captured by an inner alias.
import {
  addDecimals,
  type AbsenceRounding,
  type AttendancePolicy,
  type EscalationScope,
} from '@tactus/domain';
import { asc, and, eq, is, SQL, sql } from 'drizzle-orm';
import type { DbExecutor } from '../facts.ts';
import { rsvp } from '../schema/attendance.ts';
import {
  escalationLadder,
  escalationStep,
} from '../schema/attendance-policy.ts';
import { event, eventType, production } from '../schema/schedule.ts';
import { encodeInstant } from '../temporal.ts';
import { countedAttendance, recordedAsOf } from './attendance.ts';
import { effectiveRosterStatuses, type At, type Ref } from './rosters.ts';
import { effectiveWeight } from './schedule.ts';

const instantOf = (at: At): SQL =>
  is(at, SQL) ? at : sql`${encodeInstant(at)}::timestamptz`;

/**
 * Decision 3: `'past'` once the event has ended, `'in_progress'` from its start, else `'future'`.
 */
export function policyPhaseSql(startsAt: SQL, endsAt: SQL, at: At): SQL {
  const instant = instantOf(at);
  return sql`(case when ${endsAt} <= ${instant} then 'past'
    when ${startsAt} <= ${instant} then 'in_progress' else 'future' end)`;
}

/**
 * A parenthesized subquery of `(event_id, production_id, starts_at, ends_at, weight)`: the counted
 * events of a ladder's scope around the anchor event (decisions 2 and 10). Counted events are
 * non-cancelled events of productions in the anchor's ensemble whose type tracks attendance, so never
 * standalone ones.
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
  const anchor = is(opts.anchorEventId, SQL)
    ? opts.anchorEventId
    : sql`${opts.anchorEventId}::uuid`;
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
  return sql`(select ps_event.id as event_id, ps_event.production_id, ps_event.starts_at,
      ps_event.ends_at, ${weight} as weight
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
      and ps_event.status <> 'cancelled' and ps_type.tracks_attendance and ${within})`;
}

/**
 * A parenthesized subquery with one row per `(org_person_id, event_id)` of `scopeEvents` where the
 * person is expected (effectively `on_roster` at the event's start, decision 1) or has a mark visible
 * at `at`: `org_person_id`, `event_id`, `expected`, `phase`, `weight`, `mark_value_def_id`,
 * `mark_category`, `mark_credit`, `mark_flag_in_debrief`, `mark_source`, `mark_points`, `rsvp_value`,
 * `rsvp_prior`, and `rsvp_source`. The `mark_*` columns are NULL with no visible mark, and `rsvp_value`
 * and `rsvp_source` with no visible RSVP.
 *
 * Marks and RSVPs are visible by `recordedAsOf()` at `at`, so imported RSVPs always are. `rsvp_prior`
 * (decision 6) is true for a visible `no` that was recorded by the event's start, or imported.
 * `at` may be a column expression (join this `LATERAL` then).
 */
export function policyFacts(opts: {
  scopeEvents: SQL;
  at: At;
  rounding: AbsenceRounding | SQL;
}): SQL {
  const marks = countedAttendance({ rounding: opts.rounding });
  const statuses = effectiveRosterStatuses({
    eventId: sql`pf_event.event_id`,
  });
  const markAsOf = recordedAsOf(
    {
      recordedAt: sql`pf_counted.recorded_at`,
      attendanceValueDefId: sql`pf_counted.attendance_value_def_id`,
    },
    instantOf(opts.at),
  );
  const rsvpAsOf = recordedAsOf(
    {
      recordedAt: sql`pf_rsvp.recorded_at`,
      value: sql`pf_rsvp.value`,
      source: sql`pf_rsvp.source`,
    },
    instantOf(opts.at),
  );
  return sql`(select pf_row.org_person_id, pf_event.event_id, pf_row.expected,
      ${policyPhaseSql(sql`pf_event.starts_at`, sql`pf_event.ends_at`, opts.at)} as phase,
      pf_event.weight, pf_row.mark_value_def_id, pf_row.mark_category, pf_row.mark_credit,
      pf_row.mark_flag_in_debrief, pf_row.mark_source, pf_row.mark_points,
      pf_rsvp.value as rsvp_value,
      coalesce(pf_rsvp.value = 'no'
        and (pf_rsvp.source = 'import' or pf_rsvp.recorded_at <= pf_event.starts_at), false)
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
      on pf_rsvp.org_id = public.tactus_org_id() and pf_rsvp.event_id = pf_event.event_id
      and pf_rsvp.org_person_id = pf_row.org_person_id and ${rsvpAsOf})`;
}

/** `'3.00'` as `'3'`, so a stored threshold reads back as it was written. */
const normalized = (value: string) => addDecimals(value, '0');

/** The ensemble's ladder in the current tenant with its steps, or null. */
export async function getAttendancePolicy(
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
  return {
    id: ladder.id,
    ensembleId: ladder.ensembleId,
    name: ladder.name,
    scope: ladder.scope as EscalationScope,
    windowDays: ladder.windowDays,
    atRiskThreshold:
      ladder.atRiskThreshold === null
        ? null
        : normalized(ladder.atRiskThreshold),
    atRiskCountsProjected: ladder.atRiskCountsProjected,
    steps: rows.flatMap(({ step }) =>
      step === null
        ? []
        : [
            {
              threshold: normalized(step.threshold),
              name: step.name,
              guidance: step.guidance,
            },
          ],
    ),
  };
}
