// The attendance policy's pure rules (#62): projection, escalation steps, at-risk status, the exact
// decimal helpers, the input contract, and the Cantori preset.
import { describe, expect, test } from 'vitest';
import {
  ATTENDANCE_POLICY_PRESETS,
  AttendancePolicyInput,
  isAtRisk,
  isUnmarked,
  projectedCredit,
  stepFor,
} from './attendance-policy.ts';
import { RSVP_VALUES } from './attendance.ts';
import { addDecimals, compareDecimals } from './decimal.ts';

const STEPS = [
  { position: 1, threshold: '2' },
  { position: 2, threshold: '3' },
  { position: 3, threshold: '4.50' },
];

test('only an expected person without a mark at a past event is unmarked', () => {
  const absence = { expected: true, past: true, marked: false };
  expect(isUnmarked(absence)).toBe(true);
  expect(isUnmarked({ ...absence, expected: false })).toBe(false);
  expect(isUnmarked({ ...absence, past: false })).toBe(false);
  expect(isUnmarked({ ...absence, marked: true })).toBe(false);
});

describe('projectedCredit()', () => {
  test('no projects 0, partial 0.5, and nothing else projects', () => {
    expect([...RSVP_VALUES, null].map((v) => [v, projectedCredit(v)])).toEqual([
      ['yes', null],
      ['no', '0'],
      ['maybe', null],
      ['partial', '0.5'],
      ['virtual', null],
      [null, null],
    ]);
  });
});

describe('stepFor()', () => {
  test.each([
    ['0', null],
    ['1.99999', null],
    ['2', 1],
    ['2.00', 1],
    ['2.99', 1],
    ['3', 2],
    ['4.49', 2],
    ['4.5', 3],
    ['100', 3],
  ])('%s points reaches step %s', (points, step) => {
    expect(stepFor(points, STEPS)).toBe(step);
  });

  test('an empty ladder has no step', () => {
    expect(stepFor('10', [])).toBeNull();
  });

  test('the highest reached step wins whatever the order of the list', () => {
    expect(stepFor('5', [...STEPS].reverse())).toBe(3);
  });
});

describe('isAtRisk()', () => {
  test.each([
    ['4', '0', '3', true, true],
    ['2', '0', '3', true, false],
    ['3', '0', '3', true, true],
    ['1', '2', '3', true, true],
    ['1', '2', '3', false, false],
    ['0', '2', '3', true, false],
    ['2.50', '0', '2.5', true, true],
    ['2', '0.5', '2.50', true, true],
    ['2.49', '0', '2.5', true, false],
  ])(
    '%s so far, %s projected, threshold %s, counting %s: %s',
    (soFar, projected, threshold, countsProjected, expected) => {
      expect(isAtRisk({ soFar, projected, threshold, countsProjected })).toBe(
        expected,
      );
    },
  );

  test('no threshold means nobody is at risk', () => {
    expect(
      isAtRisk({
        soFar: '99',
        projected: '0',
        threshold: null,
        countsProjected: true,
      }),
    ).toBe(false);
  });
});

describe('exact decimals', () => {
  test('addDecimals() is exact and normalized', () => {
    expect(addDecimals('0.1', '0.2')).toBe('0.3');
    expect(addDecimals('2.50', '0')).toBe('2.5');
    expect(Array.from({ length: 10 }, () => '0.5').reduce(addDecimals)).toBe(
      '5',
    );
  });

  test('compareDecimals() ignores trailing zeros', () => {
    expect(compareDecimals('2.50', '2.5')).toBe(0);
    expect(compareDecimals('2.49999', '2.5')).toBeLessThan(0);
    expect(compareDecimals('10', '9.99')).toBeGreaterThan(0);
  });
});

describe('AttendancePolicyInput', () => {
  const ok = {
    name: 'Synthetic ladder',
    scope: 'production',
    windowDays: null,
    atRiskThreshold: '3',
    atRiskCountsProjected: true,
    steps: [{ threshold: '2', name: '2nd absence', guidance: '' }],
  };
  const accepts = (patch: object) =>
    AttendancePolicyInput.safeParse({ ...ok, ...patch }).success;

  test('names and guidance must be storable as PostgreSQL text', () => {
    const text = 'Synthetic\u0000text';
    const step = { threshold: '2', name: 'Step', guidance: '' };
    expect(accepts({ name: text })).toBe(false);
    expect(accepts({ steps: [{ ...step, name: text }] })).toBe(false);
    expect(accepts({ steps: [{ ...step, guidance: text }] })).toBe(false);
    expect(accepts({ steps: [{ ...step, guidance: 'First\nSecond' }] })).toBe(
      true,
    );
  });

  test('bounds', () => {
    expect(accepts({})).toBe(true);
    expect(accepts({ name: '' })).toBe(false);
    expect(accepts({ name: 'x'.repeat(80) })).toBe(true);
    expect(accepts({ name: 'x'.repeat(81) })).toBe(false);
    expect(accepts({ scope: 'year' })).toBe(false);
    expect(accepts({ windowDays: 0 })).toBe(false);
    expect(accepts({ windowDays: 367 })).toBe(false);
    expect(accepts({ windowDays: 1.5 })).toBe(false);
    expect(accepts({ atRiskThreshold: null })).toBe(true);
    for (const bad of ['0', '0.00', '-1', '1.234', '10000', 'three']) {
      expect(accepts({ atRiskThreshold: bad })).toBe(false);
    }
    const step = { threshold: '2', name: 'n', guidance: 'g' };
    expect(accepts({ steps: [{ ...step, threshold: '0' }] })).toBe(false);
    expect(accepts({ steps: [{ ...step, name: '' }] })).toBe(false);
    expect(accepts({ steps: [{ ...step, guidance: 'g'.repeat(2000) }] })).toBe(
      true,
    );
    expect(accepts({ steps: [{ ...step, guidance: 'g'.repeat(2001) }] })).toBe(
      false,
    );
  });
});

test('the cantori preset: per production, at risk at 3 counting projected, steps at 2 to 5', () => {
  const preset = ATTENDANCE_POLICY_PRESETS.cantori;
  expect(AttendancePolicyInput.parse(preset)).toEqual(preset);
  expect(preset).toMatchObject({
    scope: 'production',
    windowDays: null,
    atRiskThreshold: '3',
    atRiskCountsProjected: true,
  });
  expect(preset.steps.map((s) => [s.threshold, s.name, s.guidance])).toEqual([
    [
      '2',
      '2nd absence',
      'The Section Leader checks in verbally or in writing. The singer sits next to the Section Leader during rehearsal.',
    ],
    [
      '3',
      '3rd absence',
      'The Section Leader emails the singer directly to discuss attendance and support continued participation.',
    ],
    [
      '4',
      '4th absence',
      'The Artistic Director briefly checks musical preparation and readiness. A singer who is insufficiently prepared may be asked to withdraw from the concert cycle.',
    ],
    [
      '5',
      '5th absence',
      'The singer is ineligible to sing in that concert cycle, without exception.',
    ],
  ]);
});
