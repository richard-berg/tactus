import { expect, test } from 'vitest';
import config from '../../../../vite.config.ts';
import type { ReviewItem } from '../queries.ts';
import { supported, type Field } from './fields.ts';
import {
  orderedMembers,
  screenOf,
  stillPending,
  suggestions,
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
});

test('bulk continuation excludes replaced, decided or changed choices and adds no new decisions', () => {
  const answers = suggestions([item]);
  expect(answers).toEqual([{ reviewItemId: id, value: item.defaultValue }]);
  const replacement = { ...item, id: '01920000-0000-7000-8000-000000000088' };
  expect(stillPending(answers, [item], [item, replacement])).toBe(true);
  expect(stillPending(answers, [item], [replacement])).toBe(false);
  expect(
    stillPending(answers, [item], [{ ...item, changedSinceDecision: true }]),
  ).toBe(false);
  expect(stillPending(answers, [item], [{ ...item, status: 'decided' }])).toBe(
    false,
  );
  expect(
    stillPending(
      answers,
      [item],
      [{ ...item, defaultValue: { kind: 'identity.link', value: 'same' } }],
    ),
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

test('special cases route to people and unknown kinds have a generic home', () => {
  expect(screenOf('attendance.unresolved_row')).toBe('people');
  expect(screenOf('structure.section_disagreement')).toBe('people');
  expect(screenOf('taxonomy.cg_subgroup')).toBe('structure');
  expect(screenOf('schedule.production')).toBe('schedule');
  expect(screenOf('future.kind')).toBe('values');
});

test('every generic editor has supported Zod-derived fields without exposing read-only kinds', () => {
  const raw: unknown = config.define?.['__TACTUS_REVIEW_FIELDS__'];
  if (typeof raw !== 'string') throw new Error('Missing review definitions');
  const definitions = JSON.parse(raw) as Record<string, Field>;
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
