import type { components } from '@tactus/api-client';

type Item = components['schemas']['ReviewItem'];
type Proposal<K extends Item['kind']> = Extract<
  Item['proposal'],
  { kind: K }
>['value'];
type Choice<K extends Item['kind']> = Extract<
  Item['defaultValue'],
  { kind: K }
>['value'];

function item<K extends Item['kind']>(
  index: number,
  kind: K,
  proposal: Proposal<K>,
  value: Choice<K>,
  blocking = false,
): Item {
  return {
    id: '01920000-0000-7000-8000-00000001' + String(index).padStart(4, '0'),
    kind,
    proposal: { kind, value: proposal } as Item['proposal'],
    defaultValue: { kind, value } as Item['defaultValue'],
    blocking,
    status: blocking ? 'pending' : 'defaulted',
    changedSinceDecision: false,
  };
}

export function key(id: string) {
  return {
    sourceId: '01920000-0000-7000-8000-000000005705',
    type: 'synthetic.account',
    id,
  };
}

const account = {
  displayName: 'Sky Example',
  emails: ['sky@example.test'],
  context: 'ChoirGenius account',
};
const roster = {
  displayName: account.displayName,
  emails: [] as string[],
  context: 'Monday · Roster 2025-26',
};
export const hostileName = '<img src=x onerror=alert(1)>';
export function clusters(
  count = 202,
): components['schemas']['ImportReviewCluster'][] {
  return Array.from({ length: count }, (_, index) => {
    const first = index === 0;
    const last = index === count - 1;
    return {
      id: '01920000-0000-7000-8000-00000002' + String(index).padStart(4, '0'),
      clusterKey: key(first ? 'A' : last ? 'B' : 'member-' + String(index)),
      clusterRevision: index.toString(16).padStart(64, '0'),
      displayName: first
        ? 'Own Example'
        : last
          ? 'Ash Example'
          : 'Singer Example ' + String(index),
      emails: first ? account.emails : last ? ['ash.late@example.test'] : [],
      context: first ? account.context : roster.context,
    };
  });
}
const season = {
  name: 'Winter 2025',
  startsOn: '2025-01-01',
  endsOn: '2025-12-31',
};
const next = {
  name: 'Winter 2026',
  startsOn: '2026-01-01',
  endsOn: '2026-12-31',
};
const preset = { preset: 'generic' } as const;
const fields = {
  website: { action: 'field', label: 'Site' },
  heard_about: { action: 'drop' },
} as const;
const skipped = { untracked: 2, cancelled: 1 };

export function rosterOverride() {
  const rule = { enabled: true, label: 'Partial' };
  return item(25, 'rosters.partial_override', rule, rule);
}

