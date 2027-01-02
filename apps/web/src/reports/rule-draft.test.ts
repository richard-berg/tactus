import { test, expect } from 'vitest';
import { parseDraft, createDraft, nodeCount } from './rule-draft.ts';

test('inclusive percentage endpoints and three decimal places stay exact', () => {
  const rate = (value: string) =>
    parseDraft({ kind: 'rate', weighted: false, op: 'gte', value });
  for (const [input, expected] of [
    ['0', '0.00'],
    ['0.001', '0.00001'],
    ['99.999', '0.99999'],
    ['100', '1.00'],
  ] as const)
    expect(rate(input)).toMatchObject({
      kind: 'rate',
      n: expected,
      weighted: false,
    });
  for (const invalid of ['', '1e1', '-1', '0.0001', '100.001', '999'])
    expect(rate(invalid)).toBeUndefined();
});

test('empty and fractional counts cannot become zero or invalid comparisons', () => {
  const absences = createDraft('absences');
  if (absences.kind !== 'absences') throw new Error('Unexpected option.');
  for (const value of ['', '1.5', '-1', '1e2', '1000001'])
    expect(parseDraft({ ...absences, value })).toBeUndefined();
  const draft = {
    kind: 'and' as const,
    of: [createDraft('not'), { ...absences, mandatoryOnly: true, value: '0' }],
  };
  expect(nodeCount(draft)).toBe(4);
  expect(parseDraft(draft)).toMatchObject({
    kind: 'and',
    of: [
      { kind: 'not', of: { kind: 'absencePoints', n: '2' } },
      { kind: 'absences', mandatoryOnly: true, n: 0 },
    ],
  });
});
