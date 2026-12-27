import { Temporal } from '@tactus/clock';
import type { InstantRange } from '@tactus/db';
import { absencePoints, seasonRange } from '@tactus/domain';
import { isAfter } from './calendar.ts';
import type { ShapeStats } from './calibration.ts';
import { rosterRules } from './rosters.ts';
import { required } from './stages/context.ts';
import type { SeededOrg, SyntheticOrg, SyntheticRows } from './types.ts';

type Org = SeededOrg | SyntheticOrg;
type SeasonStats = { [Key in keyof ShapeStats]: ShapeStats[Key] | null };
type Season = SyntheticRows['season'][number];
type Event = SyntheticRows['event'][number];

function ratio(numerator: number, denominator: number) {
  return denominator === 0 ? null : numerator / denominator;
}
function proportions<K extends string>(
  counts: Record<K, number>,
  denominator: number,
) {
  if (denominator === 0) return null;
  const result = { ...counts };
  for (const key in result) result[key] = counts[key] / denominator;
  return result;
}
function overlaps(
  { from, to }: InstantRange,
  window: ReturnType<typeof seasonRange>,
) {
  return isAfter(window.to, from) && (to === null || isAfter(to, window.from));
}
function byCell<T extends { orgPersonId: string; eventId: string }>(rows: T[]) {
  return new Map(rows.map((row) => [row.eventId + ' ' + row.orgPersonId, row]));
}

/** Use the same expected roster and implicit approved-leave marks as the plan. */
function grid(org: Org) {
  const { rows, anchor } = org;
  const roster = rosterRules(rows, required(rows.org[0]).timeZone);
  const rsvps = byCell(rows.rsvp);
  const marks = byCell(rows.attendance);
  const values = new Map(
    rows.attendanceValueDef.map((value) => [value.id, value]),
  );
  const types = new Map(rows.eventType.map((type) => [type.id, type]));
  const names = new Map(
    rows.rosterStateDef.map((state) => [state.id, state.name.toLowerCase()]),
  );

  return (cycles: Set<string>, singers: Set<string>) => {
    const status = { yes: 0, partial: 0, maybe: 0, no: 0 };
    for (const entry of rows.rosterEntry) {
      if (
        !cycles.has(entry.productionId) ||
        !singers.has(entry.orgPersonId) ||
        entry.validDuring.to !== null
      )
        continue;
      const name = names.get(entry.rosterStateDefId);
      if (
        name === 'yes' ||
        name === 'partial' ||
        name === 'maybe' ||
        name === 'no'
      )
        status[name]++;
    }
    const responses = { yes: 0, partial: 0, no: 0 };
    const attendance = { full: 0, half: 0, zero: 0, blank: 0 };
    const points = new Map<string, number>();
    let rehearsals = 0,
      retreats = 0,
      cells = 0,
      absences = 0,
      awol = 0,
      declinedAbsent = 0;
    for (const event of rows.event) {
      if (
        event.productionId === null ||
        !cycles.has(event.productionId) ||
        !roster.tracked(event) ||
        isAfter(event.endsAt, anchor)
      )
        continue;
      const type = required(types.get(event.eventTypeId));
      if (type.name !== 'Rehearsal' || /\bdress\b/i.test(event.title)) continue;
      rehearsals++;
      if (event.title.toLowerCase() === 'retreat') retreats++;
      for (const id of roster.expected(event)) {
        const key = event.id + ' ' + id;
        const answer = rsvps.get(key);
        const rsvp = answer?.value;
        if (rsvp === 'yes' || rsvp === 'partial' || rsvp === 'no')
          responses[rsvp]++;
        const mark = marks.get(key);
        const value = mark
          ? required(values.get(mark.attendanceValueDefId))
          : undefined;
        const unmarked = !value && !roster.onLeave(id, event);
        const absent = value?.category === 'absent';
        cells++;
        if (value?.category === 'present') attendance.full++;
        else if (value?.category === 'partial') attendance.half++;
        else if (absent) attendance.zero++;
        else attendance.blank++;
        if (absent && rsvp === 'no') declinedAbsent++;
        if (absent || unmarked) {
          absences++;
          if (
            answer?.value !== 'no' ||
            !isAfter(event.startsAt, answer.recordedAt)
          )
            awol++;
        }
        const cycle = event.productionId + ' ' + id;
        const cost = absencePoints({
          credit: unmarked ? '0' : (value?.credit ?? null),
          weight: event.weightOverride ?? type.defaultWeight,
          rounding: 'floor',
        });
        points.set(cycle, (points.get(cycle) ?? 0) + Number(cost));
      }
    }
    const scores = [...points.values()];
    const atLeast = (limit: number) =>
      scores.filter((score) => score >= limit).length / scores.length;
    const answered = responses.yes + responses.partial + responses.no;
    const entries = status.yes + status.partial + status.maybe + status.no;
    return {
      rehearsalsPerCycle: ratio(rehearsals, cycles.size),
      retreatsPerSeason: retreats,
      rosterMix: proportions(status, entries),
      rsvpResponseRate: ratio(answered, cells),
      rsvpMix: proportions(responses, answered),
      attendanceMix: proportions(attendance, cells),
      absentGivenNoRsvp: ratio(declinedAbsent, responses.no),
      awolShare: ratio(awol, absences),
      absencePoints: scores.length
        ? {
            mean: scores.reduce((sum, n) => sum + n, 0) / scores.length,
            atLeast2: atLeast(2),
            atLeast3: atLeast(3),
            atLeast4: atLeast(4),
          }
        : null,
    };
  };
}

