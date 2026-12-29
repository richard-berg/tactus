// SQL builders for the roster tables (#33): the one definition of a person's effective roster status
// for an event and their effective section in a production. The API, the reports (#62–#64), and the
// audience compiler (#38, #119) all compose these, so "expected at this event" can't drift between
// them. Built only with the `sql` template; every value is a bound parameter.
//
// Each builder's internal aliases carry its own prefix (`rea_`, `ers_`, `es_`, `evs_`), so a caller's
// column expression passed as `at` or a `Ref` can't be captured by an inner alias of the same name.
import type { Temporal } from '@tactus/clock';
import type { RosterCategory } from '@tactus/domain';
import { is, SQL, sql, type SQLWrapper } from 'drizzle-orm';
import { activeAt, overlaps } from '../facts.ts';
import type { InstantRange } from '../temporal.ts';
import {
  productionSectionOverride,
  rosterEntry,
  rosterEventOverride,
  rosterStateDef,
} from '../schema/rosters.ts';
import { event, production } from '../schema/schedule.ts';
import { ensemble, sectionAssignment } from '../schema/structure.ts';
import { productionAnchors, productionSpans } from './schedule.ts';

/** A bound ID, or an SQL expression such as an outer query's column. */
export type Ref = string | SQL;

/** A bound instant, or an SQL `timestamptz` expression such as an outer query's column. */
export type At = Temporal.Instant | SQL;

const ref = (value: Ref): SQL => (is(value, SQL) ? value : sql`${value}::uuid`);

/** `and <column> = <ref>`, or nothing when `value` is undefined. */
const filter = (column: SQL, value: Ref | undefined): SQL =>
  value === undefined ? sql`` : sql`and ${column} = ${ref(value)}`;

/**
 * A parenthesized subquery of `(org_person_id, production_id, roster_state_def_id, category)`: the
 * roster entries active at `at`, with their state's category. The `Roster(prod, category | stateDef,
 * at)` building block.
 */
function rosterEntriesMatching(predicate: SQL, orgId?: SQLWrapper): SQL {
  return sql`(select rea_entry.org_person_id, rea_entry.production_id,
      rea_entry.roster_state_def_id, rea_state.category
    from ${rosterEntry} rea_entry
    join ${rosterStateDef} rea_state
      on rea_state.org_id = rea_entry.org_id and rea_state.id = rea_entry.roster_state_def_id
    where ${predicate}
      ${orgId ? sql`and rea_entry.org_id = ${orgId} and rea_state.org_id = ${orgId}` : sql``})`;
}

export function rosterEntriesAt(at: At, orgId?: SQLWrapper): SQL {
  return rosterEntriesMatching(
    activeAt(sql`rea_entry.valid_during`, at),
    orgId,
  );
}

/** The overlap form of `rosterEntriesAt()`, with identical columns and tenant scoping. */
export function rosterEntriesDuring(
  range: InstantRange | SQL,
  orgId?: SQLWrapper,
): SQL {
  return rosterEntriesMatching(
    overlaps(sql`rea_entry.valid_during`, range),
    orgId,
  );
}

/**
 * A parenthesized subquery of `(org_person_id, event_id, production_id, category,
 * roster_state_def_id, source)`: for each event of a production (standalone events never appear,
 * cancelled ones do), one row per person with an override for the event or a roster entry on its
 * production active at `at`.
 * - `category` is the override's if there is one, else the entry's.
 * - `source` is `'override'` or `'entry'`; `roster_state_def_id` is the entry's, NULL with no entry.
 * - `at` defaults to each event's `starts_at` (decision 3). Under #59's time travel a future event's
 *   status reflects entries whose ranges start before it, even ones recorded after the pretend instant.
 *
 * Filters may be bound IDs or column expressions; with an outer column, join it `LATERAL`.
 * `orgId` filters every table by tenant explicitly, on top of RLS (#119, as `sectionSubtree()` does).
 */
