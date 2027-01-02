import type { components } from '@tactus/api-client';
import {
  AttendanceConditions,
  type AttendanceCondition,
} from '@tactus/domain/attendance-conditions';

type Leaf = Extract<AttendanceCondition, { op: string }>;
export type Draft =
  | { kind: 'and' | 'or'; of: Draft[] }
  | { kind: 'not'; of: Draft }
  | ({ op: Leaf['op']; value: string } & (
      | { kind: 'absencePoints' }
      | { kind: 'rate'; weighted: boolean }
      | {
          kind: 'absences';
          category: Extract<Leaf, { kind: 'absences' }>['category'];
          mandatoryOnly: boolean;
        }
      | { kind: 'consecutiveAbsences'; run: 'current' | 'longest' }
    ));

const points = (): Draft => ({ kind: 'absencePoints', op: 'gte', value: '2' });

export function createDraft(kind: Draft['kind']): Draft {
  switch (kind) {
    case 'absencePoints':
      return points();
    case 'rate':
      return { kind, weighted: true, op: 'lt', value: '75' };
    case 'absences':
      return {
        kind,
        category: 'any',
        mandatoryOnly: false,
        op: 'gte',
        value: '1',
      };
    case 'consecutiveAbsences':
      return { kind, run: 'current', op: 'gte', value: '2' };
    case 'and':
    case 'or':
      return { kind, of: [points()] };
    case 'not':
      return { kind, of: points() };
  }
}

// The editor displays a percentage. Shift the decimal point as text so
// 99.999% remains exactly 0.99999 at the evaluator.
function fraction(value: string) {
  const match = /^(\d{1,3})(?:\.(\d{1,3}))?$/.exec(value);
  if (!match?.[1]) return '';
  const digits = match[1].padStart(3, '0');
  return digits.slice(0, 1) + '.' + digits.slice(1) + (match[2] ?? '');
}

export type RuleInput = components['schemas']['AttendanceCondition'];
function expression(draft: Draft): RuleInput {
  switch (draft.kind) {
    case 'and':
    case 'or':
      return { kind: draft.kind, of: draft.of.map(expression) };
    case 'not':
      return { kind: draft.kind, of: expression(draft.of) };
    case 'absencePoints':
      return { kind: draft.kind, op: draft.op, n: draft.value };
    case 'rate':
      return {
        kind: draft.kind,
        op: draft.op,
        n: fraction(draft.value),
        weighted: draft.weighted,
      };
    default: {
      const { value, ...options } = draft;
      return {
        ...options,
        n: /^\d+$/.test(value) ? Number(value) : Number.NaN,
      };
    }
  }
}

export function parseDraft(draft: Draft) {
  const input = expression(draft);
  return AttendanceConditions.safeParse([input]).success ? input : undefined;
}
export function nodeCount(draft: Draft): number {
  switch (draft.kind) {
    case 'and':
    case 'or':
      return 1 + draft.of.reduce((n, child) => n + nodeCount(child), 0);
    case 'not':
      return 1 + nodeCount(draft.of);
    default:
      return 1;
  }
}
