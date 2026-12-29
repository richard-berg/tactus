import { Temporal } from '@tactus/clock';
import { seasonRange } from '@tactus/domain';
import type { SyntheticOrg } from '@tactus/synthetic';
import type { Item, Value } from '../protocol.ts';
import type { FakeBoard, FakeMondayScenario } from './fake-monday.ts';

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Missing synthetic Monday reference');
  return value;
}

function column(
  id: string,
  title: string,
  type = 'text',
  settings: object = {},
) {
  return { id, title, type, settings_str: JSON.stringify(settings) };
}

function statuses(
  id: string,
  title: string,
  labels: string[],
  colors: string[] = [],
) {
  return column(id, title, 'status', {
    labels: Object.fromEntries(labels.entries()),
    labels_positions_v2: Object.fromEntries(labels.map((_, i) => [i, i + 1])),
    labels_colors: Object.fromEntries(colors.map((color, i) => [i, { color }])),
  });
}

function status(id: string, labels: string[], index: number | null): Value {
  const label = index === null ? null : required(labels[index]);
  return { id, type: 'status', index, label, text: label ?? '' };
}

function value(id: string, text: string): Value {
  return { id, type: 'text', text };
}

const months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

// Vary the title syntax. The end date always comes from the last performance.
function concert(end: Temporal.PlainDate, format: number) {
  const month = required(months[end.month - 1]);
  const day = String(end.day);
  const year = String(end.year);
  if (format === 1 && end.day > 1)
    return `${month} ${String(end.day - 1)}-${day}, ${year}`;
  if (format === 2 && end.month > 1) {
    const start = end.subtract({ days: end.day });
    return `${required(months[start.month - 1])} ${String(start.day)}-${month} ${day}, ${year}`;
  }
  return `${month} ${day}, ${year}`;
}

const yesNo = ['No', 'Yes'];
const results = [
  'Accepted',
  'Waitlist',
  'Rejected',
  'Cancelled',
  'Membership Offered',
];
const resultIndex = new Map([
  ['accepted', 0],
  ['waitlisted', 1],
  ['declined', 2],
  ['withdrawn', 3],
]);

