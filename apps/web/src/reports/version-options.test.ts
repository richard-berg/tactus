import { expect, test } from 'vitest';
import type { Production } from '../schedule/queries.ts';
import {
  adoptionLabels,
  effectiveInstant,
  eligibleProductions,
} from './version-options.ts';

test('policy dates use the organization zone and reject skipped or repeated local times', () => {
  const zone = 'America/New_York';
  expect(effectiveInstant('2031-06-18T18:30', zone)).toBe(
    '2031-06-18T22:30:00Z',
  );
  expect(effectiveInstant('2031-01-18T18:30', zone)).toBe(
    '2031-01-18T23:30:00Z',
  );
  for (const value of [
    '',
    '2027-02-31T11:00',
    '2027-03-14T02:30',
    '2027-11-07T01:30',
  ])
    expect(effectiveInstant(value, zone)).toBeUndefined();
});

test('only eligible productions in this ensemble are offered, including ones with no event', () => {
  const ensembleId = '01920000-0000-7000-8000-000000007101';
  const item: Production = {
    ensembleId,
    id: '01920000-0000-7000-8000-000000007102',
    seasonId: '01920000-0000-7000-8000-000000007103',
    name: 'Synthetic concert',
    state: 'confirmed',
    span: null,
    anchorAt: null,
    eventCount: 0,
  };
  for (const state of ['polling', 'proposed', 'confirmed'] as const) {
    const eligible = { ...item, state };
    expect(
      eligibleProductions(
        [
          { ...item, ensembleId: item.seasonId },
          { ...item, state: 'completed' },
          { ...item, state: 'cancelled' },
          eligible,
        ],
        ensembleId,
      ),
    ).toEqual([eligible]);
  }
});

test('production labels distinguish repeated local days and missing dates without relying on ID fragments', () => {
  const shared = {
    name: 'Synthetic gig',
    ensembleId: '01920000-0000-7000-8000-000000007101',
    seasonId: '01920000-0000-7000-8000-000000007103',
    state: 'confirmed',
    anchorAt: null,
    eventCount: 0,
  } as const;
  const items: Production[] = [
    { ...shared, id: '01920000-0000-7000-8000-000000007102', span: null },
    { ...shared, id: '01920000-0000-7000-9000-000000007102', span: null },
    {
      ...shared,
      id: '01920000-0000-7000-8000-000000007104',
      eventCount: 1,
      span: { from: '2027-02-01T22:00:00Z', to: '2027-02-01T23:00:00Z' },
    },
    {
      ...shared,
      id: '01920000-0000-7000-8000-000000007105',
      eventCount: 1,
      span: { from: '2027-02-02T03:00:00Z', to: '2027-02-02T05:00:00Z' },
    },
    {
      ...shared,
      id: '01920000-0000-7000-8000-000000007106',
      eventCount: 2,
      span: { from: '2027-02-02T22:00:00Z', to: '2027-02-04T01:00:00Z' },
    },
  ];
  const labels = adoptionLabels(items, 'America/New_York');
  expect(labels.map((item) => item.showId)).toEqual([
    true,
    true,
    true,
    true,
    false,
  ]);
  expect(labels.map((item) => item.id)).toEqual(items.map((item) => item.id));
  expect(labels[0]?.dates).toBeNull();
  expect(labels[3]?.dates?.from.toString()).toBe('2027-02-01');
  expect(labels[3]?.dates?.to.toString()).toBe('2027-02-01');
  expect(labels[4]?.dates?.to.toString()).toBe('2027-02-03');
  expect(
    adoptionLabels(items.slice(1, 3), 'America/New_York').every(
      (item) => !item.showId,
    ),
  ).toBe(true);
});
