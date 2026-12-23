// The plan's view of who is expected at an event and who is on leave, for the stages that generate
// marks and the rules that check them. The canonical definitions are SQL builders in @tactus/db
// (`effectiveRosterStatuses()`, `leaveCoveredEvents()`), which need a database; the plan has none.
// The seeding test holds these to them: the leave marks the database writes are exactly the ones
// this predicts.
import { dateRangeToInstants, type RosterCategory } from '@tactus/domain';
import { isAfter } from './calendar.ts';
import type { SyntheticRows } from './types.ts';

type EventRow = SyntheticRows['event'][number];
type EntryRow = SyntheticRows['rosterEntry'][number];

export function rosterRules(rows: SyntheticRows, timeZone: string) {
  const categories = new Map(
    rows.rosterStateDef.map((d) => [d.id, d.category as RosterCategory]),
  );
  const entries = new Map<string, EntryRow[]>();
  for (const entry of rows.rosterEntry) {
    const list = entries.get(entry.productionId);
    if (list) list.push(entry);
    else entries.set(entry.productionId, [entry]);
  }
  const overrides = new Map<string, Map<string, RosterCategory>>();
  for (const o of rows.rosterEventOverride) {
    const event = overrides.get(o.eventId) ?? new Map<string, RosterCategory>();
    overrides.set(
      o.eventId,
      event.set(o.orgPersonId, o.category as RosterCategory),
    );
  }
  const types = new Map(rows.eventType.map((t) => [t.id, t]));
  /** Each person's approved leaves, as instants. */
  const leaves = new Map<string, ReturnType<typeof dateRangeToInstants>[]>();
  for (const row of rows.leave) {
    if (row.status !== 'approved') continue;
    const range = dateRangeToInstants(row, timeZone);
    const list = leaves.get(row.orgPersonId);
    if (list) list.push(range);
    else leaves.set(row.orgPersonId, [range]);
  }

  /** Each person's effective category for the event at its start. */
  const compute = (event: EventRow): Map<string, RosterCategory> => {
    const found = new Map<string, RosterCategory>();
    if (event.productionId === null) return found;
    for (const entry of entries.get(event.productionId) ?? []) {
      const { from, to } = entry.validDuring;
      if (isAfter(from, event.startsAt)) continue;
      if (to !== null && !isAfter(to, event.startsAt)) continue;
      const category = categories.get(entry.rosterStateDefId);
      if (category) found.set(entry.orgPersonId, category);
    }
    for (const [orgPersonId, category] of overrides.get(event.id) ?? []) {
      found.set(orgPersonId, category);
    }
    return found;
  };

  const computed = new Map<EventRow, Map<string, RosterCategory>>();
  const statuses = (event: EventRow) => {
    const known = computed.get(event) ?? compute(event);
    computed.set(event, known);
    return known;
  };

  /** Attendance can be recorded: the type tracks it, and the event isn't cancelled. */
  const tracked = (event: EventRow) =>
    event.status !== 'cancelled' &&
    types.get(event.eventTypeId)?.tracksAttendance === true;

  return {
    tracked,
    /** The people expected at the event: effectively `on_roster` at its start. */
    expected: (event: EventRow): string[] =>
      [...statuses(event)]
        .filter(([, category]) => category === 'on_roster')
        .map(([orgPersonId]) => orgPersonId),
    /** Whether an approved leave of the person covers the event, so approval marks it. */
    onLeave: (orgPersonId: string, event: EventRow): boolean =>
      tracked(event) &&
      statuses(event).get(orgPersonId) === 'on_roster' &&
      (leaves.get(orgPersonId) ?? []).some(
        ({ from, to }) =>
          isAfter(to, event.startsAt) && isAfter(event.endsAt, from),
      ),
  };
}
