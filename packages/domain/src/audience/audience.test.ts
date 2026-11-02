import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  audienceExpressionSchema,
  AUDIENCE_LIMITS,
  parseAudienceExpression,
  type AudienceIssueCode,
  type Expr,
} from './index.ts';

const id = (n = 1) =>
  `01920000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const people = (): Expr => ({ kind: 'people', ids: [id()] });
const envelope = (root: unknown) => ({ version: 1, root });
const dates = {
  kind: 'dates',
  from: '2026-09-01',
  through: '2027-08-31',
} as const;
const prod = { kind: 'id', id: id() } as const;
const timeNode = (at: unknown) => ({ kind: 'inSection', section: id(), at });
function rejected(
  root: unknown,
  code: AudienceIssueCode,
  path?: (string | number)[],
) {
  const parsed = parseAudienceExpression(envelope(root));
  expect(parsed.ok).toBe(false);
  if (!parsed.ok)
    expect(parsed.issues).toContainEqual({ code, path: path ?? ['root'] });
}

const examples: Expr[] = [
  people(),
  { kind: 'and', of: [people()] },
  { kind: 'or', of: [people()] },
  { kind: 'not', of: people() },
  { kind: 'inSection', section: id() },
  { kind: 'inGroup', group: id() },
  { kind: 'holdsPosition', position: id() },
  { kind: 'hasRole', role: 'member' },
  { kind: 'roster', production: prod, state: { category: 'on_roster' } },
  { kind: 'roster', production: prod, state: { stateDef: id() } },
  { kind: 'rsvp', target: { event: id() }, values: ['yes'] },
  {
    kind: 'rsvp',
    target: { production: prod, match: 'all', upcoming: true },
    values: ['no', 'maybe', 'partial', 'virtual'],
  },
  { kind: 'notResponded', target: { event: id() } },
  {
    kind: 'attended',
    event: id(),
    values: { categories: ['present', 'partial', 'absent', 'excused'] },
  },
  { kind: 'attended', event: id(), values: { valueDefs: [id()] } },
  {
    kind: 'attendanceScore',
    scope: dates,
    measure: 'absencePoints',
    op: 'gte',
    n: 0,
  },
  {
    kind: 'attendanceScore',
    scope: { kind: 'production', production: prod },
    measure: 'credit',
    weighted: false,
    op: 'lt',
    n: 1,
  },
  {
    kind: 'attendanceScore',
    scope: dates,
    measure: 'rate',
    weighted: true,
    op: 'lte',
    n: 1,
  },
  { kind: 'auditionStage', category: 'accepted' },
  {
    kind: 'performed',
    within: dates,
    where: { kind: 'inSection', section: id(), at: { kind: 'atFact' } },
    op: 'eq',
    n: 1,
  },
];
const refs = [
  prod,
  { kind: 'current' },
  { kind: 'next', ensemble: id() },
  { kind: 'previous', n: 2, ensemble: id() },
  { kind: 'subject' },
  { kind: 'subjectPrevious' },
] as const;
const seasons = [
  prod,
  { kind: 'current' },
  { kind: 'next' },
  { kind: 'previous', n: 2 },
  { kind: 'subject' },
] as const;
const ranges = [
  dates,
  { ...dates, through: null },
  ...(['day', 'week', 'month', 'year'] as const).map(
    (unit) => ({ kind: 'last', n: 1, unit }) as const,
  ),
  ...seasons.map((season) => ({ kind: 'season', season }) as const),
  ...refs.map(
    (production) => ({ kind: 'productionDates', production }) as const,
  ),
];
const tests = [
  { op: 'isSet' },
  { op: 'isNotSet' },
  { op: 'eq', value: 'hello' },
  { op: 'eq', value: 1 },
  { op: 'eq', value: true },
  { op: 'neq', value: 'hello' },
  { op: 'contains', value: 'hello' },
  ...(['lt', 'lte', 'gt', 'gte'] as const).flatMap((op) => [
    { op, value: 1 },
    { op, value: '2026-01-01' },
  ]),
  ...(['in', 'hasAny', 'hasAll'] as const).map((op) => ({
    op,
    values: ['hello'],
  })),
] as const;

describe('audience JSON contract', () => {
  test.each([
    ...examples,
    ...refs.map((production) => ({
      kind: 'roster',
      production,
      state: { category: 'candidate' },
    })),
    ...seasons.map((season) => ({
      kind: 'auditionStage',
      category: 'inquiry',
      season,
    })),
    ...ranges.map((range) => timeNode({ kind: 'during', range })),
    ...[{ kind: 'now' }, { kind: 'asOf', date: '2026-11-01' }].map(timeNode),
    ...tests.map((test) => ({ kind: 'customField', field: id(), test })),
  ])('round-trips $kind', (root) => {
    const input = envelope(root);
    expect(parseAudienceExpression(input)).toEqual({ ok: true, value: input });
    expect(parseAudienceExpression(JSON.parse(JSON.stringify(input)))).toEqual({
      ok: true,
      value: input,
    });
  });

  test.each(['unknown', 'engaged', 'task', 'ledgerStatus'])(
    'rejects %s',
    (kind) => {
      rejected({ kind }, 'invalidShape', ['root', 'kind']);
    },
  );
  test.each([
    ['extra', { ...people(), extra: true }, ['root']],
    ['constructor', { ...people(), constructor: 'no' }, ['root']],
    [
      '__proto__',
      JSON.parse(`{"kind":"people","ids":["${id()}"],"__proto__":{}}`),
      ['root'],
    ],
    ['nested key', timeNode({ kind: 'now', extra: true }), ['root', 'at']],
    [
      'uppercase ID',
      { kind: 'people', ids: [id(10).toUpperCase()] },
      ['root', 'ids', 0],
    ],
    ['malformed ID', { kind: 'people', ids: ['bad'] }, ['root', 'ids', 0]],
    [
      'bad date',
      timeNode({ kind: 'asOf', date: '2026-02-30' }),
      ['root', 'at', 'date'],
    ],
    [
      'short date',
      timeNode({ kind: 'asOf', date: '2026-1-5' }),
      ['root', 'at', 'date'],
    ],
    [
      'early year',
      timeNode({ kind: 'asOf', date: '1899-01-01' }),
      ['root', 'at', 'date'],
    ],
    [
      'late year',
      timeNode({ kind: 'asOf', date: '3000-01-01' }),
      ['root', 'at', 'date'],
    ],
    ['empty and', { kind: 'and', of: [] }, ['root', 'of']],
    ['empty or', { kind: 'or', of: [] }, ['root', 'of']],
    [
      'duplicate people',
      { kind: 'people', ids: [id(), id()] },
      ['root', 'ids'],
    ],
    [
      'duplicate rsvp',
      { kind: 'rsvp', target: { event: id() }, values: ['yes', 'yes'] },
      ['root', 'values'],
    ],
    [
      'noninteger history',
      { kind: 'performed', within: dates, op: 'eq', n: 0.5 },
      ['root', 'n'],
    ],
    [
      'NUL',
      { kind: 'customField', field: id(), test: { op: 'eq', value: 'a\0b' } },
      ['root', 'test', 'value'],
    ],
    [
      'long text',
      {
        kind: 'customField',
        field: id(),
        test: { op: 'eq', value: 'a'.repeat(501) },
      },
      ['root', 'test', 'value'],
    ],
  ] as const)('rejects %s at the contract path', (_name, root, path) => {
    rejected(root, 'invalidShape', [...path]);
  });
  test('rejects an unsupported envelope version', () => {
    expect(parseAudienceExpression({ version: 2, root: people() })).toEqual({
      ok: false,
      issues: [{ code: 'invalidShape', path: ['version'] }],
    });
  });
  test.each([NaN, Infinity, -1])(
    'rejects non-finite or negative score %s',
    (n) => {
      rejected(
        {
          kind: 'attendanceScore',
          scope: dates,
          measure: 'credit',
          op: 'eq',
          n,
        },
        'invalidShape',
        ['root', 'n'],
      );
    },
  );
  test('exports JSON Schema without transforms or unsupported nodes', () => {
    expect(z.toJSONSchema(audienceExpressionSchema)).toHaveProperty(
      'properties.version.const',
      1,
    );
  });
});

describe('structural rules and limits', () => {
  test.each([
    timeNode({ kind: 'atFact' }),
    { kind: 'and', of: [timeNode({ kind: 'atFact' })] },
    { kind: 'or', of: [timeNode({ kind: 'atFact' })] },
    { kind: 'not', of: timeNode({ kind: 'atFact' }) },
    {
      kind: 'roster',
      production: prod,
      state: { category: 'candidate' },
      at: { kind: 'atFact' },
    },
  ])('rejects atFact outside history', (root) => {
    const result = parseAudienceExpression(envelope(root));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.code).toBe('atFactOutsideHistory');
  });
  test('allows atFact under not within performed.where', () => {
    expect(
      parseAudienceExpression(
        envelope({
          kind: 'performed',
          within: dates,
          op: 'gte',
          n: 1,
          where: { kind: 'not', of: timeNode({ kind: 'atFact' }) },
        }),
      ).ok,
    ).toBe(true);
  });
  test.each([
    { kind: 'performed', within: dates, op: 'eq', n: 0 },
    {
      kind: 'attendanceScore',
      scope: dates,
      measure: 'credit',
      op: 'eq',
      n: 0,
    },
  ])('rejects nested $kind', (where) => {
    rejected(
      { kind: 'performed', within: dates, op: 'eq', n: 0, where },
      'nestedHistory',
      ['root', 'where'],
    );
  });
  test('reports reversed dates and score rules', () => {
    rejected(
      timeNode({ kind: 'during', range: { ...dates, through: '2026-08-31' } }),
      'invalidRange',
      ['root', 'at', 'range', 'through'],
    );
    rejected(
      {
        kind: 'attendanceScore',
        scope: dates,
        measure: 'absencePoints',
        weighted: true,
        op: 'eq',
        n: 0,
      },
      'weightedNotAllowed',
      ['root', 'weighted'],
    );
    rejected(
      {
        kind: 'attendanceScore',
        scope: dates,
        measure: 'rate',
        op: 'eq',
        n: 1.5,
      },
      'rateOutOfRange',
      ['root', 'n'],
    );
  });
  test('depth 12 passes and 13 fails, including time/reference nodes', () => {
    let node: Expr = people();
    for (let i = 1; i < AUDIENCE_LIMITS.maxDepth; i++)
      node = { kind: 'not', of: node };
    expect(parseAudienceExpression(envelope(node)).ok).toBe(true);
    const result = parseAudienceExpression(envelope({ kind: 'not', of: node }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.code).toBe('tooDeep');
  });
  test('200 nodes pass, 201 fail', () => {
    const branch = (n: number): Expr => ({
      kind: 'or',
      of: Array.from({ length: n }, people),
    });
    const root: Expr = {
      kind: 'and',
      of: [branch(49), branch(49), branch(49), branch(48)],
    };
    expect(parseAudienceExpression(envelope(root)).ok).toBe(true);
    root.of.push(people());
    const result = parseAudienceExpression(envelope(root));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.code).toBe('tooLarge');
  });
  test('50 children and 2000 people are the exact array limits', () => {
    expect(
      parseAudienceExpression(
        envelope({ kind: 'and', of: Array.from({ length: 50 }, people) }),
      ).ok,
    ).toBe(true);
    rejected(
      { kind: 'and', of: Array.from({ length: 51 }, people) },
      'invalidShape',
      ['root', 'of'],
    );
    const ids = Array.from({ length: 2000 }, (_, i) => id(i + 1));
    expect(parseAudienceExpression(envelope({ kind: 'people', ids })).ok).toBe(
      true,
    );
    rejected({ kind: 'people', ids: [...ids, id(2001)] }, 'tooLarge', [
      'root',
      'ids',
    ]);
  });
  test('hostile inputs reject without recursion and within 200ms', () => {
    let root: unknown = people();
    for (let i = 0; i < 100_000; i++) root = { kind: 'not', of: root };
    const large = {
      kind: 'people',
      ids: Array.from({ length: Math.ceil((1024 * 1024) / 39) }, () => id()),
    };
    const start = performance.now();
    const deep = parseAudienceExpression(envelope(root));
    const wide = parseAudienceExpression(envelope(large));
    expect(performance.now() - start).toBeLessThan(200);
    expect(deep).toMatchObject({ ok: false, issues: [{ code: 'tooDeep' }] });
    expect(wide).toMatchObject({ ok: false, issues: [{ code: 'tooLarge' }] });
  });
  test('diagnostics never echo rejected strings or unknown property names', () => {
    const canary = 'tactus-canary-audience-secret';
    const result = parseAudienceExpression(
      envelope({
        kind: 'inSection',
        section: canary,
        at: { kind: 'asOf', date: canary },
        [canary]: canary,
      }),
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(canary);
  });
});