export function effectiveRosterStatuses(
  opts: {
    at?: At;
    eventId?: Ref;
    productionId?: Ref;
    orgPersonId?: Ref;
    orgId?: SQL;
  } = {},
): SQL {
  const at = opts.at ?? sql`ers_event.starts_at`;
  const tenant = (column: SQL) => filter(column, opts.orgId);
  const entryAt = (alias: string) =>
    sql`${sql.identifier(alias)}.org_id = ers_event.org_id
      and ${sql.identifier(alias)}.production_id = ers_event.production_id
      and ${activeAt(sql`${sql.identifier(alias)}.valid_during`, at)}
      ${tenant(sql`${sql.identifier(alias)}.org_id`)}`;
  return sql`(select ers_person.org_person_id, ers_event.id as event_id, ers_event.production_id,
      coalesce(ers_override.category, ers_state.category) as category,
      ers_entry.roster_state_def_id,
      case when ers_override.id is not null then 'override' else 'entry' end as source
    from ${event} ers_event
    join lateral (
      select ers_o.org_person_id from ${rosterEventOverride} ers_o
        where ers_o.org_id = ers_event.org_id and ers_o.event_id = ers_event.id
          ${tenant(sql`ers_o.org_id`)}
      union
      select ers_e.org_person_id from ${rosterEntry} ers_e where ${entryAt('ers_e')}
    ) ers_person on true
    left join ${rosterEventOverride} ers_override
      on ers_override.org_id = ers_event.org_id and ers_override.event_id = ers_event.id
      and ers_override.org_person_id = ers_person.org_person_id
      ${tenant(sql`ers_override.org_id`)}
    left join ${rosterEntry} ers_entry
      on ers_entry.org_person_id = ers_person.org_person_id and ${entryAt('ers_entry')}
    left join ${rosterStateDef} ers_state
      on ers_state.org_id = ers_entry.org_id and ers_state.id = ers_entry.roster_state_def_id
      ${tenant(sql`ers_state.org_id`)}
    where ers_event.production_id is not null
      ${tenant(sql`ers_event.org_id`)}
      ${filter(sql`ers_event.id`, opts.eventId)}
      ${filter(sql`ers_event.production_id`, opts.productionId)}
      ${filter(sql`ers_person.org_person_id`, opts.orgPersonId)})`;
}

/**
 * The scalar form of `effectiveRosterStatuses()`: the person's effective category for the event, or
 * NULL. `at` defaults to the event's `starts_at`.
 */
export function effectiveRosterCategory(
  orgPersonId: Ref,
  eventId: Ref,
  at?: At,
  orgId?: SQL,
): SQL<RosterCategory | null> {
  const statuses = effectiveRosterStatuses({
    eventId,
    orgPersonId,
    ...(at === undefined ? {} : { at }),
    ...(orgId === undefined ? {} : { orgId }),
  });
  return sql<RosterCategory | null>`(select ers_status.category from ${statuses} ers_status)`;
}

/**
 * A parenthesized subquery of `(org_person_id, production_id, section_id, source)`: each person's
 * effective section in each production that has events (decision 2, X5).
 * - `'override'`: their production section override;
 * - `'anchor'`: else their assignment in the production's ensemble active at its anchor's
 *   `starts_at` (`productionAnchors()`, the instant #37 and #119 use for `AtFact`);
 * - `'span'`: else (they left before the anchor, or every event is cancelled) the assignment
 *   overlapping the production's span (`productionSpans()`) that started last.
 *
 * A production with no events has no span or anchor, so nobody has a row in it, overrides included.
 */
