import { Temporal } from '@tactus/clock';
import { describe, expect, test } from 'vitest';
import {
  allDayRange,
  CreateEventInput,
  effectiveInvitationMode,
  effectiveWeight,
  EventTiming,
  INVITATION_MODES,
  PRODUCTION_CREATE_STATES,
  PRODUCTION_STATES,
  productionTransition,
  Weight,
  type InvitationMode,
  type ProductionState,
} from './index.ts';

const F = 'forward';
const B = 'backward';
const X = 'invalid';

// Rows are `from`, columns are `to`, both in PRODUCTION_STATES order (operator, 2026-11-01).
const EXPECTED: Record<
  ProductionState,
  Record<ProductionState, typeof F | typeof B | typeof X>
> = {
  proposed: {
    proposed: X,
    polling: F,
    confirmed: F,
    completed: F,
    cancelled: F,
  },
  polling: {
    proposed: B,
    polling: X,
    confirmed: F,
    completed: F,
    cancelled: F,
  },
  confirmed: {
    proposed: B,
    polling: B,
    confirmed: X,
    completed: F,
    cancelled: F,
  },
  completed: {
    proposed: B,
    polling: B,
    confirmed: B,
    completed: X,
    cancelled: X,
  },
  cancelled: {
    proposed: B,
    polling: B,
    confirmed: B,
    completed: X,
    cancelled: X,
  },
};

describe('invariant 7: productionTransition()', () => {
  const pairs = PRODUCTION_STATES.flatMap((from) =>
    PRODUCTION_STATES.map((to) => [from, to] as const),
  );

  test('covers all 25 pairs', () => {
    expect(pairs).toHaveLength(25);
  });

  test.each(pairs)('%s → %s', (from, to) => {
    const expected = EXPECTED[from][to];
    expect(productionTransition(from, to)).toEqual(
      expected === X ? { ok: false } : { ok: true, direction: expected },
    );
  });

  test('every backward target is a create state', () => {
    for (const [from, to] of pairs) {
      const result = productionTransition(from, to);
      if (result.ok && result.direction === 'backward') {
        expect(PRODUCTION_CREATE_STATES).toContain(to);
      }
    }
  });
});

describe('effectiveWeight()', () => {
  test.each([
    [null, '1.25'],
    ['0.00', '0.00'],
    ['2.00', '2.00'],
  ])('override %s gives %s', (weightOverride, expected) => {
    expect(effectiveWeight({ weightOverride }, { defaultWeight: '1.25' })).toBe(
      expected,
    );
  });
});

describe('effectiveInvitationMode()', () => {
  const type = { defaultInvitationMode: 'rsvp' as InvitationMode };
  test.each([
    ['must_attend', 'may_apply', 'must_attend'],
    ['must_attend', null, 'must_attend'],
    [null, 'may_apply', 'may_apply'],
    [null, null, 'rsvp'],
  ] as const)(
    'event %s, production %s → %s',
    (eventMode, productionMode, expected) => {
      expect(
        effectiveInvitationMode({
          event: { invitationModeOverride: eventMode },
          production: { invitationModeOverride: productionMode },
          eventType: type,
        }),
      ).toBe(expected);
    },
  );

  test('a standalone event falls back to its type', () => {
    for (const mode of [null, 'calendar_only'] as const) {
      expect(
        effectiveInvitationMode({
          event: { invitationModeOverride: mode },
          production: null,
          eventType: type,
        }),
      ).toBe(mode ?? 'rsvp');
    }
    expect(INVITATION_MODES).toContain(type.defaultInvitationMode);
  });
});

describe('allDayRange()', () => {
  const date = (s: string) => Temporal.PlainDate.from(s);

  test('runs from the start of the first day to the start of the day after the last', () => {
    const range = allDayRange(
      date('2026-11-27'),
      date('2026-11-29'),
      'America/New_York',
    );
    expect(range.from.toString()).toBe('2026-11-27T05:00:00Z');
    expect(range.to.toString()).toBe('2026-11-30T05:00:00Z');
  });

  test('a day with a DST change spans 25 or 23 hours', () => {
    const fallBack = allDayRange(
      date('2026-11-01'),
      date('2026-11-01'),
      'America/New_York',
    );
    expect(fallBack.from.until(fallBack.to).total('hours')).toBe(25);
    const springForward = allDayRange(
      date('2026-03-08'),
      date('2026-03-08'),
      'America/New_York',
    );
    expect(springForward.from.until(springForward.to).total('hours')).toBe(23);
  });
});

describe('Weight', () => {
  test.each([
    [0, '0.00'],
    ['0', '0.00'],
    [2, '2.00'],
    ['1.5', '1.50'],
    [0.25, '0.25'],
    ['999.99', '999.99'],
  ] as const)('accepts %j as %s', (input, stored) => {
    expect(Weight.parse(input)).toBe(stored);
  });

  test.each([-1, '-1', 1000, '1000', 0.125, '0.125', '01', '1.', '', NaN, 'x'])(
    'rejects %j',
    (input) => {
      expect(Weight.safeParse(input).success).toBe(false);
    },
  );
});

describe('EventTiming', () => {
  test('a timed event takes instants and an optional call time; an all-day one takes dates', () => {
    expect(
      EventTiming.parse({
        allDay: false,
        startsAt: '2026-11-03T00:00:00Z',
        endsAt: '2026-11-03T02:30:00Z',
        callAt: '2026-11-02T23:30:00Z',
      }),
    ).toMatchObject({ allDay: false, callAt: '2026-11-02T23:30:00Z' });
    expect(
      EventTiming.parse({
        allDay: true,
        startDate: '2026-11-27',
        endDate: '2026-11-29',
        callAt: '2026-11-27T12:00:00Z',
      }),
    ).toEqual({ allDay: true, startDate: '2026-11-27', endDate: '2026-11-29' });
    expect(
      EventTiming.safeParse({ allDay: true, startsAt: '2026-11-27T00:00:00Z' })
        .success,
    ).toBe(false);
  });

  test('error messages never quote the input', () => {
    const canary = 'Synthetic-canary-7731';
    const result = CreateEventInput.safeParse({
      eventTypeId: canary,
      title: { canary },
      timing: { allDay: false, startsAt: canary, endsAt: canary },
      location: 42,
      weightOverride: canary,
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain(canary);
  });
});