function history(org: Org, seasons: number): SeasonStats[] {
  const { rows, anchor } = org;
  const zone = required(rows.org[0]).timeZone;
  const complete = rows.season
    .filter((season) => !isAfter(seasonRange(season, zone).to, anchor))
    .sort((a, b) => Temporal.PlainDate.compare(a.startsOn, b.startsOn))
    .slice(-seasons);
  if (complete.length !== seasons)
    throw new RangeError('Not enough complete seasons');
  const measureGrid = grid(org);
  const assigned = new Set(
    rows.sectionAssignment.map((row) => row.orgPersonId),
  );
  const staff = new Set(
    rows.roleAssignment
      .filter((row) => row.role === 'member' && !assigned.has(row.orgPersonId))
      .map((row) => row.orgPersonId),
  );
  const labels = new Map(rows.section.map((s) => [s.id, s.abbreviation]));
  const stages = new Map(rows.auditionStageDef.map((s) => [s.id, s.category]));
  const typeNames = new Map(rows.eventType.map((type) => [type.id, type.name]));
  const productions = (season: Season, name: string) => {
    const ids = new Set(
      rows.production
        .filter((p) => p.seasonId === season.id && p.state !== 'cancelled')
        .map((p) => p.id),
    );
    const matches = (e: Event) =>
      e.productionId !== null &&
      ids.has(e.productionId) &&
      typeNames.get(e.eventTypeId) === name &&
      e.status !== 'cancelled' &&
      !isAfter(e.endsAt, anchor);
    return new Set(
      rows.event.flatMap((e) =>
        matches(e) && e.productionId !== null ? [e.productionId] : [],
      ),
    );
  };
  let previous: Set<string> | undefined;
  return complete.map((season) => {
    const range = seasonRange(season, zone);
    const active = ({ validDuring }: { validDuring: InstantRange }) =>
      overlaps(validDuring, range);
    const members = rows.sectionAssignment.filter(active);
    const singers = new Set(members.map((m) => m.orgPersonId));
    const sections = new Map<string, number>();
    for (const s of rows.section) {
      if (s.parentSectionId === null) continue;
      if (!s.abbreviation || sections.has(s.abbreviation))
        throw new RangeError('Invalid leaf abbreviations');
      sections.set(s.abbreviation, 0);
    }
    for (const { sectionId } of members) {
      const label = labels.get(sectionId);
      if (!label || !sections.has(label))
        throw new RangeError('Missing leaf abbreviation');
      sections.set(label, required(sections.get(label)) + 1);
    }
    const returning = previous
      ? ratio(
          [...previous].filter((id) => singers.has(id)).length,
          previous.size,
        )
      : null;
    previous = singers;
    const auditions = rows.audition.filter((a) => a.seasonId === season.id);
    const results = auditions
      .map((a) => required(stages.get(a.auditionStageDefId)))
      .filter((stage) =>
        ['accepted', 'offered', 'declined', 'withdrawn', 'waitlisted'].includes(
          stage,
        ),
      );
    const cycles = productions(season, 'Concert');
    const groupShare = (name: string) => {
      const groupId = rows.personGroup.find((group) => group.name === name)?.id;
      const selected = rows.groupMembership.filter(
        (m) => m.groupId === groupId && active(m) && singers.has(m.orgPersonId),
      );
      return ratio(
        new Set(selected.map((m) => m.orgPersonId)).size,
        singers.size,
      );
    };
    const holders = (name: string) => {
      const positionId = rows.position.find((p) => p.name === name)?.id;
      return new Set(
        rows.positionHolder
          .filter((h) => h.positionId === positionId && active(h))
          .map((h) => h.orgPersonId),
      ).size;
    };
    return {
      activeMembersPerSeason: singers.size,
      sectionShares: proportions(Object.fromEntries(sections), singers.size),
      returnRate: returning,
      auditionsPerSeason: auditions.length,
      auditionAcceptRate: ratio(
        results.filter((value) => value === 'accepted' || value === 'offered')
          .length,
        results.length,
      ),
      concertCyclesPerSeason: cycles.size,
      gigsPerSeason: productions(season, 'Gig').size,
      ...measureGrid(cycles, singers),
      leavesPerSeason: rows.leave.filter(
        (l) =>
          Temporal.PlainDate.compare(l.startsOn, season.startsOn) >= 0 &&
          Temporal.PlainDate.compare(l.startsOn, season.endsOn) <= 0,
      ).length,
      chorusEmailsShare: groupShare('Chorus Emails'),
      socialEmailsShare: groupShare('Social Emails'),
      sectionLeadersPerSeason: holders('Section Leader'),
      sectionCoordinatorsPerSeason: holders('Section Coordinator'),
      nonSingers: staff.size,
    };
  });
}