export function reviews(): Item[] {
  const edited = rosterOverride();
  edited.status = 'decided';
  edited.decidedValue = {
    kind: 'rosters.partial_override',
    value: { enabled: false, label: 'Part time' },
  };
  return [
    {
      ...item(
        1,
        'identity.link',
        { left: account, right: roster, reason: 'name' },
        'same',
        true,
      ),
      changedSinceDecision: true,
    },
    item(
      2,
      'identity.partition',
      {
        members: [
          { ...roster, displayName: 'Sky B. Example' },
          account,
          { ...roster, displayName: 'Sky C. Example' },
        ],
        memberKeys: [key('B'), key('A'), key('C')],
      },
      [[key('A'), key('C')], [key('B')]],
      true,
    ),
    item(
      3,
      'identity.email_match',
      { left: account, right: { ...roster, emails: account.emails } },
      'same',
    ),
    item(
      4,
      'identity.shared_email',
      { left: account, right: { ...account, displayName: 'Ash Example' } },
      'different',
    ),
    item(
      5,
      'identity.unmatched',
      { ...account, displayName: hostileName, clusterKey: key('A') },
      'create',
    ),
    item(
      6,
      'people.emails',
      { displayName: account.displayName, emails: account.emails },
      'first',
    ),
    item(
      7,
      'attendance.unresolved_row',
      {
        rowName: 'Example Sky',
        resolution: 'ambiguous',
        cellCount: 9,
        matches: [
          { clusterKey: key('A'), displayName: 'Sky Example' },
          { clusterKey: key('B'), displayName: 'Ash Example' },
        ],
      },
      { action: 'drop' },
    ),
    item(
      8,
      'structure.section_disagreement',
      {
        displayName: account.displayName,
        monday: 'S1',
        choirgenius: 'S2',
        season: season.name,
      },
      'monday',
      true,
    ),
    item(
      9,
      'structure.voice_part',
      { label: 'S1', color: '#aa2277' },
      {
        action: 'section',
        parent: 'Soprano',
        name: 'Soprano 1',
        color: '#aa2277',
        abbreviation: 'S1',
      },
    ),
    item(
      10,
      'structure.voice_part',
      { label: 'Conductor', color: null },
      { action: 'none' },
      true,
    ),
    item(
      11,
      'structure.season_start',
      { monthDay: '01-01' },
      { monthDay: '01-01' },
    ),
    item(12, 'structure.season', season, season),
    item(13, 'structure.season', next, next),
    item(
      14,
      'structure.ensemble',
      { name: 'Example Choir' },
      { name: 'Example Choir' },
    ),
    item(
      15,
      'taxonomy.cg_label',
      { name: 'Tour' },
      { action: 'group', name: 'Tour' },
    ),
    item(
      16,
      'taxonomy.cg_subgroup',
      { name: 'Council' },
      { action: 'group', name: 'Council' },
    ),
    item(
      17,
      'taxonomy.monday_flag',
      { flag: 'sectionLeader' },
      { action: 'position', name: 'Section leader' },
    ),
    item(
      18,
      'schedule.event_type',
      { name: null, typeId: '8' },
      {
        name: 'Event type 8',
        productionRole: 'standalone',
        color: '#5599bb',
        tracksAttendance: false,
        defaultWeight: '1.00',
      },
      true,
    ),
    item(
      19,
      'schedule.production',
      {
        title: 'Spring program',
        startsOn: '2025-04-05',
        endsOn: '2025-05-21',
        season: next.name,
        source: 'monday',
        events: [
          {
            date: '2025-04-05',
            title: 'First reading',
            type: 'Rehearsal',
            weight: '1.00',
          },
          {
            date: '2025-05-18',
            title: 'Dress rehearsal',
            type: 'Rehearsal',
            weight: '1.50',
          },
          {
            date: '2025-05-20',
            title: 'Festival rehearsal',
            type: 'Rehearsal',
            weight: '2.50',
          },
          {
            date: '2025-05-21',
            title: 'Spring evening',
            type: 'Performance',
            weight: '3.00',
          },
        ],
      },
      { name: 'Spring concert', kind: 'cycle', include: true },
    ),
    item(
      30,
      'schedule.production',
      {
        title: 'Festival matinee',
        startsOn: '2025-05-20',
        endsOn: '2025-05-24',
        season: season.name,
        source: 'choirgenius',
        events: [
          {
            date: '2025-05-24',
            title: 'Festival matinee',
            type: 'Performance',
            weight: '1.00',
          },
        ],
      },
      { name: 'Festival set', kind: 'cycle', include: true },
    ),
    item(20, 'schedule.weight_rules', preset, {
      rules: [{ titleContains: 'Dress', weight: 1.5 }],
    }),
    item(
      21,
      'schedule.unplaced_events',
      { count: 2 },
      { action: 'standalone' },
    ),
    item(
      22,
      'auditions.result_label',
      { label: 'Invited' },
      { name: 'Invited', category: 'scheduled' },
      true,
    ),
    item(
      23,
      'auditions.group_season',
      { groupTitle: 'Fall auditions', seasonNames: [season.name, next.name] },
      { action: 'skip' },
      true,
    ),
    item(24, 'auditions.custom_fields', fields, fields),
    edited,
    item(
      26,
      'rosters.status_label',
      { label: 'In', color: '#227799' },
      { action: 'state', name: 'In', color: '#227799', category: 'on_roster' },
    ),
    item(27, 'rsvp.values', preset, {
      0: 'no',
      1: 'yes',
      0.5: 'maybe',
      v: 'virtual',
    }),
    item(28, 'attendance.values', preset, {
      defs: [
        {
          name: 'Present',
          category: 'present',
          color: '#339922',
          credit: '1.000',
          sortOrder: 1,
          flagInDebrief: false,
        },
        {
          name: 'Absent',
          category: 'absent',
          color: '#882233',
          credit: '0.000',
        },
      ],
      map: {
        0: 'Absent',
        1: 'Present',
        0.5: { normal: 'Present', weighted: 'Present' },
      },
    }),
    item(29, 'attendance.skipped', skipped, skipped),
  ];
}

export function future(): Item {
  const kind = 'future.import';
  return {
    ...reviews()[0],
    kind,
    proposal: { kind, value: 'New source' },
    defaultValue: { kind, value: 'New mapping' },
    decidedValue: { kind, value: 'Saved mapping' },
    status: 'decided',
    changedSinceDecision: false,
  } as unknown as Item;
}
export function many(count: number): Item[] {
  return Array.from({ length: count }, (_, index) => {
    const displayName = 'Singer Example ' + String(index + 1);
    return item(
      index + 1,
      'identity.link',
      {
        left: { ...account, displayName },
        right: { ...roster, displayName },
        reason: 'name',
      },
      'same',
      true,
    );
  });
}
