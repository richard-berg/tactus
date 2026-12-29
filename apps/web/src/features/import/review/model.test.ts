import { expect, test } from 'vitest';
import config from '../../../../vite.config.ts';
import type { ReviewCluster, ReviewItem } from '../queries.ts';
import { inputPattern, supported, type Field } from './fields.ts';
import {
  canSearchGrid,
  countsMatch,
  directoryTarget,
  matchingClusters,
  orderedMembers,
  screenOf,
  stillCurrent,
  suggestions,
  type Answer,
} from './model.ts';

const id = '01920000-0000-7000-8000-000000000077';
const item: ReviewItem = {
  id,
  kind: 'identity.link',
  status: 'pending',
  blocking: true,
  changedSinceDecision: false,
  proposal: {
    kind: 'identity.link',
    value: {
      left: {
        displayName: 'Ash Example',
        context: 'Example accounts',
        emails: [],
      },
      right: {
        displayName: 'Ash B. Example',
        context: 'Example roster',
        emails: [],
      },
      reason: 'partial_name',
    },
  },
  defaultValue: { kind: 'identity.link', value: 'different' },
};

test('a run poll detects per-kind changes even if the total pending count stays the same', () => {
  const counts = {
    'identity.link': { pending: 1, decided: 0, defaulted: 0 },
    'identity.email_match': { pending: 0, decided: 1, defaulted: 0 },
  };
  const email: ReviewItem = {
    ...item,
    kind: 'identity.email_match',
    status: 'decided',
  };
  expect(countsMatch(counts, [item, email])).toBe(true);
  expect(countsMatch(counts, [item])).toBe(false);
  expect(countsMatch(counts, [item, { ...email, status: 'defaulted' }])).toBe(
    false,
  );
  expect(
    countsMatch(counts, [
      { ...item, status: 'decided' },
      { ...email, status: 'pending' },
    ]),
  ).toBe(false);
});

test('partition positions follow encoded source keys across interleaved suggestions', () => {
  const key = (id: string) => ({
    id,
    sourceId: '01920000-0000-7000-8000-0000000000AB',
    type: 'example/key',
  });
  expect(orderedMembers([[key('C'), key('/A')], [key('B')]])).toEqual(
    ['/A', 'B', 'C'].map((id) => ({
      key: key(id),
      id:
        '01920000-0000-7000-8000-0000000000ab/example%2Fkey/' +
        encodeURIComponent(id),
    })),
  );
  const explicit = [key('B'), key('/A'), key('C')];
  expect(
    orderedMembers([[key('C'), key('/A')], [key('B')]], explicit).map(
      ({ key }) => key,
    ),
  ).toEqual(explicit);
});

test('existing people cannot be combined by individual or bulk decisions', () => {
  if (item.proposal.kind !== 'identity.link')
    throw new Error('Missing link fixture');
  const same = { kind: 'identity.link', value: 'same' } as const;
  const existing: ReviewItem = {
    ...item,
    proposal: {
      kind: 'identity.link',
      value: { ...item.proposal.value, reason: 'existing_entities' },
    },
  };
  expect(suggestions([{ ...existing, defaultValue: same }])).toEqual([]);
  expect(
    stillCurrent(
      [{ reviewItemId: id, value: same }],
      [existing],
      [existing],
      'decision',
    ),
  ).toBe(false);
  expect(
    stillCurrent(
      suggestions([existing]),
      [existing],
      [existing],
      'suggestions',
    ),
  ).toBe(true);
});