/** Each completed season gets equal weight. Missing denominators contribute no rate. */
export function measureShape(
  orgs: Org[],
  options: { seasons: number },
): ShapeStats {
  if (
    orgs.length === 0 ||
    !Number.isSafeInteger(options.seasons) ||
    options.seasons < 1
  )
    throw new RangeError('Expected organizations and a positive season count');
  const samples = orgs.flatMap((org) => history(org, options.seasons));
  const average = (values: number[]) =>
    ratio(
      values.reduce((sum, n) => sum + n, 0),
      values.length,
    );
  const mean = (read: (row: SeasonStats) => number | null) =>
    average(samples.map(read).filter((n) => n !== null));
  const core = (read: (row: SeasonStats) => number | null) => {
    const result = mean(read);
    if (result === null || !Number.isFinite(result))
      throw new RangeError('Missing core statistic');
    return result;
  };
  const mix = <K extends string>(
    read: (row: SeasonStats) => Record<K, number> | null,
  ) => {
    const values = samples.map(read).filter((v) => v !== null);
    const first = values[0];
    if (!first) return null;
    const keys = Object.keys(first);
    if (
      values.some(
        (value) =>
          Object.keys(value).length !== keys.length ||
          keys.some((key) => !Object.hasOwn(value, key)),
      )
    ) {
      throw new RangeError('Incompatible statistic components');
    }
    const result = { ...first };
    for (const key in result)
      result[key] = values.reduce((sum, v) => sum + v[key], 0) / values.length;
    return result;
  };
  const sections = mix((row) => row.sectionShares);
  const attendance = mix((row) => row.attendanceMix);
  const answers = mix((row) => row.rsvpMix);
  if (!sections || !attendance || !answers)
    throw new RangeError('Missing core statistic');
  return {
    activeMembersPerSeason: core((s) => s.activeMembersPerSeason),
    sectionShares: sections,
    returnRate: mean((s) => s.returnRate),
    auditionsPerSeason: mean((s) => s.auditionsPerSeason),
    auditionAcceptRate: mean((s) => s.auditionAcceptRate),
    concertCyclesPerSeason: core((s) => s.concertCyclesPerSeason),
    gigsPerSeason: mean((s) => s.gigsPerSeason),
    rehearsalsPerCycle: core((s) => s.rehearsalsPerCycle),
    retreatsPerSeason: mean((s) => s.retreatsPerSeason),
    rosterMix: mix((s) => s.rosterMix),
    rsvpResponseRate: core((s) => s.rsvpResponseRate),
    rsvpMix: answers,
    attendanceMix: attendance,
    absentGivenNoRsvp: mean((s) => s.absentGivenNoRsvp),
    awolShare: mean((s) => s.awolShare),
    absencePoints: mix((s) => s.absencePoints),
    leavesPerSeason: mean((s) => s.leavesPerSeason),
    chorusEmailsShare: mean((s) => s.chorusEmailsShare),
    socialEmailsShare: mean((s) => s.socialEmailsShare),
    sectionLeadersPerSeason: mean((s) => s.sectionLeadersPerSeason),
    sectionCoordinatorsPerSeason: mean((s) => s.sectionCoordinatorsPerSeason),
    nonSingers: mean((s) => s.nonSingers),
  };
}
