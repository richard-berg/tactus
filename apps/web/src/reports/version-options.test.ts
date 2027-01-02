import { expect, test } from 'vitest';
import type { Production } from '../schedule/queries.ts';
import { effectiveInstant, eligibleProductions } from './version-options.ts';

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
