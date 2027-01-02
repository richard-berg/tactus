import { z } from 'zod';
import { ATTENDANCE_CATEGORIES, RSVP_VALUES } from '../attendance.ts';
import { AUDITION_CATEGORIES } from '../auditions.ts';
import { ROSTER_CATEGORIES } from '../rosters.ts';
import { IsoDate } from '../structure.ts';
import { ORG_ROLES } from '../taxonomy.ts';

export const COMPARISON_OPS = ['lt', 'lte', 'eq', 'gte', 'gt'] as const;
export const AUDIENCE_LIMITS = {
  maxDepth: 12,
  maxNodes: 200,
  maxChildren: 50,
  maxPeople: 2000,
  maxExpandedNodes: 2000,
} as const;

export type AudienceIssueCode =
  | 'invalidShape'
  | 'tooDeep'
  | 'tooLarge'
  | 'atFactOutsideHistory'
  | 'nestedHistory'
  | 'invalidRange'
  | 'weightedNotAllowed'
  | 'rateOutOfRange'
  | 'unknownReference'
  | 'fieldNotOnPerson'
  | 'sensitiveField'
  | 'retiredField'
  | 'opNotForFieldType'
  | 'valueNotForFieldType'
  | 'unknownOption'
  | 'expressionGroupDuring'
  | 'relativeRefAtFact'
  | 'subjectRefOutsideRule';

export interface AudienceIssue {
  path: (string | number)[];
  code: AudienceIssueCode;
}

const id = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const date = IsoDate.regex(/^(19|2[0-9])[0-9]{2}-[0-9]{2}-[0-9]{2}$/);
const text = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => !value.includes('\0'));
const unique = (values: readonly unknown[]) =>
  new Set(values).size === values.length;
const ids = (max: number) => z.array(id).min(1).max(max).refine(unique);
const previous = z.int().min(1).max(50);

export const prodRefWithoutSubjectSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('id'), id }),
  z.strictObject({
    kind: z.enum(['current', 'next']),
    ensemble: id.optional(),
  }),
  z.strictObject({
    kind: z.literal('previous'),
    n: previous,
    ensemble: id.optional(),
  }),
]);
export const prodRefSchema = z.discriminatedUnion('kind', [
  ...prodRefWithoutSubjectSchema.options,
  z.strictObject({ kind: z.enum(['subject', 'subjectPrevious']) }),
]);
export type ProdRef = z.infer<typeof prodRefSchema>;

export const seasonRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('id'), id }),
  z.strictObject({ kind: z.enum(['current', 'next', 'subject']) }),
  z.strictObject({ kind: z.literal('previous'), n: previous }),
]);
export type SeasonRef = z.infer<typeof seasonRefSchema>;

export const rangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('dates'),
    from: date,
    through: date.nullable(),
  }),
  z.strictObject({
    kind: z.literal('last'),
    n: z.int().min(1).max(100),
    unit: z.enum(['day', 'week', 'month', 'year']),
  }),
  z.strictObject({ kind: z.literal('season'), season: seasonRefSchema }),
  z.strictObject({
    kind: z.literal('productionDates'),
    production: prodRefSchema,
  }),
]);
export type Range = z.infer<typeof rangeSchema>;

export const timeRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['now', 'atFact']) }),
  z.strictObject({ kind: z.literal('asOf'), date }),
  z.strictObject({ kind: z.literal('during'), range: rangeSchema }),
]);
export type TimeRef = z.infer<typeof timeRefSchema>;

export const customFieldTestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['isSet', 'isNotSet']) }),
  z.strictObject({
    op: z.enum(['eq', 'neq']),
    value: z.union([text, z.number(), z.boolean()]),
  }),
  z.strictObject({ op: z.literal('contains'), value: text }),
  z.strictObject({
    op: z.enum(['lt', 'lte', 'gt', 'gte']),
    value: z.union([z.number(), date]),
  }),
  z.strictObject({
    op: z.enum(['in', 'hasAny', 'hasAll']),
    values: z.array(text).min(1).max(100),
  }),
]);
export type CustomFieldTest = z.infer<typeof customFieldTestSchema>;

