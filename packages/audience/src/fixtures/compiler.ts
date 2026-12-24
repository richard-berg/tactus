import { Temporal } from '@tactus/clock';
import {
  CUSTOM_FIELD_TYPES,
  type CustomFieldTest,
  type CustomFieldType,
  type Expr,
} from '@tactus/domain';
import type { EvaluationTime, ResolvedExpr, ResolvedTime } from '../types.ts';
import { catalog, expression, id, instant, section } from './catalog.ts';
import { resolveAudience } from '../resolve.ts';

export const customTests: Record<CustomFieldType, CustomFieldTest[]> = {
  text: [
    { op: 'isSet' },
    { op: 'isNotSet' },
    { op: 'eq', value: 'Alpha%_Beta' },
    { op: 'neq', value: 'Alpha%_Beta' },
    { op: 'contains', value: '%_b' },
  ],
  number: [
    { op: 'isSet' },
    { op: 'isNotSet' },
    ...(['lt', 'lte', 'eq', 'gte', 'gt'] as const).map((op) => ({
      op,
      value: 5,
    })),
    { op: 'neq', value: 5 },
  ],
  date: [
    { op: 'isSet' },
    { op: 'isNotSet' },
    ...(['lt', 'lte', 'eq', 'gte', 'gt'] as const).map((op) => ({
      op,
      value: '2026-10-01',
    })),
    { op: 'neq', value: '2026-10-01' },
  ],
  select: [
    { op: 'isSet' },
    { op: 'isNotSet' },
    { op: 'eq', value: 'active' },
    { op: 'neq', value: 'active' },
    { op: 'in', values: ['active'] },
  ],
  multi_select: [
    { op: 'isSet' },
    { op: 'isNotSet' },
    { op: 'hasAny', values: ['active'] },
    { op: 'hasAll', values: ['active'] },
  ],
  boolean: [{ op: 'isSet' }, { op: 'isNotSet' }, { op: 'eq', value: true }],
  person_ref: [
    { op: 'isSet' },
    { op: 'isNotSet' },
    { op: 'eq', value: id(500) },
    { op: 'neq', value: id(500) },
  ],
};

const now = instant('2026-11-01T23:00:00Z');
const resolve = (root: Expr) =>
  resolveAudience(expression(root), { catalog, now }).root;
