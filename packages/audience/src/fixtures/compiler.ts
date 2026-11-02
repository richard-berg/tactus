import { Temporal } from '@tactus/clock';
import {
  CUSTOM_FIELD_TYPES,
  type CustomFieldTest,
  type CustomFieldType,
  type Expr,
} from '@tactus/domain';
import type { ResolvedExpr, ResolvedTime } from '../types.ts';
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
export const compilerCases: [string, ResolvedExpr][] = [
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
];

export function changeTime(time: ResolvedTime): ResolvedTime {
  if (time.kind === 'atFact') return time;
  return time.kind === 'range'
    ? { kind: 'range', range: null }
    : { kind: 'instant', at: time.at.add({ hours: 2 }) };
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
    default:
      throw new Error('Unsupported compiler fixture');
  }
}

export const compilerContext = {
  orgId: catalog.orgId,
  now: Temporal.Instant.from('2026-11-01T23:00:00Z'),
};
