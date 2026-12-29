import { Temporal } from '@tactus/clock';
import { compareDecimals, seasonRange } from '@tactus/domain';
import { importedRows, type roundTripFixture } from '@tactus/import/testing';
import type { SyntheticOrg } from '@tactus/synthetic';
import { PERSON_LINKED } from '@tactus/test-db/fixtures';
import { byId, project } from './projection.ts';
import { required } from './roundtrip.ts';

function cell<T extends { eventId: string; orgPersonId: string }>(rows: T[]) {
  return new Map(rows.map((row) => [row.orgPersonId + '/' + row.eventId, row]));
}

type Imported = Awaited<ReturnType<typeof importedRows>>;

export function referenceIndex({
  sources,
  refs,
}: Pick<Imported, 'sources' | 'refs'>) {
  const cg = sources.find((s) => s.connector === 'choirgenius')?.id;
  const monday = sources.find((s) => s.connector === 'monday')?.id;
  function sourceOf(type: string) {
    if (type.startsWith('cg.')) return cg;
    if (type.startsWith('monday.')) return monday;
    switch (type) {
      case 'import.season':
      case 'import.ensemble':
      case 'import.section_parent':
        return sources[0]?.id;
      case 'import.attendance_value':
      case 'import.attendance_policy':
      case 'import.org_settings':
        return cg;
      case 'import.audition_stage':
      case 'import.custom_field':
        return monday;
    }
  }
  const index = new Map<string, Imported['refs'][number]>();
  let valid = sources.length === 2 && !!cg && !!monday && cg !== monday;
  for (const row of refs) {
    const { sourceId, externalType, externalId } = row;
    // A fact belongs to its target, which can come from either connector.
    // These are checked by their natural keys below.
    if (externalType === 'import.fact') {
      if (sourceId !== cg && sourceId !== monday) valid = false;
      continue;
    }
    if (sourceId !== sourceOf(externalType)) valid = false;
    index.set(JSON.stringify([sourceId, externalType, externalId]), row);
  }
  return {
    valid,
    get(key: string) {
      const separator = key.indexOf('/');
      const type = key.slice(0, separator);
      const id = key.slice(separator + 1);
      return index.get(JSON.stringify([sourceOf(type), type, id]));
    },
  };
}

