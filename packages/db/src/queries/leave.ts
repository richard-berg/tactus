// SQL builders for leave (#117): the one definition of "on approved leave" (as of an instant, K8) for
// #69's reminder suppression and #62's projections, and of the events a leave covers (decision 2).
// Built only with the `sql` template; every value, the time zone included, is a bound parameter.
import type { Temporal } from '@tactus/clock';
import { is, SQL, sql } from 'drizzle-orm';
import { overlaps } from '../facts.ts';
import { leave } from '../schema/attendance.ts';
import { event, eventType } from '../schema/schedule.ts';
import { encodeInstant, type InstantRange } from '../temporal.ts';
import { effectiveRosterStatuses, type Ref } from './rosters.ts';

const ref = (value: Ref): SQL => (is(value, SQL) ? value : sql`${value}::uuid`);

const instantOf = (at: Temporal.Instant | SQL): SQL =>
  is(at, SQL) ? at : sql`${encodeInstant(at)}::timestamptz`;

/**
 * A leave's inclusive dates as `[starts_at, ends_at)` instants in `timeZone` (decision 1): the start
 * of `starts_on` to the start of the day after `ends_on`, the SQL twin of `dateRangeToInstants()`.
 */
function leaveInstants(alias: string, timeZone: string) {
  const zone = sql`${timeZone}::text`;
  const table = sql.identifier(alias);

  const startOfDay = (date: SQL) => {
    // Postgres picks the later midnight when clocks go back. Try the previous local noon's
    // offset first, regardless of the size of the rollback. If that instant doesn't map back
    // to midnight (e.g. a DST gap or an earlier offset change), use the usual conversion.
    const midnight = sql`(${date})::timestamp`;
    const candidate = sql`(((${midnight} - interval '12 hours') at time zone ${zone}) + interval '12 hours')`;
    return sql`(case when (${candidate} at time zone ${zone}) = ${midnight}
      then ${candidate} else ${midnight} at time zone ${zone} end)`;
  };

  return {
    startsAt: startOfDay(sql`${table}.starts_on`),
    endsAt: startOfDay(sql`${table}.ends_on + 1`),
  };
}

/**
 * A parenthesized subquery of `(leave_id, org_person_id, starts_at, ends_at)`: the leaves approved
 * **as of `asOf`** (decision 8, K8), whatever their status is now: `approved_at <= asOf` and not ended
 * by then. A leave still requested at `asOf` isn't here, even if it was approved later. Instants come
 * from the dates in `timeZone` (read it from the org). `overlapping` keeps only the leaves whose range
 * overlaps it.
 */
export function approvedLeaves(opts: {
  timeZone: string;
  asOf: Temporal.Instant | SQL;
  orgPersonId?: Ref;
  overlapping?: InstantRange | SQL;
}): SQL {
  const { startsAt, endsAt } = leaveInstants('al_leave', opts.timeZone);
  const asOf = instantOf(opts.asOf);
  return sql`(select al_leave.id as leave_id, al_leave.org_person_id,
      ${startsAt} as starts_at, ${endsAt} as ends_at
    from ${leave} al_leave
    where al_leave.approved_at <= ${asOf}
      and (al_leave.ended_at is null or al_leave.ended_at > ${asOf})
      ${opts.orgPersonId === undefined ? sql`` : sql`and al_leave.org_person_id = ${ref(opts.orgPersonId)}`}
      ${
        opts.overlapping === undefined
          ? sql``
          : sql`and ${overlaps(sql`tstzrange(${startsAt}, ${endsAt})`, opts.overlapping)}`
      })`;
}

/**
 * Whether the person was on approved leave at any point of `during` (such as the day a reminder rule
 * fires), as of `asOf` (K8: `asOf` is required, so no caller can forget it). For #69 and #62.
 */
export function onApprovedLeave(
  orgPersonId: Ref,
  during: InstantRange | SQL,
  timeZone: string,
  asOf: Temporal.Instant | SQL,
): SQL<boolean> {
  return sql<boolean>`exists (select from ${approvedLeaves({ timeZone, asOf, orgPersonId, overlapping: during })} oal)`;
}

/**
 * A parenthesized subquery of `event_id`: the events a leave covers (decision 2), whatever its status.
 * An event is covered if its `[starts_at, ends_at)` overlaps the leave's range in `timeZone`, it isn't
 * cancelled, its type tracks attendance, and the person's effective roster category for it
 * (`effectiveRosterStatuses()`, at the event's start) is `on_roster`. Standalone events never are.
 */
export function leaveCoveredEvents(leaveId: Ref, timeZone: string): SQL {
  const { startsAt, endsAt } = leaveInstants('lce_leave', timeZone);
  const statuses = effectiveRosterStatuses({
    eventId: sql`lce_event.id`,
    orgPersonId: sql`lce_leave.org_person_id`,
  });
  return sql`(select lce_event.id as event_id
    from ${leave} lce_leave
    join ${event} lce_event on lce_event.org_id = lce_leave.org_id
      and tstzrange(lce_event.starts_at, lce_event.ends_at) && tstzrange(${startsAt}, ${endsAt})
    join ${eventType} lce_type on lce_type.org_id = lce_event.org_id
      and lce_type.id = lce_event.event_type_id
    join lateral ${statuses} lce_status on true
    where lce_leave.id = ${ref(leaveId)}
      and lce_event.status <> 'cancelled' and lce_type.tracks_attendance
      and lce_status.category = 'on_roster')`;
}
