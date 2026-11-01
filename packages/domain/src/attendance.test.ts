import { Temporal } from '@tactus/clock';
import { describe, expect, test } from 'vitest';
import {
  absencePoints,
  Credit,
  EVENT_SOURCES,
  RecordAttendanceInput,
  resolveWrite,
  RSVP_SOURCES,
  weightedCredit,
} from './index.ts';

// The reference preset (R2).
const PRESET = {
  Present: '1.000',
  Late: '0.500',
  Partial: '0.500',
  Absent: '0.000',
  Excused: null,
} as const;

describe('absencePoints()', () => {
  test.each([
    // value, weight, none, floor
    ['Present', '1.00', '0', '0'],
    ['Late', '1.00', '0.5', '0'],
    ['Partial', '1.00', '0.5', '0'],
    ['Late', '2.00', '1', '1'],
    ['Partial', '2.00', '1', '1'],
    ['Absent', '1.00', '1', '1'],
    ['Absent', '2.00', '2', '2'],
    ['Excused', '1.00', '0', '0'],
    ['Excused', '2.00', '0', '0'],
  ] as const)(
    '%s at weight %s: %s, or %s floored',
    (value, weight, none, floor) => {
      const credit = PRESET[value];
      expect(absencePoints({ credit, weight, rounding: 'none' })).toBe(none);
      expect(absencePoints({ credit, weight, rounding: 'floor' })).toBe(floor);
    },
  );

  test('is exact: credit 0.9 at weight 10 is 1 under floor (a float gives 0.999…)', () => {
    expect(
      absencePoints({ credit: '0.9', weight: '10', rounding: 'floor' }),
    ).toBe('1');
    expect(
      absencePoints({ credit: '0.900', weight: '10.00', rounding: 'none' }),
    ).toBe('1');
    expect(
      absencePoints({ credit: '0.333', weight: '999.99', rounding: 'none' }),
    ).toBe('666.99333');
  });
});

test('weightedCredit() is credit × weight, null when credit is null', () => {
  expect(weightedCredit({ credit: '0.500', weight: '2.00' })).toBe('1');
  expect(weightedCredit({ credit: '0.125', weight: '0.50' })).toBe('0.0625');
  expect(weightedCredit({ credit: '0.000', weight: '2.00' })).toBe('0');
  expect(weightedCredit({ credit: null, weight: '2.00' })).toBeNull();
});

describe('resolveWrite() (decision 3, invariant 34)', () => {
  const T = Temporal.Instant.from('2026-10-30T12:00:00Z');
  const times = {
    earlier: T.subtract({ seconds: 1 }),
    equal: T,
    later: T.add({ seconds: 1 }),
  } as const;
  const kinds = { real: 'admin', leave: 'leave' } as const;
  const expected = (
    existing: keyof typeof kinds,
    incoming: keyof typeof kinds,
    when: keyof typeof times,
  ) => {
    if (existing === 'real' && incoming === 'leave') return 'superseded';
    if (existing === 'leave' && incoming === 'real') return 'apply';
    return when === 'earlier' ? 'superseded' : 'apply';
  };
  const cases = (['real', 'leave'] as const).flatMap((existing) =>
    (['real', 'leave'] as const).flatMap((incoming) =>
      (['earlier', 'equal', 'later'] as const).map(
        (when) => [existing, incoming, when] as const,
      ),
    ),
  );

  test.each(cases)(
    'existing %s, incoming %s, %s',
    (existing, incoming, when) => {
      expect(
        resolveWrite(
          { source: kinds[existing], recordedAt: T },
          { source: kinds[incoming], recordedAt: times[when] },
        ),
      ).toBe(expected(existing, incoming, when));
    },
  );

  test('a first write always applies', () => {
    expect(
      resolveWrite(null, { source: 'leave', recordedAt: times.earlier }),
    ).toBe('apply');
  });
});

test('Credit accepts [0, 1] with at most three decimals, normalized', () => {
  expect(
    [0, 1, 0.5, '0.9', '1.000', '0.125'].map((c) => Credit.parse(c)),
  ).toEqual(['0.000', '1.000', '0.500', '0.900', '1.000', '0.125']);
  for (const bad of [-0.1, 1.001, '1.5', '0.1234', '.5', 0.0001, 'x']) {
    expect(Credit.safeParse(bad).success, String(bad)).toBe(false);
  }
});

test('RSVP sources are exactly self, admin, import, automation, all event sources (X1, K12)', () => {
  expect(RSVP_SOURCES).toEqual(['self', 'admin', 'import', 'automation']);
  for (const source of RSVP_SOURCES) expect(EVENT_SOURCES).toContain(source);
});

test('attendance.record takes only admin, kiosk, and qr sources', () => {
  const base = {
    orgPersonId: '01920000-0000-7000-8000-0000000000c1',
    eventId: '01920000-0000-7000-8000-0000000000c2',
    attendanceValueDefId: '01920000-0000-7000-8000-0000000000c3',
  };
  for (const source of ['admin', 'kiosk', 'qr']) {
    expect(RecordAttendanceInput.safeParse({ ...base, source }).success).toBe(
      true,
    );
  }
  for (const source of ['leave', 'import']) {
    expect(RecordAttendanceInput.safeParse({ ...base, source }).success).toBe(
      false,
    );
  }
});