const target = z.union([
  z.strictObject({ event: id }),
  z.strictObject({
    production: prodRefSchema,
    match: z.enum(['all', 'any']),
    upcoming: z.boolean(),
  }),
]);
const leafSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('people'),
    ids: ids(AUDIENCE_LIMITS.maxPeople),
  }),
  z.strictObject({
    kind: z.literal('inSection'),
    section: id,
    at: timeRefSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('inGroup'),
    group: id,
    at: timeRefSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('holdsPosition'),
    position: id,
    at: timeRefSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('hasRole'),
    role: z.enum(ORG_ROLES),
    at: timeRefSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('roster'),
    production: prodRefSchema,
    state: z.union([
      z.strictObject({ category: z.enum(ROSTER_CATEGORIES) }),
      z.strictObject({ stateDef: id }),
    ]),
    at: timeRefSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('rsvp'),
    target,
    values: z.array(z.enum(RSVP_VALUES)).min(1).max(5).refine(unique),
  }),
  z.strictObject({ kind: z.literal('notResponded'), target }),
  z.strictObject({
    kind: z.literal('attended'),
    event: id,
    values: z.union([
      z.strictObject({
        categories: z
          .array(z.enum(ATTENDANCE_CATEGORIES))
          .min(1)
          .max(4)
          .refine(unique),
      }),
      z.strictObject({ valueDefs: ids(AUDIENCE_LIMITS.maxPeople) }),
    ]),
  }),
  z.strictObject({
    kind: z.literal('attendanceScore'),
    scope: z.union([
      rangeSchema,
      z.strictObject({
        kind: z.literal('production'),
        production: prodRefSchema,
      }),
    ]),
    measure: z.enum(['absencePoints', 'credit', 'rate']),
    weighted: z.boolean().optional(),
    op: z.enum(COMPARISON_OPS),
    n: z.number().min(0).max(1_000_000),
  }),
  z.strictObject({
    kind: z.literal('auditionStage'),
    category: z.enum(AUDITION_CATEGORIES),
    season: seasonRefSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('customField'),
    field: id,
    test: customFieldTestSchema,
  }),
]);

type ExprNode =
  | z.infer<typeof leafSchema>
  | { kind: 'and' | 'or'; of: ExprNode[] }
  | { kind: 'not'; of: ExprNode }
  | {
      kind: 'performed';
      within: Range;
      where?: ExprNode | undefined;
      op: (typeof COMPARISON_OPS)[number];
      n: number;
    };

const performedSchema = z.strictObject({
  kind: z.literal('performed'),
  within: rangeSchema,
  where: z.lazy(() => exprSchema).optional(),
  op: z.enum(COMPARISON_OPS),
  n: z.int().min(0).max(1000),
});
export const operandSchema = z.discriminatedUnion('kind', [
  leafSchema,
  performedSchema,
]);
export type Operand = z.infer<typeof operandSchema>;

export const exprSchema: z.ZodType<ExprNode> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.enum(['and', 'or']),
      of: z.array(exprSchema).min(1).max(AUDIENCE_LIMITS.maxChildren),
    }),
    z.strictObject({ kind: z.literal('not'), of: exprSchema }),
    operandSchema,
  ]),
);
export type Expr = z.infer<typeof exprSchema>;
export const audienceExpressionSchema = z.strictObject({
  version: z.literal(1),
  root: exprSchema,
});
export type AudienceExpression = z.infer<typeof audienceExpressionSchema>;

