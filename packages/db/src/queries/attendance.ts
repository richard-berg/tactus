// SQL builders for RSVPs and attendance (#34): the exact absence-point and credit arithmetic (the SQL
// twins of `absencePoints()` and `weightedCredit()` in @tactus/domain), the counted-marks subquery #62
// and #119 sum, and `recordedAsOf()`, the one definition of "recorded by this instant" (K6). Built
// only with the `sql` template; every value is a bound parameter.
import type { Temporal, TimeTravel } from '@tactus/clock';
import type { AbsenceRounding } from '@tactus/domain';
import { is, SQL, sql, type SQLWrapper } from 'drizzle-orm';
import { attendance, attendanceValueDef } from '../schema/attendance.ts';
import { orgSettings } from '../schema/people.ts';
import { event, eventType, production } from '../schema/schedule.ts';
import { encodeInstant } from '../temporal.ts';
import { effectiveWeight } from './schedule.ts';

const roundingOf = (rounding: AbsenceRounding | SQLWrapper) =>
  typeof rounding === 'string' ? sql`${rounding}::text` : rounding;

/**
 * `(1 − credit) × weight` in `numeric`, floored when `rounding` is `'floor'`; 0 when credit is NULL.
 * `rounding` is bound, or an SQL expression such as the org setting's column.
 */
export function absencePointsSql(
  credit: SQLWrapper,
  weight: SQLWrapper,
  rounding: AbsenceRounding | SQLWrapper,
): SQL<string> {
  return sql<string>`(case when ${credit} is null then 0::numeric
    when ${roundingOf(rounding)} = 'floor' then floor((1 - ${credit}) * ${weight})
    else (1 - ${credit}) * ${weight} end)`;
}

/** `credit × weight` in `numeric`, NULL when credit is NULL (excluded from the count). */
export function weightedCreditSql(
  credit: SQLWrapper,
  weight: SQLWrapper,
): SQL<string | null> {
  return sql<string | null>`(${credit} * ${weight})`;
}

/**
 * Marks and policy scopes share this cutoff (#185). A cancelled production keeps only events
 * that started before cancellation. A standalone event has no production cutoff, though policy
 * scopes separately require a production.
 */
export function countsForAttendance(
  e: { status: SQLWrapper; startsAt: SQLWrapper },
  t: { tracksAttendance: SQLWrapper },
  p: { state: SQLWrapper; cancelledAt: SQLWrapper },
): SQL<boolean> {
  return sql<boolean>`(${e.status} <> 'cancelled' and ${t.tracksAttendance}
    and (${p.state} is distinct from 'cancelled'
      or (${p.cancelledAt} is not null and ${e.startsAt} < ${p.cancelledAt})))`;
}

/**
 * A parenthesized subquery of the counted marks, one row per mark: `org_person_id`, `event_id`,
 * `attendance_value_def_id`, `category`, `credit`, `weight` (the event's effective weight),
 * `absence_points`, `weighted_credit`, `flag_in_debrief`, `source`, and `recorded_at`. Only marks on
 * events passing `countsForAttendance()` count (decision 6). An expected person with no mark
 * isn't here (#62 adds the unmarked absences). `rounding` defaults to the tenant's
 * `org_settings.absence_rounding`.
 */
export function countedAttendance(
  opts: {
    eventId?: string;
    orgPersonId?: string | SQL;
    rounding?: AbsenceRounding | SQLWrapper;
    /** Filters every table by tenant explicitly, on top of RLS. */
    orgId?: SQL;
  } = {},
): SQL {
  const weight = effectiveWeight(
    { weightOverride: sql`e.weight_override` },
    { defaultWeight: sql`t.default_weight` },
  );
  const rounding =
    opts.rounding ??
    sql`(select s.absence_rounding from ${orgSettings} s where s.org_id = a.org_id)`;
  const counts = countsForAttendance(
    { status: sql`e.status`, startsAt: sql`e.starts_at` },
    { tracksAttendance: sql`t.tracks_attendance` },
    { state: sql`ca_prod.state`, cancelledAt: sql`ca_prod.cancelled_at` },
  );
  const credit = sql`d.credit`;
  const tenant =
    opts.orgId === undefined
      ? sql``
      : sql`and a.org_id = ${opts.orgId} and e.org_id = ${opts.orgId}
        and t.org_id = ${opts.orgId} and d.org_id = ${opts.orgId}`;
  return sql`(select a.org_person_id, a.event_id, a.attendance_value_def_id, d.category, d.credit,
      ${weight} as weight,
      ${absencePointsSql(credit, weight, rounding)} as absence_points,
      ${weightedCreditSql(credit, weight)} as weighted_credit,
      d.flag_in_debrief, a.source, a.recorded_at
    from ${attendance} a
    join ${event} e on e.org_id = a.org_id and e.id = a.event_id
    join ${eventType} t on t.org_id = e.org_id and t.id = e.event_type_id
    join ${attendanceValueDef} d on d.org_id = a.org_id and d.id = a.attendance_value_def_id
    left join ${production} ca_prod on ca_prod.org_id = e.org_id and ca_prod.id = e.production_id
      ${opts.orgId === undefined ? sql`` : sql`and ca_prod.org_id = ${opts.orgId}`}
    where ${counts}
      ${tenant}
      ${opts.eventId === undefined ? sql`` : sql`and a.event_id = ${opts.eventId}`}
      ${opts.orgPersonId === undefined ? sql`` : sql`and a.org_person_id = ${opts.orgPersonId}`})`;
}

/**
 * The only definition of "recorded by `at`" (K6): `recorded_at <= at`, and for `rsvp` also every
 * `import` row, which has no history and shows its final value at every instant (X1). #59's
 * `timeTravelFilter()` wraps it. `at` may be an SQL expression.
 */
export function recordedAsOf(
  table: { recordedAt: SQLWrapper } & (
    | { value: SQLWrapper; source: SQLWrapper }
    | { attendanceValueDefId: SQLWrapper }
  ),
  at: Temporal.Instant | SQL,
): SQL {
  const instant = is(at, SQL) ? at : sql`${encodeInstant(at)}::timestamptz`;
  const recorded = sql`${table.recordedAt} <= ${instant}`;
  return 'value' in table
    ? sql`(${recorded} or ${table.source} = 'import')`
    : sql`(${recorded})`;
}

/** Live reads omit the cutoff so clock skew cannot hide a just-committed write. */
export function timeTravelFilter(
  table: Parameters<typeof recordedAsOf>[0],
  timeTravel: TimeTravel | null,
): SQL | undefined {
  return timeTravel === null
    ? undefined
    : recordedAsOf(table, timeTravel.instant);
}
