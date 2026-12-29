import { Temporal } from '@tactus/clock';
import { WeeklyCadence } from '@tactus/domain';
import { expect, test } from 'vitest';
import { cadenceOccurrences } from './cadence.ts';
import { createReportKindRegistry } from '../reports/registry.ts';
import { rsvpListReportKind } from '../testing.ts';

const daily = [1, 2, 3, 4, 5, 6, 7];
function occurrences(
  time: string,
  after: string,
  upTo: string,
  weekdays = daily,
  timeZone = 'America/New_York',
) {
  return cadenceOccurrences({ time, weekdays }, timeZone, {
    after: Temporal.Instant.from(after),
    upTo: Temporal.Instant.from(upTo),
  }).map((v) => v.toString());
}
test('22:00 daily stays local across DST, open left and closed right', () => {
  const week = occurrences('22:00', '2026-03-05T03:00Z', '2026-03-12T02:00Z');
  expect(week).toHaveLength(7);
  expect(week.slice(2, 4)).toEqual([
    '2026-03-08T03:00:00Z',
    '2026-03-09T02:00:00Z',
  ]);
  expect(
    occurrences('22:00', '2026-03-05T03:00Z', '2026-03-12T02:00Z', [2]),
  ).toEqual(['2026-03-11T02:00:00Z']);
});
test('a gap moves forward and a fold resolves to its first occurrence', () => {
  expect(
    occurrences('02:30', '2026-03-08T05:00Z', '2026-03-09T04:00Z'),
  ).toEqual(['2026-03-08T07:30:00Z']);
  expect(
    occurrences('01:30', '2026-11-01T04:00Z', '2026-11-02T05:00Z'),
  ).toEqual(['2026-11-01T05:30:00Z']);
});
test('a Saturday gap crossing midnight in Nuuk stays in the correct instant window', () => {
  const saturday = (after: string, upTo: string) =>
    occurrences('23:30', after, upTo, [6], 'America/Nuuk');
  const shifted = '2026-03-29T01:30:00Z';
  expect(saturday('2026-03-29T01:15Z', '2026-03-29T02:15Z')).toEqual([shifted]);
  expect(saturday('2026-03-29T01:15Z', shifted)).toEqual([shifted]);
  expect(saturday(shifted, '2026-03-29T02:15Z')).toEqual([]);
});
test('a skipped Friday in Apia counts once even when Saturday is also scheduled', () => {
  for (const weekdays of [[5], [5, 6]])
    expect(
      occurrences(
        '09:00',
        '2011-12-29T15:00Z',
        '2011-12-31T03:00Z',
        weekdays,
        'Pacific/Apia',
      ),
    ).toEqual(['2011-12-30T19:00:00Z']);
});
test('cadences reject invalid, empty, duplicate or unsorted weekdays and malformed local times', () => {
  for (const weekdays of [[], [0], [8], [1, 1], [3, 1]])
    expect(WeeklyCadence.safeParse({ time: '09:00', weekdays }).success).toBe(
      false,
    );
  for (const time of ['24:00', '7:5', '10:60'])
    expect(WeeklyCadence.safeParse({ time, weekdays: daily }).success).toBe(
      false,
    );
});
test('registries reject duplicates and templates with undeclared fields at startup', () => {
  const kind = rsvpListReportKind;
  expect(() => createReportKindRegistry([kind, kind])).toThrow();
  expect(() =>
    createReportKindRegistry([
      { ...kind, template: { ...kind.template, text: '{{ undeclared }}' } },
    ]),
  ).toThrow();
  expect(createReportKindRegistry([kind]).kinds()).toEqual(['rsvp_list']);
});
