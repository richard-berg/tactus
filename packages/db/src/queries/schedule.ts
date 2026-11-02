// SQL builders for the schedule tables (#32): the one definition of an event's effective weight and
// invitation mode, and of a production's derived dates (X4, K9). For #33's effective section, #34's
// absence points, #37's `ProdRef` resolution, #38's audiences, and #119's `Performed` / `AtFact`.
// Built only with the `sql` template; every value is a bound parameter.
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { event } from '../schema/schedule.ts';

/**
 * `coalesce(event.weight_override, event_type.default_weight)`: the event's weight as an exact
 * `numeric(5,2)`, which Drizzle reads as a decimal string such as `'2.00'`. Pass the tables or their
 * aliases, joined in the outer query.
 */
export function effectiveWeight(
  e: { weightOverride: SQLWrapper },
  t: { defaultWeight: SQLWrapper },
): SQL<string> {
  return sql<string>`coalesce(${e.weightOverride}, ${t.defaultWeight})`;
}

/**
 * The first non-NULL of the event's override, its production's override, and its type's default
 * (event > production > event type). Left-join the production, so a standalone event's is NULL. The
 * SQL twin of `effectiveInvitationMode()` in `@tactus/domain`.
 */
export function effectiveInvitationMode(
  e: { invitationModeOverride: SQLWrapper },
  p: { invitationModeOverride: SQLWrapper },
  t: { defaultInvitationMode: SQLWrapper },
): SQL<string> {
  return sql<string>`coalesce(${e.invitationModeOverride}, ${p.invitationModeOverride}, ${t.defaultInvitationMode})`;
}

/**
 * A parenthesized subquery of `(production_id, starts_at, ends_at)`: each production's span, from its
 * earliest event start to its latest event end, over all its events, cancelled and all-day ones
 * included. Date-range matching uses it. A production with no events has no row.
 */
export function productionSpans(orgId?: SQLWrapper): SQL {
  return sql`(select e.production_id, min(e.starts_at) as starts_at, max(e.ends_at) as ends_at
    from ${event} e where e.production_id is not null
      ${orgId ? sql`and e.org_id = ${orgId}` : sql``}
    group by e.production_id)`;
}

function edgeEvents(last: boolean, orgId?: SQLWrapper): SQL {
  const direction = last ? sql`desc` : sql`asc`;
  return sql`(select distinct on (e.production_id)
      e.production_id, e.id as event_id, e.starts_at, e.ends_at
    from ${event} e
    where e.production_id is not null and e.status <> 'cancelled'
      ${orgId ? sql`and e.org_id = ${orgId}` : sql``}
    order by e.production_id, e.starts_at ${direction}, e.id ${direction})`;
}

/**
 * A parenthesized subquery of `(production_id, event_id, starts_at, ends_at)`: each production's
 * anchor, "the performance", its last non-cancelled event by `(starts_at, id)`. `Performed`,
 * at-the-time facts, and `Current` / `Next` use it, for every non-cancelled production whatever its
 * state (X6). A production whose events are all cancelled, or that has none, has no row.
 */
export function productionAnchors(orgId?: SQLWrapper): SQL {
  return edgeEvents(true, orgId);
}

/**
 * The mirror of `productionAnchors()` (K9): each production's first non-cancelled event by
 * `(starts_at, id)`, with the same columns and the same missing rows. #65, #67, and #69's
 * `production_start_relative` use it.
 */
export function productionFirstEvents(orgId?: SQLWrapper): SQL {
  return edgeEvents(false, orgId);
}