export function effectiveSections(
  opts: { productionId?: Ref; orgPersonId?: Ref; orgId?: SQL } = {},
): SQL {
  const tenant = (column: SQL) => filter(column, opts.orgId);
  const assignment = (alias: string) =>
    sql`${sql.identifier(alias)}.org_id = es_prod.org_id
      and ${sql.identifier(alias)}.ensemble_id = es_prod.ensemble_id
      ${tenant(sql`${sql.identifier(alias)}.org_id`)}`;
  return sql`(select es_person.org_person_id, es_prod.id as production_id,
      coalesce(es_override.section_id, es_anchor.section_id, es_span.section_id) as section_id,
      case when es_override.section_id is not null then 'override'
        when es_anchor.section_id is not null then 'anchor' else 'span' end as source
    from ${production} es_prod
    join ${productionSpans(opts.orgId)} es_dates on es_dates.production_id = es_prod.id
    left join ${productionAnchors(opts.orgId)} es_anchor_event on es_anchor_event.production_id = es_prod.id
    join lateral (
      select es_o.org_person_id from ${productionSectionOverride} es_o
        where es_o.org_id = es_prod.org_id and es_o.production_id = es_prod.id
          ${tenant(sql`es_o.org_id`)}
      union
      select es_a.org_person_id from ${sectionAssignment} es_a
        where ${assignment('es_a')}
          and es_a.valid_during && tstzrange(es_dates.starts_at, es_dates.ends_at, '[)')
    ) es_person on true
    left join ${productionSectionOverride} es_override
      on es_override.org_id = es_prod.org_id and es_override.production_id = es_prod.id
      and es_override.org_person_id = es_person.org_person_id
      ${tenant(sql`es_override.org_id`)}
    left join lateral (
      select es_a.section_id from ${sectionAssignment} es_a
        where ${assignment('es_a')} and es_a.org_person_id = es_person.org_person_id
          and ${activeAt(sql`es_a.valid_during`, sql`es_anchor_event.starts_at`)}
    ) es_anchor on true
    left join lateral (
      select es_a.section_id from ${sectionAssignment} es_a
        where ${assignment('es_a')} and es_a.org_person_id = es_person.org_person_id
          and es_a.valid_during && tstzrange(es_dates.starts_at, es_dates.ends_at, '[)')
        order by lower(es_a.valid_during) desc limit 1
    ) es_span on true
    where true
      ${tenant(sql`es_prod.org_id`)}
      ${filter(sql`es_prod.id`, opts.productionId)}
      ${filter(sql`es_person.org_person_id`, opts.orgPersonId)})`;
}

/** The scalar form of `effectiveSections()`: the person's effective section in the production, or NULL. */
export function effectiveSection(
  orgPersonId: Ref,
  productionId: Ref,
  orgId?: SQL,
): SQL<string | null> {
  const sections = effectiveSections({
    productionId,
    orgPersonId,
    ...(orgId === undefined ? {} : { orgId }),
  });
  return sql<string | null>`(select es_row.section_id from ${sections} es_row)`;
}

/**
 * A parenthesized subquery of `(org_person_id, event_id, section_id)`, each person's section at each
 * event: for a production event, their effective section in the production (`effectiveSections()`;
 * `at` doesn't apply); for a standalone event, their assignment in the org's default ensemble active
 * at `at`, which defaults to the event's `starts_at`. The debrief's section subtotals use it.
 */
export function eventSections(
  opts: { eventId?: Ref; at?: At; orgId?: SQL } = {},
): SQL {
  const tenant = (column: SQL) => filter(column, opts.orgId);
  const at = opts.at ?? sql`evs_event.starts_at`;
  const sections = effectiveSections({
    productionId: sql`evs_event.production_id`,
    ...(opts.orgId ? { orgId: opts.orgId } : {}),
  });
  return sql`(select evs_section.org_person_id, evs_event.id as event_id, evs_section.section_id
      from ${event} evs_event
      join lateral ${sections} evs_section on true
      where evs_event.production_id is not null ${tenant(sql`evs_event.org_id`)}
        ${filter(sql`evs_event.id`, opts.eventId)}
    union all
    select evs_a.org_person_id, evs_event.id as event_id, evs_a.section_id
      from ${event} evs_event
      join ${ensemble} evs_ensemble
        on evs_ensemble.org_id = evs_event.org_id and evs_ensemble.is_default
      join ${sectionAssignment} evs_a
        on evs_a.org_id = evs_event.org_id and evs_a.ensemble_id = evs_ensemble.id
        and ${activeAt(sql`evs_a.valid_during`, at)}
      where evs_event.production_id is null ${tenant(sql`evs_event.org_id`)}
        ${tenant(sql`evs_ensemble.org_id`)} ${tenant(sql`evs_a.org_id`)}
        ${filter(sql`evs_event.id`, opts.eventId)})`;
}