const evalAt = { kind: 'instant', at: now } as const;
const eventCases: [string, ResolvedExpr][] = [
  ...(['category', 'stateDef'] as const).flatMap((state) =>
    (['instant', 'range'] as const).map((time): [string, ResolvedExpr] => [
      `roster-${state}-${time}`,
      {
        kind: 'roster',
        production: id(201),
        state:
          state === 'category'
            ? { category: 'on_roster' }
            : { stateDef: id(40) },
        at:
          time === 'instant'
            ? evalAt
            : {
                kind: 'range',
                range: { from: now.subtract({ hours: 2 }), to: now },
              },
      },
    ]),
  ),
  [
    'rsvp-event',
    { kind: 'rsvp', target: { event: id(1200) }, values: ['yes'], evalAt },
  ],
  [
    'notResponded-event',
    { kind: 'notResponded', target: { event: id(1200) }, evalAt },
  ],
  ...(['all', 'any'] as const).flatMap((match) =>
    [false, true].flatMap((upcoming): [string, ResolvedExpr][] => [
      [
        `rsvp-production-${match}-${String(upcoming)}`,
        {
          kind: 'rsvp',
          target: { production: id(201), match, upcoming },
          values: ['yes'],
          evalAt,
        },
      ],
      [
        `notResponded-production-${match}-${String(upcoming)}`,
        {
          kind: 'notResponded',
          target: { production: id(201), match, upcoming },
          evalAt,
        },
      ],
    ]),
  ),
  [
    'attended-categories',
    {
      kind: 'attended',
      event: id(1200),
      values: { categories: ['present'] },
      evalAt,
    },
  ],
  [
    'attended-valueDefs',
    {
      kind: 'attended',
      event: id(1200),
      values: { valueDefs: [id(50)] },
      evalAt,
    },
  ],
  [
    'auditionStage-all-seasons',
    { kind: 'auditionStage', category: 'accepted' },
  ],
  [
    'auditionStage-season',
    { kind: 'auditionStage', category: 'accepted', season: id(101) },
  ],
];
const atFact = { kind: 'atFact' } as const;
const scoreCases = (['absencePoints', 'credit', 'rate'] as const).flatMap(
  (measure) =>
    (['range', 'production'] as const).map((scope): [string, ResolvedExpr] => [
      `attendanceScore-${measure}-${scope}`,
      {
        kind: 'attendanceScore',
        scope:
          scope === 'range'
            ? { from: now.subtract({ hours: 24 }), to: now }
            : { kind: 'production', production: id(201) },
        measure,
        ...(measure === 'absencePoints' ? {} : { weighted: true }),
        rounding: 'floor',
        op: 'gte',
        n: 0.5,
        evalAt,
      },
    ]),
);
/** Every operand that takes `at` or `evalAt`, at the fact, and one explicit `now`. */
const atFactWhere: ResolvedExpr = {
  kind: 'and',
  of: [
    { kind: 'inSection', section: id(10), at: atFact },
    { kind: 'inGroup', group: id(20), manual: true, at: atFact },
    { kind: 'holdsPosition', position: id(30), at: atFact },
    { kind: 'hasRole', role: 'section_leader', at: atFact },
    {
      kind: 'roster',
      production: id(201),
      // Not `on_roster`, which `performed`'s own template names.
      state: { category: 'candidate' },
      at: atFact,
    },
    {
      kind: 'inGroup',
      group: id(21),
      at: atFact,
      expanded: {
        kind: 'or',
        of: [
          {
            kind: 'rsvp',
            target: { event: id(1200) },
            values: ['yes'],
            evalAt: atFact,
          },
          {
            kind: 'notResponded',
            target: { production: id(201), match: 'any', upcoming: true },
            evalAt: atFact,
          },
          {
            kind: 'attended',
            event: id(1200),
            values: { categories: ['present'] },
            evalAt: atFact,
          },
        ],
      },
    },
    { kind: 'inSection', section: id(10), at: evalAt },
  ],
};
const performedCases = [undefined, atFactWhere].map(
  (where): [string, ResolvedExpr] => [
    where ? 'performed-where' : 'performed',
    {
      kind: 'performed',
      within: { from: now.subtract({ hours: 24 }), to: now },
      ...(where ? { where } : {}),
      op: 'gte',
      n: 2,
      evalAt,
    },
  ],
);
export const compilerCases: [string, ResolvedExpr][] = [
  ...scoreCases,
  ...performedCases,
  ['people', resolve({ kind: 'people', ids: [id(500)] })],
  ['section-instant', resolve(section)],
  [
    'section-range',
    resolve({
      kind: 'inSection',
      section: id(10),
      at: {
        kind: 'during',
        range: { kind: 'dates', from: '2026-09-01', through: null },
      },
    }),
  ],
  ['manual-group', resolve({ kind: 'inGroup', group: id(20) })],
  ['expression-group', resolve({ kind: 'inGroup', group: id(23) })],
  ['position', resolve({ kind: 'holdsPosition', position: id(30) })],
  ['role', resolve({ kind: 'hasRole', role: 'member' })],
  [
    'boolean',
    resolve({
      kind: 'and',
      of: [
        section,
        { kind: 'or', of: [{ kind: 'not', of: section }, section] },
      ],
    }),
  ],
  ...CUSTOM_FIELD_TYPES.flatMap((type) =>
    customTests[type].map((test): [string, ResolvedExpr] => [
      `${type}-${test.op}`,
      { kind: 'customField', field: id(60), key: `test_${type}`, type, test },
    ]),
  ),
  ...eventCases,
];

