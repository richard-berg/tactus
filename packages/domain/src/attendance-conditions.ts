// A read-only companion to a ladder's thresholds. Share the audience grammar and limits,
// but inherit the evaluator's scope, time and tenant. Conditions cannot refer to other rules.
import { z } from 'zod';
import { weightedCredit } from './attendance.ts';
import { MAX_ESCALATION_STEPS } from './attendance-policy-settings.ts';
import { AUDIENCE_LIMITS, COMPARISON_OPS } from './audience/index.ts';
import { addDecimals, PRODUCT_SCALE, scaled } from './decimal.ts';

export { AUDIENCE_LIMITS, COMPARISON_OPS };
export const ABSENCE_KINDS = ['marked', 'awol'] as const;
const op = z.enum(COMPARISON_OPS);
const decimal = z.string().regex(/^\d{1,7}(\.\d{1,5})?$/);
const count = z.int().min(0).max(1_000_000);
export const AttendanceConditionLeaf = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('absencePoints'), op, n: decimal }),
  z.strictObject({
    kind: z.literal('rate'),
    weighted: z.boolean().optional(),
    op,
    n: z.string().regex(/^(0(\.\d{1,5})?|1(\.0{1,5})?)$/),
  }),
  z.strictObject({
    kind: z.literal('consecutiveAbsences'),
    run: z.enum(['current', 'longest']),
    op,
    n: count,
  }),
  z.strictObject({
    kind: z.literal('absences'),
    category: z.enum(['any', 'unmarked', ...ABSENCE_KINDS]),
    mandatoryOnly: z.boolean().optional(),
    op,
    n: count,
  }),
]);
type Leaf = z.infer<typeof AttendanceConditionLeaf>;
export type AttendanceCondition =
  | Leaf
  | { kind: 'and' | 'or'; of: AttendanceCondition[] }
  | { kind: 'not'; of: AttendanceCondition };

const expression: z.ZodType<AttendanceCondition> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.enum(['and', 'or']),
      of: z.array(expression).min(1).max(AUDIENCE_LIMITS.maxChildren),
    }),
    z.strictObject({ kind: z.literal('not'), of: expression }),
    AttendanceConditionLeaf,
  ]),
);

// Bound the entire evaluation before Zod recurses. Count repeated subtrees at each use.
// A cycle cannot pass the depth check. Only "of" can introduce recursive work.
function bounded(input: unknown): boolean {
  if (!Array.isArray(input) || input.length > MAX_ESCALATION_STEPS)
    return false;
  let nodes = 0;
  function visit(node: unknown, depth: number): boolean {
    if (depth > AUDIENCE_LIMITS.maxDepth || ++nodes > AUDIENCE_LIMITS.maxNodes)
      return false;
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    if (!('of' in node)) return true;
    const children = node.of;
    return Array.isArray(children)
      ? children.length <= AUDIENCE_LIMITS.maxChildren &&
          children.every((child: unknown) => visit(child, depth + 1))
      : visit(children, depth + 1);
  }
  return input.every((node: unknown) => visit(node, 1));
}

const roots = z.array(expression).min(1);
export const AttendanceConditions = z.unknown().transform((input, ctx) => {
  const parsed = bounded(input) && roots.safeParse(input);
  if (parsed && parsed.success) return parsed.data;
  // Even unknown keys in a strict object may contain private text.
  ctx.addIssue({ code: 'custom', message: 'Invalid attendance conditions' });
  return z.NEVER;
});

/** The evaluator passes only scored facts in (starts_at, event_id) order. */
export interface AttendanceConditionFact {
  eventId: string;
  credit: string | null;
  weight: string;
  points: string;
  mandatory: boolean;
  absence: { kind: (typeof ABSENCE_KINDS)[number]; unmarked: boolean } | null;
}

const total = z.string().regex(/^\d+(\.\d+)?$/);
const evidence = z.object({
  numerator: total,
  denominator: total,
  eventIds: z.array(z.uuid()),
});
type Evidence = z.infer<typeof evidence>;

/** One result per root. Leaves are in depth-first, left-to-right order, including failed branches.
 * Repeated comparisons of a measure share the same evidence entry. All fields are directory. */