/** Counts kind-bearing nodes before Zod can recurse; all work and allocation are bounded. */
function checkSize(input: unknown): AudienceIssue | null {
  const objectKeys = [
    'root',
    'of',
    'at',
    'range',
    'within',
    'where',
    'production',
    'season',
    'target',
    'scope',
    'state',
    'values',
    'test',
    'ids',
    'categories',
    'valueDefs',
  ];
  const pending: {
    value: unknown;
    depth: number;
    path: AudienceIssue['path'];
  }[] = [{ value: input, depth: 0, path: [] }];
  let nodes = 0;
  let objects = 0;
  while (pending.length) {
    const item = pending.pop();
    if (!item) break;
    if (item.value === null || typeof item.value !== 'object') continue;
    if (++objects > 10_000) return { code: 'tooLarge', path: item.path };
    const value = item.value;
    const depth = item.depth + (Object.hasOwn(value, 'kind') ? 1 : 0);
    if (depth > AUDIENCE_LIMITS.maxDepth)
      return { code: 'tooDeep', path: item.path };
    if (Object.hasOwn(value, 'kind') && ++nodes > AUDIENCE_LIMITS.maxNodes) {
      return { code: 'tooLarge', path: item.path };
    }
    if (Array.isArray(value) && value.length > AUDIENCE_LIMITS.maxPeople) {
      return { code: 'tooLarge', path: item.path };
    }
    // Unknown keys cannot add recursive work or echo a private value into an issue path.
    const keys = Array.isArray(value) ? value.keys() : objectKeys;
    for (const key of keys) {
      const child: unknown = Array.isArray(value)
        ? value[Number(key)]
        : Reflect.get(value, key);
      if (child !== null && typeof child === 'object') {
        pending.push({ value: child, depth, path: [...item.path, key] });
      }
      if (pending.length > 10_000) return { code: 'tooLarge', path: item.path };
    }
  }
  return null;
}

/** Structural diagnostics contain contract paths and fixed codes, never rejected values. */
export function parseAudienceExpression(
  input: unknown,
):
  | { ok: true; value: AudienceExpression }
  | { ok: false; issues: AudienceIssue[] } {
  const size = checkSize(input);
  if (size) return { ok: false, issues: [size] };
  const parsed = audienceExpressionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        code: 'invalidShape',
        path: issue.path.filter(
          (part): part is string | number => typeof part !== 'symbol',
        ),
      })),
    };
  }
  const issues: AudienceIssue[] = [];
  function walk(
    value: unknown,
    path: AudienceIssue['path'],
    history: boolean,
  ): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((child: unknown, index) => {
        walk(child, [...path, index], history);
      });
      return;
    }
    const kind: unknown = Reflect.get(value, 'kind');
    const add = (code: AudienceIssueCode, key?: string) =>
      issues.push({ code, path: key ? [...path, key] : path });
    if (kind === 'atFact' && !history) add('atFactOutsideHistory');
    if ((kind === 'performed' || kind === 'attendanceScore') && history)
      add('nestedHistory');
    if (kind === 'dates') {
      const range = value as Extract<Range, { kind: 'dates' }>;
      if (range.through !== null && range.through < range.from)
        add('invalidRange', 'through');
    }
    if (kind === 'attendanceScore') {
      const score = value as Extract<Operand, { kind: 'attendanceScore' }>;
      if (score.measure === 'absencePoints' && score.weighted !== undefined)
        add('weightedNotAllowed', 'weighted');
      if (score.measure === 'rate' && score.n > 1) add('rateOutOfRange', 'n');
    }
    for (const [key, child] of Object.entries(value)) {
      walk(
        child,
        [...path, key],
        history || (kind === 'performed' && key === 'where'),
      );
    }
  }
  walk(parsed.data.root, ['root'], false);
  return issues.length
    ? { ok: false, issues }
    : { ok: true, value: parsed.data };
}

// Bound recursive parsing before invoking Zod on the expression tree.
export const AudienceExpressionInput = z
  .record(z.string(), z.unknown())
  .transform((raw, ctx) => {
    const result = parseAudienceExpression(raw);
    if (result.ok) return result.value;
    for (const { path, code } of result.issues)
      ctx.addIssue({ code: 'custom', path, message: code });
    return z.NEVER;
  });
