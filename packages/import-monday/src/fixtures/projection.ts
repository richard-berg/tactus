import { Temporal } from '@tactus/clock';
import {
  absencePoints,
  addDecimals,
  effectiveWeight,
  seasonRange,
} from '@tactus/domain';
import type { SyntheticOrg, SyntheticRows } from '@tactus/synthetic';
import { required, sourcesWithKeys } from './roundtrip.ts';

export function byId<T extends { id: string }>(rows: T[]) {
  return new Map(rows.map((row) => [row.id, row]));
}

function localDay(event: SyntheticRows['event'][number]) {
  return event.startsAt
    .toZonedDateTimeISO(event.timeZone)
    .toPlainDate()
    .toString();
}

// Monday only exposes the closing date of each cycle, including gigs. Without
// a reviewed one-off, the first end date on or after the event owns it (#131).
// Infer these dates from the generated calendar, not the connector's parser.
function calendar(rows: SyntheticRows) {
  const windows = rows.production
    .map((p) => {
      const days = rows.event
        .filter((e) => e.productionId === p.id)
        .map(localDay);
      return {
        id: p.id,
        seasonId: p.seasonId,
        end: required(days.sort().at(-1)),
      };
    })
    .sort((a, b) => a.end.localeCompare(b.end));
  const placements = new Map<string, string>();
  for (const event of rows.event) {
    if (!event.productionId) continue;
    const day = localDay(event);
    const season = required(
      rows.season.find(
        (s) => s.startsOn.toString() <= day && s.endsOn.toString() >= day,
      ),
    );
    const window = required(
      windows.find((p) => p.seasonId === season.id && p.end >= day),
    );
    placements.set(event.id, window.id);
  }
  return placements;
}

// CG labels and subgroups become current groups, even when the generator
// derived a subgroup from a position. Only Monday flags have season dates.
function taxonomy(
  { rows, anchor, shape }: SyntheticOrg,
  accounts: Set<string>,
) {
  const labels = byId(rows.personGroup);
  const positions = byId(rows.position);
  const seasons = new Map(
    rows.season.map((s) => {
      const range = seasonRange(s, shape.timeZone);
      return [range.from.toString(), range];
    }),
  );
  const singers = new Set(
    rows.sectionAssignment.map(
      (a) => a.orgPersonId + '/' + a.validDuring.from.toString(),
    ),
  );
  const flags = new Map([
    ['Chorus Emails', 'Chorus emails'],
    ['Social Emails', 'Social emails'],
    ['Section Leader', 'Section Leader'],
    ['Section Coordinator', 'Section Coordinator'],
  ]);
  interface Fact {
    name: string;
    orgPersonId: string;
    from: Temporal.Instant;
    to: Temporal.Instant | null;
  }
  const memberships: Fact[] = [];
  const holders: Fact[] = [];
  for (const entry of [...rows.groupMembership, ...rows.positionHolder]) {
    const name =
      'groupId' in entry
        ? required(labels.get(entry.groupId)).name
        : required(positions.get(entry.positionId)).name;
    const {
      orgPersonId,
      validDuring: { from, to },
    } = entry;
    if (
      accounts.has(orgPersonId) &&
      Temporal.Instant.compare(from, anchor) <= 0 &&
      (!to || Temporal.Instant.compare(anchor, to) < 0)
    )
      memberships.push({ name, orgPersonId, from: anchor, to: null });
    const flag = flags.get(name);
    if (!flag || !singers.has(orgPersonId + '/' + from.toString())) continue;
    const season = required(seasons.get(from.toString()));
    const target = 'groupId' in entry ? memberships : holders;
    target.push({ name: flag, orgPersonId, ...season });
  }
  return { memberships, holders };
}