export const AttendanceExplanation = z.object({
  results: z.array(
    z.object({
      matched: z.boolean(),
      leaves: z.array(
        z.object({
          matched: z.boolean(),
          evidenceIndex: z.int().nonnegative(),
        }),
      ),
    }),
  ),
  evidence: z.array(evidence),
});
type Explanation = z.infer<typeof AttendanceExplanation>;

function measureKey(node: Leaf): string {
  switch (node.kind) {
    case 'absencePoints':
      return node.kind;
    case 'rate':
      return node.weighted === false ? 'unweightedRate' : node.kind;
    case 'consecutiveAbsences':
      return node.run;
    case 'absences':
      return node.mandatoryOnly ? `mandatory:${node.category}` : node.category;
  }
}

function measure(
  node: Leaf,
  facts: readonly AttendanceConditionFact[],
  pointsSoFar: string,
): Evidence {
  switch (node.kind) {
    case 'absencePoints':
      return {
        numerator: pointsSoFar,
        denominator: '1',
        eventIds: facts
          .filter((fact) => fact.points !== '0')
          .map((fact) => fact.eventId),
      };
    case 'rate': {
      let numerator = '0';
      let denominator = '0';
      const eventIds: string[] = [];
      for (const fact of facts) {
        const weight = node.weighted === false ? '1' : fact.weight;
        const earned = weightedCredit({ credit: fact.credit, weight });
        if (earned === null) continue;
        numerator = addDecimals(numerator, earned);
        denominator = addDecimals(denominator, weight);
        eventIds.push(fact.eventId);
      }
      return { numerator, denominator, eventIds };
    }
    case 'absences': {
      const eventIds = facts
        .filter(
          ({ absence, mandatory }) =>
            absence &&
            (!node.mandatoryOnly || mandatory) &&
            (node.category === 'any' ||
              node.category === absence.kind ||
              (node.category === 'unmarked' && absence.unmarked)),
        )
        .map((fact) => fact.eventId);
      return { numerator: String(eventIds.length), denominator: '1', eventIds };
    }
    case 'consecutiveAbsences': {
      let current: string[] = [];
      let longest: string[] = [];
      for (const fact of facts) {
        if (fact.absence) {
          current.push(fact.eventId);
          if (current.length > longest.length) longest = current;
        } else {
          current = [];
        }
      }
      const eventIds = node.run === 'current' ? current : longest;
      return { numerator: String(eventIds.length), denominator: '1', eventIds };
    }
  }
}

// Like AttendanceScore, an empty rate fails every comparison (including equality with zero).
// Cross-multiply scaled integers so a repeating decimal is never rounded at a threshold.
function matches(node: Leaf, value: Evidence): boolean {
  const units = (n: string) => BigInt(scaled(n, PRODUCT_SCALE));
  const denominator = units(value.denominator);
  if (denominator === 0n) return false;
  const left = units(value.numerator) * BigInt(PRODUCT_SCALE);
  const right = units(String(node.n)) * denominator;
  switch (node.op) {
    case 'lt':
      return left < right;
    case 'lte':
      return left <= right;
    case 'eq':
      return left === right;
    case 'gte':
      return left >= right;
    case 'gt':
      return left > right;
  }
}

/** Validate once per request. Keep evidence local to a single person's evaluation. */
export function compileAttendanceConditions(input: unknown) {
  const conditions = AttendanceConditions.parse(input);
  return (
    facts: readonly AttendanceConditionFact[],
    pointsSoFar: string,
  ): Explanation => {
    const measures = new Map<string, { value: Evidence; index: number }>();
    const evidence: Evidence[] = [];
    const results = conditions.map((root) => {
      const leaves: Explanation['results'][number]['leaves'] = [];
      function evaluate(node: AttendanceCondition): boolean {
        switch (node.kind) {
          case 'not':
            return !evaluate(node.of);
          case 'and':
          case 'or': {
            const children = node.of.map(evaluate);
            return node.kind === 'and'
              ? children.every(Boolean)
              : children.some(Boolean);
          }
          default: {
            const key = measureKey(node);
            let entry = measures.get(key);
            if (!entry) {
              entry = {
                value: measure(node, facts, pointsSoFar),
                index: evidence.length,
              };
              measures.set(key, entry);
              evidence.push(entry.value);
            }
            const matched = matches(node, entry.value);
            leaves.push({ matched, evidenceIndex: entry.index });
            return matched;
          }
        }
      }
      return { matched: evaluate(root), leaves };
    });
    return { results, evidence };
  };
}