test('person search excludes the source and a link requires its original key and exact target revision', () => {
  const first: ReviewCluster = {
    id,
    clusterKey: { sourceId: id, type: 'example.account', id: 'A' },
    clusterRevision: '1'.repeat(64),
    context: 'Example roster',
    displayName: 'Sky Example',
    emails: ['sky@example.test'],
  };
  const second: ReviewCluster = {
    ...first,
    id: '01920000-0000-7000-8000-000000000078',
    clusterKey: { ...first.clusterKey, id: 'B' },
    clusterRevision: '2'.repeat(64),
    displayName: 'Ash Example',
    emails: ['other@example.test', 'late@example.test'],
  };
  const people = [first, second];
  expect(matchingClusters(people, first.clusterKey, ' example ')).toEqual([
    second,
  ]);
  expect(matchingClusters(people, first.clusterKey, 'ASH')).toEqual([second]);
  expect(matchingClusters(people, first.clusterKey, 'LaTe@')).toEqual([second]);
  expect(matchingClusters(people, first.clusterKey, 'sky')).toEqual([]);
  const unmatched: ReviewItem = {
    ...item,
    kind: 'identity.unmatched',
    defaultValue: { kind: 'identity.unmatched', value: 'create' },
    proposal: {
      kind: 'identity.unmatched',
      value: {
        displayName: first.displayName,
        emails: first.emails,
        context: first.context,
        clusterKey: first.clusterKey,
      },
    },
  };
  const canLink = (
    { clusterKey, clusterRevision }: ReviewCluster,
    directory: ReviewCluster[],
  ) =>
    stillCurrent(
      [
        {
          reviewItemId: id,
          value: {
            kind: 'identity.unmatched',
            value: { action: 'link', clusterKey, clusterRevision },
          },
        },
      ],
      [unmatched],
      [unmatched],
      'decision',
      directory,
    );
  expect(canLink(second, people)).toBe(true);
  expect(canLink(first, people)).toBe(false);
  expect(canLink(second, [first])).toBe(false);
  expect(
    canLink(second, [{ ...second, clusterRevision: '3'.repeat(64) }]),
  ).toBe(false);
  expect(canLink(second, [{ ...second, clusterKey: first.clusterKey }])).toBe(
    false,
  );
});

test('a reopened grid row can use a current directory target outside its suggestions unless tied to an account', () => {
  const person: ReviewCluster = {
    id,
    clusterKey: { sourceId: id, type: 'example.account', id: 'B' },
    clusterRevision: '2'.repeat(64),
    context: 'Example accounts',
    displayName: 'Ash Example',
    emails: ['ash@example.test'],
  };
  expect(matchingClusters([person], undefined, 'ASH@')).toEqual([person]);
  const kind = 'attendance.unresolved_row';
  const assignment: Answer = {
    reviewItemId: item.id,
    value: { kind, value: { action: 'assign', clusterKey: person.clusterKey } },
  };
  const pick = { ...assignment, gridRevision: person.clusterRevision };
  expect(directoryTarget(assignment)).toBeUndefined();
  expect(directoryTarget(pick)).toEqual({
    clusterKey: person.clusterKey,
    clusterRevision: person.clusterRevision,
  });
  for (const resolution of ['no_account', 'ambiguous', 'resolved'] as const) {
    const row = {
      rowName: 'Ashh Example',
      resolution,
      cellCount: 1,
      conflict: true,
      matches: resolution === 'resolved' ? [person] : [],
    };
    const grid: ReviewItem = {
      ...item,
      kind,
      proposal: { kind, value: row },
      defaultValue: { kind, value: { action: 'drop' } },
    };
    const canSave = (answer: Answer, directory: ReviewCluster[]) =>
      stillCurrent([answer], [grid], [grid], 'decision', directory);
    expect(canSearchGrid(row)).toBe(resolution !== 'resolved');
    expect(canSave(pick, [person])).toBe(resolution !== 'resolved');
    expect(canSave(pick, [])).toBe(false);
    expect(
      canSave(pick, [{ ...person, clusterRevision: '3'.repeat(64) }]),
    ).toBe(false);
    expect(canSave(assignment, [])).toBe(resolution === 'resolved');
  }
});