// A problem can identify a source record, never a personal or sensitive
// value. Do not include a DB row or an arbitrary external_ref in diagnostics.
export async function expectImported(
  pool: Parameters<typeof importedRows>[0],
  orgId: string,
  org: SyntheticOrg,
  admin?: Awaited<ReturnType<typeof roundTripFixture>>['admin'],
): Promise<string[]> {
  const result = await importedRows(pool, orgId);
  const expected = project(org);
  const { keys } = expected;
  const { rows } = org;
  const problems: string[] = [];
  const check = (rule: string, key: string, ok: boolean) => {
    if (!ok) problems.push(rule + ' ' + key);
  };
  const refs = referenceIndex(result);
  check('reference source', orgId, refs.valid);
  function ref(key: string, entity: string) {
    const found = refs.get(key);
    check('external reference', key, found?.entityType === entity);
    return found?.entityId ?? '';
  }

  const people = byId(result.people);
  if (admin) {
    const [grant] = result.roles;
    check(
      'retained org admin',
      orgId,
      people.get(admin.orgPersonId)?.personId === PERSON_LINKED &&
        result.roles.length === 1 &&
        grant?.id === admin.roleAssignmentId &&
        grant.orgPersonId === admin.orgPersonId &&
        grant.role === 'org_admin' &&
        grant.scopeGroupId === null &&
        grant.productionId === null &&
        grant.validDuring.from.equals(org.anchor) &&
        grant.validDuring.to === null,
    );
    // Every other person must match a source identity, including any extra linked account.
    people.delete(admin.orgPersonId);
  }
  const personRefs = new Map<string, string>();
  const primary = new Map<string, string>();
  const names = byId(rows.orgPerson);
  for (const [key, pid] of keys.people) {
    const id = ref(key, 'org_person');
    if (personRefs.has(pid))
      check('identity link', key, personRefs.get(pid) === id);
    else {
      personRefs.set(pid, id);
      primary.set(pid, key);
      const actual = people.get(id);
      const person = required(names.get(pid));
      check(
        'person profile',
        key,
        actual?.givenName === person.givenName &&
          actual.familyName === person.familyName &&
          actual.personId === null &&
          actual.preferredName ===
            (person.personId ? person.preferredName : null) &&
          actual.pronouns === (person.personId ? person.pronouns : null) &&
          actual.email === (keys.contacts.has(pid) ? person.email : null) &&
          actual.phone === (person.personId ? person.phone : null) &&
          actual.birthday?.toString() ===
            (person.personId ? person.birthday?.toString() : undefined),
      );
    }
  }
  check(
    'one person per identity',
    orgId,
    people.size === personRefs.size &&
      new Set(personRefs.values()).size === personRefs.size,
  );
  check(
    'person aliases',
    orgId,
    result.refs.filter((r) => r.entityType === 'org_person').length ===
      keys.people.size,
  );
  const personKey = (pid: string) => required(primary.get(pid));
  const personId = (pid: string) => required(personRefs.get(pid));
  const [ensemble] = result.ensembles;
  check(
    'default ensemble',
    orgId,
    result.ensembles.length === 1 &&
      ensemble?.isDefault === true &&
      ensemble.name === rows.org[0]?.name,
  );
  const seasonIds = new Map<string, string>();
  const ranges = new Map<string, ReturnType<typeof seasonRange>>();
  check('season count', orgId, result.seasons.length === rows.season.length);
  for (const season of rows.season) {
    const key = 'import.season/' + season.name;
    const id = ref(key, 'season');
    const actual = result.seasons.find((s) => s.id === id);
    check(
      'season',
      key,
      actual?.name === season.name &&
        actual.startsOn.equals(season.startsOn) &&
        actual.endsOn.equals(season.endsOn),
    );
    seasonIds.set(season.id, id);
    ranges.set(season.id, seasonRange(season, org.shape.timeZone));
  }
  const sections = new Map<string, string>();
  check('section count', orgId, result.sections.length === rows.section.length);
  for (const section of rows.section) {
    const actual = result.sections.find((s) => s.name === section.name);
    check(
      'section hierarchy',
      orgId,
      actual !== undefined &&
        actual.ensembleId === ensemble?.id &&
        (section.parentSectionId
          ? actual.parentSectionId === sections.get(section.parentSectionId) &&
            actual.abbreviation === section.abbreviation
          : actual.parentSectionId === null),
    );
    if (actual) sections.set(section.id, actual.id);
  }
  // Expand merged assignments to whole seasons. The current season has a
  // finite end in Monday even when the plan leaves the assignment open.
  const assignmentKeys = new Map(
    rows.sectionAssignment.map((a) => [
      personId(a.orgPersonId) + '/' + a.validDuring.from.toString(),
      a,
    ]),
  );
  for (const actual of result.assignments) {
    const { from, to } = actual.validDuring;
    const covered = [...ranges.values()].filter(
      (r) =>
        to &&
        Temporal.Instant.compare(from, r.from) <= 0 &&
        Temporal.Instant.compare(to, r.to) >= 0,
    );
    check(
      'section boundaries',
      orgId,
      covered[0]?.from.equals(from) === true &&
        covered.at(-1)?.to.equals(required(to)) === true,
    );
    for (const r of covered) {
      const key = actual.orgPersonId + '/' + r.from.toString();
      const plan = assignmentKeys.get(key);
      check(
        'season section',
        plan ? personKey(plan.orgPersonId) : orgId,
        !!plan && actual.sectionId === sections.get(plan.sectionId),
      );
      assignmentKeys.delete(key);
    }
  }
  for (const a of assignmentKeys.values())
    check('missing season section', personKey(a.orgPersonId), false);

  const groups = byId(result.groups);
  const positions = byId(result.positions);
  for (const [kind, planned, facts] of [
    ['group membership', expected.memberships, result.memberships],
    ['position holder', expected.holders, result.holders],
  ] as const) {
    check(kind + ' count', orgId, facts.length === planned.length);
    const imported = new Map(
      facts.map((fact) => {
        const target =
          'groupId' in fact
            ? groups.get(fact.groupId)
            : positions.get(fact.positionId);
        const { from, to } = fact.validDuring;
        return [
          [target?.name, fact.orgPersonId, from.toString()].join('/'),
          to,
        ];
      }),
    );
    for (const { name, orgPersonId, from, to } of planned) {
      const end = imported.get(
        [name, personId(orgPersonId), from.toString()].join('/'),
      );
      check(
        kind,
        personKey(orgPersonId),
        end !== undefined && end?.toString() === to?.toString(),
      );
    }
  }

  const cycles = byId(result.productions);
  const cycleIds = new Map<string, string>();
  const cycleKey = (id: string) =>
    'monday.cycle/' + required(keys.cycles.get(id));
  check('production count', orgId, cycles.size === rows.production.length);
  for (const p of rows.production) {
    const key = cycleKey(p.id);
    const id = ref(key, 'production');
    const actual = cycles.get(id);
    const [board, column] = required(keys.cycles.get(p.id)).split('/');
    const title = keys.monday.boards
      .find((b) => b.id === board)
      ?.columns.find((c) => c.id === column)?.title;
    check(
      'production',
      key,
      actual !== undefined &&
        actual.name === title &&
        actual.state === expected.cycleStates.get(p.id) &&
        actual.seasonId === seasonIds.get(p.seasonId) &&
        actual.ensembleId === ensemble?.id,
    );
    cycleIds.set(p.id, id);
  }
  const eventIds = new Map<string, string>();
  const eventKey = (id: string) => 'cg.event/' + required(keys.events.get(id));
  const events = byId(result.events);
  const types = byId(result.types);
  const expectedTypes = byId(rows.eventType);
  check(
    'event count',
    orgId,
    events.size === rows.event.length && types.size === expectedTypes.size,
  );
  for (const e of rows.event) {
    const key = eventKey(e.id);
    const id = ref(key, 'event');
    const actual = events.get(id);
    const cycle = expected.placements.get(e.id);
    const type = actual && types.get(actual.eventTypeId);
    const expectedType = required(expectedTypes.get(e.eventTypeId));
    check(
      'event production',
      key,
      actual?.productionId === (cycle ? cycleIds.get(cycle) : null),
    );
    check(
      'event timing',
      key,
      actual?.title === e.title &&
        actual.allDay === e.allDay &&
        actual.status === 'scheduled' &&
        actual.callAt === null &&
        actual.location === null &&
        !actual.public &&
        actual.timeZone === e.timeZone &&
        actual.startsAt.equals(e.startsAt) &&
        actual.endsAt.equals(e.endsAt),
    );
    check(
      'event type and weight',
      key,
      type?.name === expectedType.name &&
        type.color === expectedType.color &&
        type.defaultInvitationMode === expectedType.defaultInvitationMode &&
        type.tracksAttendance === expectedType.tracksAttendance &&
        type.defaultWeight === expectedType.defaultWeight &&
        actual?.weightOverride === e.weightOverride,
    );
    eventIds.set(e.id, id);
  }
  const entries = new Map(
    result.roster.map((e) => [e.orgPersonId + '/' + e.productionId, e]),
  );
  const states = byId(result.states);
  const productions = byId(rows.production);
  check('roster count', orgId, result.roster.length === expected.roster.length);
  for (const entry of expected.roster) {
    const key =
      personKey(entry.orgPersonId) + '/' + cycleKey(entry.productionId);
    const actual = entries.get(
      personId(entry.orgPersonId) +
        '/' +
        required(cycleIds.get(entry.productionId)),
    );
    const state = actual && states.get(actual.rosterStateDefId);
    const planned = required(expected.states.get(entry.rosterStateDefId));
    const range = required(
      ranges.get(required(productions.get(entry.productionId)).seasonId),
    );
    check(
      'roster state',
      key,
      state?.name === planned.name &&
        state.category === planned.category &&
        actual?.validDuring.from.equals(range.from) === true &&
        actual.validDuring.to === null,
    );
  }

  const answers = cell(result.answers);
  const marks = cell(result.marks);
  const overrides = cell(result.overrides);
  const values = byId(result.values);
  const natural = (pid: string, eid: string) =>
    personId(pid) + '/' + required(eventIds.get(eid));
  const diagnostic = (pid: string, eid: string) =>
    personKey(pid) + '/' + eventKey(eid);
  check(
    'roster override count',
    orgId,
    result.overrides.length === expected.overrides.length,
  );
  for (const { orgPersonId, eventId } of expected.overrides)
    check(
      'Partial override',
      diagnostic(orgPersonId, eventId),
      overrides.get(natural(orgPersonId, eventId))?.category === 'off_roster',
    );
  check('RSVP count', orgId, result.answers.length === expected.answers.length);
  for (const { orgPersonId, eventId, value } of expected.answers) {
    const actual = answers.get(natural(orgPersonId, eventId));
    check(
      'RSVP',
      diagnostic(orgPersonId, eventId),
      actual?.source === 'import' && actual.value === value,
    );
  }
  check(
    'attendance count',
    orgId,
    result.marks.length === expected.marks.length,
  );
  for (const { orgPersonId, eventId, attendanceValueDefId } of expected.marks) {
    const actual = marks.get(natural(orgPersonId, eventId));
    const definition = actual && values.get(actual.attendanceValueDefId);
    const planned = required(expected.values.get(attendanceValueDefId));
    check(
      'attendance R2',
      diagnostic(orgPersonId, eventId),
      actual?.source === 'import' &&
        definition?.name === planned.name &&
        definition.category === planned.category &&
        definition.credit === planned.credit &&
        definition.flagInDebrief === planned.flagInDebrief,
    );
  }
  const scores = new Map(
    result.scores.map((s) => [s.person + '/' + s.production, s.points]),
  );
  check(
    'score groups',
    orgId,
    scores.size === expected.scores.size &&
      result.settings[0]?.absenceRounding === 'floor',
  );
  for (const [key, points] of expected.scores) {
    const [personPart, productionPart] = key.split('/');
    const pid = required(personPart);
    const production = required(productionPart);
    const actual = scores.get(
      personId(pid) + '/' + required(cycleIds.get(production)),
    );
    check(
      'absence points',
      personKey(pid) + '/' + cycleKey(production),
      actual !== undefined && compareDecimals(points, actual) === 0,
    );
  }

  const auditions = byId(result.auditions);
  const stages = byId(result.stages);
  const expectedStages = byId(rows.auditionStageDef);
  check('audition count', orgId, auditions.size === rows.audition.length);
  for (const [i, audition] of rows.audition.entries()) {
    const key = 'monday.audition/' + required(keys.auditions.get(audition.id));
    const actual = auditions.get(ref(key, 'audition'));
    const stage = actual && stages.get(actual.auditionStageDefId);
    const profile = people.get(personId(audition.orgPersonId));
    const source = required(keys.monday.boards.at(-1)?.items[i]);
    const field = (id: string) =>
      required(source.column_values.find((v) => v.id === id)?.text);
    check(
      'applicant profile',
      key,
      profile?.bio === field('bio') &&
        profile.custom.website === field('website') &&
        profile.custom.heard_about === field('heard'),
    );
    const inquiry = required(audition.inquiredAt)
      .toZonedDateTimeISO(org.shape.timeZone)
      .startOfDay()
      .toInstant();
    check(
      'audition',
      key,
      actual?.orgPersonId === personId(audition.orgPersonId) &&
        actual.seasonId === seasonIds.get(required(audition.seasonId)) &&
        actual.ensembleId === ensemble?.id &&
        actual.sectionId === sections.get(required(audition.sectionId)) &&
        actual.inquiredAt?.equals(inquiry) === true &&
        actual.scheduledAt?.equals(required(audition.scheduledAt)) === true &&
        actual.auditionNotes === audition.auditionNotes,
    );
    check(
      'audition stage',
      key,
      stage?.name === field('result') &&
        stage.category ===
          expectedStages.get(audition.auditionStageDefId)?.category,
    );
  }
  return problems;
}
