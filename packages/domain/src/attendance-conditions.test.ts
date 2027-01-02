import { describe, expect, test } from 'vitest';
import {
  AttendanceConditions,
  AttendanceExplanation,
  compileAttendanceConditions,
  type AttendanceCondition,
  type AttendanceConditionFact,
} from './attendance-conditions.ts';
import { MAX_ESCALATION_STEPS } from './attendance-policy-settings.ts';
import { AUDIENCE_LIMITS, COMPARISON_OPS } from './audience/index.ts';

const points = { kind: 'absencePoints', op: 'gte', n: '2' } as const;
const rate = { kind: 'rate', op: 'eq', n: '0' } as const;

describe('condition boundaries', () => {
  test('rejects cycles, deep input, excessive width and repeated subtrees over the shared node budget', () => {
    const cycle: { kind: string; of?: unknown } = { kind: 'not' };
    cycle.of = cycle;
    let deep: AttendanceCondition = points;
    for (let i = 1; i < AUDIENCE_LIMITS.maxDepth; i++)
      deep = { kind: 'not', of: deep };
    const wide = {
      kind: 'or',
      of: Array.from({ length: AUDIENCE_LIMITS.maxChildren }, () => points),
    };
    expect(AttendanceConditions.safeParse([deep, wide]).success).toBe(true);
    for (const input of [
      [cycle],
      [{ kind: 'not', of: deep }],
      [{ kind: 'and', of: [...wide.of, points] }],
      [wide, wide, wide, wide],
      Array.from({ length: MAX_ESCALATION_STEPS + 1 }, () => points),
    ])
      expect(AttendanceConditions.safeParse(input).success).toBe(false);
  });

  test('fails closed with fixed diagnostics for malformed groups, invalid units and unknown keys', () => {
    const marker = 'synthetic-private-key';
    for (const input of [
      [],
      [{ kind: 'and', of: [] }],
      [{ kind: 'not', of: [rate] }],
      [{ ...points, weighted: false }],
      [{ ...points, n: '-1' }],
      [{ ...rate, n: '1.00001' }],
      [{ ...rate, n: '0.000001' }],
      [{ kind: 'absences', category: 'awol', op: 'gte', n: 1.5 }],
      [{ ...points, [marker]: marker }],
    ]) {
      const result = AttendanceConditions.safeParse(input);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).not.toContain(marker);
    }
  });
});

const absent: AttendanceConditionFact = {
  eventId: '01920000-0000-7000-8000-000000007f01',
  credit: '0',
  weight: '2',
  mandatory: true,
  points: '2',
  absence: { kind: 'marked', unmarked: true },
};
const present: AttendanceConditionFact = {
  eventId: '01920000-0000-7000-8000-000000007f02',
  credit: '1',
  weight: '1',
  mandatory: false,
  points: '0',
  absence: null,
};

test('nested groups retain evidence for failed and negated branches and reuse it only within a person', () => {
  const explain = compileAttendanceConditions([
    {
      kind: 'and',
      of: [
        points,
        {
          kind: 'or',
          of: [
            { ...points, op: 'gt' },
            { kind: 'not', of: rate },
          ],
        },
      ],
    },
    {
      kind: 'absences',
      category: 'unmarked',
      mandatoryOnly: true,
      op: 'eq',
      n: 1,
    },
  ]);
  expect(AttendanceExplanation.parse(explain([absent, present], '2'))).toEqual({
    results: [
      {
        matched: true,
        leaves: [
          { matched: true, evidenceIndex: 0 },
          { matched: false, evidenceIndex: 0 },
          { matched: false, evidenceIndex: 1 },
        ],
      },
      { matched: true, leaves: [{ matched: true, evidenceIndex: 2 }] },
    ],
    evidence: [
      { numerator: '2', denominator: '1', eventIds: [absent.eventId] },
      {
        numerator: '1',
        denominator: '3',
        eventIds: [absent.eventId, present.eventId],
      },
      { numerator: '1', denominator: '1', eventIds: [absent.eventId] },
    ],
  });
  expect(explain([present], '0').results.map((r) => r.matched)).toEqual([
    false,
    false,
  ]);
});

test('rate comparisons are exact, default to weighted, and omit null credits', () => {
  const explain = compileAttendanceConditions([
    { ...rate, op: 'gt', n: '0.33333' },
    { ...rate, op: 'lt', n: '0.33334' },
    { ...rate, weighted: false, n: '0.5' },
  ]);
  const excluded = {
    ...present,
    eventId: '01920000-0000-7000-8000-000000007f03',
    credit: null,
  };
  const result = explain([absent, excluded, present], '2');
  expect(result.results.map((r) => r.matched)).toEqual([true, true, true]);
  expect(result.evidence).toHaveLength(2);
  expect(result.evidence.map((e) => e.denominator)).toEqual(['3', '2']);
  expect(
    result.evidence.every((e) => !e.eventIds.includes(excluded.eventId)),
  ).toBe(true);
});

test('with no denominator no operator matches, but its negation does', () => {
  const explain = compileAttendanceConditions([
    ...COMPARISON_OPS.map((op) => ({ ...rate, op })),
    { kind: 'not', of: rate },
  ]);
  for (const facts of [
    [],
    [{ ...present, credit: null }],
    [{ ...present, weight: '0' }],
  ]) {
    const result = explain(facts, '0');
    expect(result.results.map((r) => r.matched)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(result.evidence[0]?.denominator).toBe('0');
  }
});

test('current streak ends on a non-absence, longest retains the earliest tied run', () => {
  const explain = compileAttendanceConditions([
    { kind: 'consecutiveAbsences', run: 'current', op: 'lte', n: 0 },
    { kind: 'consecutiveAbsences', run: 'longest', op: 'gte', n: 1 },
  ]);
  const another = {
    ...absent,
    eventId: '01920000-0000-7000-8000-000000007f03',
  };
  expect(explain([absent, present], '2').results.map((r) => r.matched)).toEqual(
    [true, true],
  );
  const result = explain([absent, present, another], '4');
  expect(result.results.map((r) => r.matched)).toEqual([false, true]);
  expect(result.evidence.map((e) => e.eventIds)).toEqual([
    [another.eventId],
    [absent.eventId],
  ]);
});