export function renderMonday(
  { rows, shape }: SyntheticOrg,
  options: { otherBoards?: number; largeBoard?: boolean } = {},
): FakeMondayScenario {
  let next = 800000;
  const id = () => String(next++);
  const ensemble = required(rows.ensemble[0]);
  const sections = rows.section.filter(
    (s) => s.parentSectionId !== null && s.ensembleId === ensemble.id,
  );
  const voices = sections.map((s) => required(s.abbreviation));
  const voiceIds = new Map(sections.map((s, i) => [s.id, i]));
  const people = new Map(rows.orgPerson.map((p) => [p.id, p]));
  const baseColumns = [
    column('email', 'Email', 'email'),
    statuses(
      'voice',
      'Voice Part',
      voices,
      sections.map((s) => s.color),
    ),
  ];
  function person(
    orgPersonId: string,
    groupId: string,
    sectionId: string | null,
    includeEmail = true,
  ): Item {
    const p = required(people.get(orgPersonId));
    const email = includeEmail ? p.email : null;
    return {
      id: id(),
      name: [p.givenName, p.familyName].filter(Boolean).join(' '),
      group: { id: groupId },
      column_values: [
        { id: 'email', type: 'email', text: email ? 'Contact' : '', email },
        status(
          'voice',
          voices,
          sectionId ? required(voiceIds.get(sectionId)) : null,
        ),
      ],
    };
  }

  const states = rows.rosterStateDef.map((s) => s.name);
  const stateIndex = new Map(rows.rosterStateDef.map((s, i) => [s.id, i]));
  const entries = new Map(
    rows.rosterEntry
      .filter((e) => e.validDuring.to === null)
      .map((e) => [
        e.productionId + '/' + e.orgPersonId,
        required(stateIndex.get(e.rosterStateDefId)),
      ]),
  );
  const groupNames = new Map(rows.personGroup.map((g) => [g.id, g.name]));
  const positions = new Map(rows.position.map((p) => [p.id, p.name]));
  // January-starting seasons have a bare year in the plan. Monday uses
  // both inclusive year endpoints even when they are the same year.
  const seasonLabel = (season: SyntheticOrg['rows']['season'][number]) =>
    String(season.startsOn.year) + '-' + String(season.endsOn.year).slice(-2);
  const boards: FakeBoard[] = [];
  for (const [s, season] of rows.season.entries()) {
    const { from } = seasonRange(season, shape.timeZone);
    const cycles = rows.production
      .filter((p) => p.seasonId === season.id)
      .map((p, i) => {
        const events = rows.event
          .filter((e) => e.productionId === p.id)
          .sort((a, b) => Temporal.Instant.compare(a.startsAt, b.startsAt));
        // A cancelled gig keeps its original date on the source board.
        const last = required(
          events.findLast((e) => e.status !== 'cancelled') ?? events.at(-1),
        );
        const date = last.startsAt
          .toZonedDateTimeISO(last.timeZone)
          .toPlainDate();
        return {
          id: 'cycle_' + String(i),
          title: concert(date, s % 3),
          productionId: p.id,
        };
      });
    const groups = rows.groupMembership.filter((g) =>
      g.validDuring.from.equals(from),
    );
    const positionsHeld = rows.positionHolder.filter((p) =>
      p.validDuring.from.equals(from),
    );
    const members = rows.sectionAssignment.filter(
      (a) => a.ensembleId === ensemble.id && a.validDuring.from.equals(from),
    );
    const items = members.map(({ orgPersonId, sectionId }, i) => {
      const item = person(orgPersonId, 'current', sectionId, i % 5 !== 4);
      const memberOf = (name: string) =>
        groups.some(
          (g) =>
            g.orgPersonId === orgPersonId && groupNames.get(g.groupId) === name,
        );
      const holds = (name: string) =>
        positionsHeld.some(
          (p) =>
            p.orgPersonId === orgPersonId &&
            positions.get(p.positionId) === name,
        );
      item.column_values.push(
        ...cycles.map((c) =>
          status(
            c.id,
            states,
            entries.get(c.productionId + '/' + orgPersonId) ?? null,
          ),
        ),
        {
          id: 'chorus',
          type: 'checkbox',
          checked: memberOf('Chorus Emails'),
          text: '',
        },
        value('social', memberOf('Social Emails') ? 'yEs' : 'No'),
        status('leader', yesNo, Number(holds('Section Leader'))),
        {
          id: 'coordinator',
          type: 'checkbox',
          checked: holds('Section Coordinator'),
          text: '',
        },
      );
      return item;
    });
    boards.push({
      id: id(),
      name: 'Roster ' + seasonLabel(season),
      state: s === 0 ? 'archived' : 'active',
      board_kind: 'private',
      groups: [
        { id: 'current', title: 'Current season', position: '10000' },
        { id: 'past', title: 'Did not rejoin', position: '20000' },
        {
          id: 'possible',
          title: 'Possible extended roster',
          position: '30000',
        },
      ],
      columns: [
        ...baseColumns,
        ...cycles.map((c) => statuses(c.id, c.title, states)),
        column('chorus', 'Chorus Emails', 'checkbox'),
        column('social', 'Social Emails'),
        statuses('leader', 'Section Leader', yesNo),
        column('coordinator', 'Section Coordinator', 'checkbox'),
      ],
      items,
    });
  }
  const seasonIds = new Map(
    rows.season.map((s, i) => [s.id, 'season_' + String(i)]),
  );
  const stages = new Map(rows.auditionStageDef.map((s) => [s.id, s.category]));
  const items = rows.audition.map((a, i) => {
    const item = person(
      a.orgPersonId,
      required(seasonIds.get(required(a.seasonId))),
      a.sectionId,
    );
    const inquired = required(a.inquiredAt).toZonedDateTimeISO(shape.timeZone);
    const date = required(a.scheduledAt).toZonedDateTimeISO(shape.timeZone);
    const stage = required(stages.get(a.auditionStageDefId));
    item.column_values.push(
      value('bio', 'Synthetic applicant ' + String(i)),
      value('website', 'https://example.test/' + String(i)),
      value('heard', 'Synthetic referral'),
      {
        id: 'inquired',
        type: 'date',
        date: inquired.toPlainDate().toString(),
        time: '',
        text: '',
      },
      {
        id: 'date',
        type: 'date',
        date: date.toPlainDate().toString(),
        time: date.toPlainTime().toString(),
        text: '',
      },
      status('result', results, required(resultIndex.get(stage))),
      value('notes', required(a.auditionNotes)),
    );
    return item;
  });
  boards.push({
    id: id(),
    name: 'Auditions',
    state: 'active',
    board_kind: 'private',
    groups: rows.season.map((s, i) => ({
      id: required(seasonIds.get(s.id)),
      title: seasonLabel(s),
      position: String((i + 1) * 10000),
    })),
    columns: [
      ...baseColumns,
      column('bio', 'Bio'),
      column('website', 'Website'),
      column('heard', 'How they heard about us'),
      column('inquired', 'Inquiry Date', 'date'),
      column('date', 'Audition Date', 'date'),
      statuses('result', 'Result', results),
      column('notes', 'Notes'),
    ],
    items,
  });

  if (options.largeBoard) {
    const template = required(boards[0]);
    const row = required(template.items[0]);
    boards.push({
      ...template,
      id: id(),
      name: 'Roster 2001-02',
      state: 'active',
      items: Array.from({ length: 1234 }, (_, i) => ({
        ...row,
        id: id(),
        name: 'Synthetic singer ' + String(i),
      })),
    });
  }
  for (let n = 0; n < (options.otherBoards ?? 0); n++) {
    boards.push({
      id: id(),
      name: 'Other ' + String(n),
      state: 'active',
      board_kind: 'private',
      groups: [],
      columns: [],
      items: [],
    });
  }
  return { workspaceId: '700000', boards };
}