export function project(org: SyntheticOrg) {
  const { rows } = org;
  const keys = sourcesWithKeys(org);
  const placements = calendar(rows);
  // Every cycle in this seed ends with a timed performance. The source
  // offers no proposed or polling states, only a calendar.
  const cycleStates = new Map(
    rows.production.map((p) => {
      const events = rows.event.filter((e) => placements.get(e.id) === p.id);
      const ended = events.every(
        (e) => Temporal.Instant.compare(e.endsAt, org.anchor) <= 0,
      );
      return [p.id, ended ? 'completed' : 'confirmed'];
    }),
  );
  const { accounts } = keys;
  const people = new Set(keys.people.values());
  const states = byId(rows.rosterStateDef);
  const values = byId(rows.attendanceValueDef);
  const events = byId(rows.event);
  const types = byId(rows.eventType);
  const roster = rows.rosterEntry.filter((e) => e.validDuring.to === null);
  const forecasts = rows.rsvp.filter((r) => r.value !== 'partial');
  const answers = forecasts.filter((r) => accounts.has(r.orgPersonId));
  const partial = new Set(
    roster
      .filter(
        (r) => required(states.get(r.rosterStateDefId)).name === 'Partial',
      )
      .map((r) => r.orgPersonId + '/' + r.productionId),
  );
  const overrides = answers.filter(({ value, eventId, orgPersonId }) => {
    if (value !== 'no') return false;
    const event = required(events.get(eventId));
    const type = required(types.get(event.eventTypeId));
    return (
      (type.name === 'Concert' || type.name === 'Gig') &&
      partial.has(orgPersonId + '/' + required(placements.get(eventId)))
    );
  });
  const encoded = rows.attendance.filter(
    (m) => required(values.get(m.attendanceValueDefId)).category !== 'excused',
  );
  const marks = encoded.filter((m) => accounts.has(m.orgPersonId));
  const scores = new Map<string, string>();
  const originalScores = new Map<string, string>();
  function score(
    totals: Map<string, string>,
    mark: SyntheticRows['attendance'][number],
    productionId: string,
  ) {
    const event = required(events.get(mark.eventId));
    const { credit } = required(values.get(mark.attendanceValueDefId));
    const weight = effectiveWeight(
      event,
      required(types.get(event.eventTypeId)),
    );
    const points = absencePoints({ credit, weight, rounding: 'floor' });
    const key = mark.orgPersonId + '/' + productionId;
    totals.set(key, addDecimals(totals.get(key) ?? '0', points));
  }
  for (const mark of marks)
    score(scores, mark, required(placements.get(mark.eventId)));
  for (const mark of rows.attendance)
    score(
      originalScores,
      mark,
      required(events.get(mark.eventId)?.productionId),
    );
  const scoreKeys = new Set([...scores.keys(), ...originalScores.keys()]);
  const losses = {
    noPersonRecord: rows.orgPerson.length - people.size,
    rosterHistory: rows.rosterEntry.length - roster.length,
    rosterOverrides: rows.rosterEventOverride.length,
    sectionOverrides: rows.productionSectionOverride.length,
    changedCycleState: rows.production.filter(
      (p) => cycleStates.get(p.id) !== p.state,
    ).length,
    changedEventStatus: rows.event.filter((e) => e.status !== 'scheduled')
      .length,
    callTimes: rows.event.filter((e) => e.callAt).length,
    locations: rows.event.filter((e) => e.location).length,
    publicEvents: rows.event.filter((e) => e.public).length,
    changedCycle: rows.event.filter(
      (e) => e.productionId && placements.get(e.id) !== e.productionId,
    ).length,
    partialRsvps: rows.rsvp.length - forecasts.length,
    excusedMarks: rows.attendance.length - encoded.length,
    noAccount: rows.orgPerson.length - accounts.size,
    unresolvedRsvps: forecasts.length - answers.length,
    unresolvedMarks: encoded.length - marks.length,
    changedPointTotals: [...scoreKeys].filter(
      (k) => (scores.get(k) ?? '0') !== (originalScores.get(k) ?? '0'),
    ).length,
  };
  return {
    ...taxonomy(org, accounts),
    keys,
    cycleStates,
    placements,
    roster,
    overrides,
    states,
    values,
    answers,
    marks,
    scores,
    losses,
  };
}