export function changeTime(time: ResolvedTime): ResolvedTime {
  if (time.kind === 'atFact') return time;
  return time.kind === 'range'
    ? { kind: 'range', range: null }
    : { kind: 'instant', at: time.at.add({ hours: 2 }) };
}
function changeEvalAt(time: EvaluationTime): EvaluationTime {
  return time.kind === 'atFact'
    ? time
    : { kind: 'instant', at: time.at.add({ hours: 1 }) };
}
function changedTest(
  test: CustomFieldTest,
  type: CustomFieldType,
): CustomFieldTest {
  if ('values' in test) return { ...test, values: ['other', 'more', 'items'] };
  if (!('value' in test)) return test;
  if (test.op === 'contains') return { ...test, value: 'other text' };
  if (test.op === 'eq' || test.op === 'neq') {
    const value =
      typeof test.value === 'number'
        ? test.value + 1
        : typeof test.value === 'boolean'
          ? !test.value
          : type === 'person_ref'
            ? id(501)
            : type === 'date'
              ? '2027-01-01'
              : 'other';
    return { ...test, value };
  }
  return {
    ...test,
    value: typeof test.value === 'number' ? test.value + 1 : '2027-01-01',
  };
}
export function changeLiterals(node: ResolvedExpr): ResolvedExpr {
  switch (node.kind) {
    case 'and':
    case 'or':
      return { ...node, of: node.of.map(changeLiterals) };
    case 'not':
      return { ...node, of: changeLiterals(node.of) };
    case 'people':
      return { ...node, ids: [id(501), id(502), id(503)] };
    case 'inSection':
      return { ...node, section: id(11), at: changeTime(node.at) };
    case 'inGroup':
      return 'expanded' in node
        ? {
            ...node,
            group: id(999),
            at: changeTime(node.at),
            expanded: changeLiterals(node.expanded),
          }
        : { ...node, group: id(999), at: changeTime(node.at) };
    case 'holdsPosition':
      return { ...node, position: id(31), at: changeTime(node.at) };
    case 'hasRole':
      return { ...node, role: 'org_admin', at: changeTime(node.at) };
    case 'customField':
      return {
        ...node,
        field: id(61),
        key: 'other_key',
        test: changedTest(node.test, node.type),
      };
    case 'roster':
      return {
        ...node,
        production: null,
        at: changeTime(node.at),
        state:
          'category' in node.state
            ? {
                category:
                  node.state.category === 'candidate'
                    ? 'off_roster'
                    : 'candidate',
              }
            : { stateDef: id(41) },
      };
    case 'rsvp':
      return {
        ...node,
        target:
          'event' in node.target
            ? { event: id(1201) }
            : { ...node.target, production: null },
        values: ['no', 'maybe'],
        evalAt: changeEvalAt(node.evalAt),
      };
    case 'notResponded':
      return {
        ...node,
        target:
          'event' in node.target
            ? { event: id(1201) }
            : { ...node.target, production: null },
        evalAt: changeEvalAt(node.evalAt),
      };
    case 'attended':
      return {
        ...node,
        event: id(1201),
        values:
          'categories' in node.values
            ? { categories: ['absent', 'partial'] }
            : { valueDefs: [id(51), id(52)] },
        evalAt: changeEvalAt(node.evalAt),
      };
    case 'attendanceScore':
      return {
        ...node,
        scope:
          node.scope && 'kind' in node.scope
            ? { ...node.scope, production: null }
            : null,
        ...(node.weighted === undefined ? {} : { weighted: !node.weighted }),
        rounding: node.rounding === 'floor' ? 'none' : 'floor',
        n: node.n + 0.25,
        evalAt: changeEvalAt(node.evalAt),
      };
    case 'performed':
      return {
        ...node,
        within: null,
        ...(node.where ? { where: changeLiterals(node.where) } : {}),
        n: node.n + 1,
        evalAt: changeEvalAt(node.evalAt),
      };
    case 'auditionStage':
      return {
        ...node,
        category: 'declined',
        ...(node.season === undefined ? {} : { season: null }),
      };
    default:
      throw new Error('Unsupported compiler fixture');
  }
}

export const compilerContext = {
  orgId: catalog.orgId,
  now: Temporal.Instant.from('2026-11-01T23:00:00Z'),
};