test('bulk continuation excludes replaced, decided or changed choices and adds no new decisions', () => {
  const answers = suggestions([item]);
  const canAccept = (after: ReviewItem[]) =>
    stillCurrent(answers, [item], after, 'suggestions');
  expect(answers).toEqual([{ reviewItemId: id, value: item.defaultValue }]);
  const replacement = { ...item, id: '01920000-0000-7000-8000-000000000088' };
  expect(canAccept([item, replacement])).toBe(true);
  expect(canAccept([replacement])).toBe(false);
  expect(canAccept([{ ...item, changedSinceDecision: true }])).toBe(false);
  expect(canAccept([{ ...item, status: 'decided' }])).toBe(false);
  expect(
    canAccept([
      { ...item, defaultValue: { kind: 'identity.link', value: 'same' } },
    ]),
  ).toBe(false);
  expect(
    suggestions([
      {
        ...item,
        kind: 'people.emails',
        defaultValue: { kind: 'people.emails', value: 'first' },
      },
    ]),
  ).toEqual([]);
});

test('edits and resets compare the displayed answer and proposal without rejecting unrelated changes', () => {
  if (item.proposal.kind !== 'identity.link')
    throw new Error('Missing link fixture');
  const updatedProposal: ReviewItem['proposal'] = {
    kind: 'identity.link',
    value: { ...item.proposal.value, reason: 'name' },
  };
  const decided: ReviewItem = {
    ...item,
    status: 'decided',
    decidedValue: { kind: 'identity.link', value: 'different' },
  };
  const other = { ...item, id: '01920000-0000-7000-8000-000000000088' };
  const value = { kind: 'identity.link', value: 'same' } as const;
  for (const action of [id, [{ reviewItemId: id, value }]]) {
    const canSave = (after: ReviewItem[]) =>
      stillCurrent(action, [decided, other], after, 'decision');
    expect(canSave([structuredClone(decided)])).toBe(true);
    expect(canSave([other])).toBe(false);
    expect(canSave([{ ...decided, proposal: updatedProposal }])).toBe(false);
    expect(canSave([{ ...decided, decidedValue: value }])).toBe(false);
    expect(canSave([{ ...decided, blocking: false }])).toBe(false);
  }
  expect(stillCurrent(id, [item], [item], 'decision')).toBe(false);
});

test('special cases route to people and unknown kinds have a generic home', () => {
  expect(screenOf('attendance.unresolved_row')).toBe('people');
  expect(screenOf('structure.section_disagreement')).toBe('people');
  expect(screenOf('taxonomy.cg_subgroup')).toBe('structure');
  expect(screenOf('schedule.production')).toBe('schedule');
  expect(screenOf('future.kind')).toBe('values');
});

function reviewFields() {
  const raw: unknown = config.define?.['__TACTUS_REVIEW_FIELDS__'];
  if (typeof raw !== 'string') throw new Error('Missing review definitions');
  return JSON.parse(raw) as Record<string, Field>;
}

test('whole-input validation preserves substring and anchored patterns from the generated schemas', () => {
  const definitions = reviewFields();
  function patternFor(kind: string, key: string) {
    const pattern = inputPattern(definitions[kind]?.properties?.[key]?.pattern);
    if (!pattern) throw new Error('Missing review field pattern');
    return new RegExp('^(?:' + pattern + ')$', 'v');
  }
  const label = patternFor('rosters.partial_override', 'label');
  expect('Partial').toMatch(label);
  expect(' Part time ').toMatch(label);
  expect('   ').not.toMatch(label);
  expect('').not.toMatch(label);
  const start = patternFor('structure.season_start', 'monthDay');
  expect('09-01').toMatch(start);
  expect('2026-09-01').not.toMatch(start);
  expect('09-01 ').not.toMatch(start);
});

test('every generic editor has supported Zod-derived fields without exposing read-only kinds', () => {
  const definitions = reviewFields();
  for (const [kind, field] of Object.entries(definitions)) {
    if (screenOf(kind) !== 'people') expect(supported(field), kind).toBe(true);
  }
  expect(
    definitions['structure.season']?.properties?.['startsOn']?.format,
  ).toBe('date');
  for (const kind of [
    'people.emails',
    'attendance.skipped',
    'schedule.unplaced_events',
  ])
    expect(definitions).not.toHaveProperty([kind]);
  expect(
    supported({ type: 'object', properties: { newShape: { type: 'string' } } }),
  ).toBe(false);
});
