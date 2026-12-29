import { FixedClock } from '@tactus/clock';
import {
  CUSTOM_FIELD_TYPES,
  seasonRange,
  type AudienceIssueCode,
  type CustomFieldTest,
  type CustomFieldType,
  type Expr,
  type ProdRef,
  type Range,
  type SeasonRef,
} from '@tactus/domain';
import { describe, expect, test } from 'vitest';
import {
  applyTimeDefaults,
  AudienceError,
  resolveAudience,
  resolveProdRef,
  resolveSeasonRef,
  validateAudience,
  type AudienceCatalog,
  type AudienceContext,
  type AudienceErrorCode,
} from './index.ts';
import {
  catalog,
  cyclicCatalog,
  date,
  expression,
  id,
  instant,
  lastYear,
  section,
} from './fixtures/catalog.ts';

const clock = new FixedClock(instant('2026-11-01T23:00:00Z'));
const context = (now = clock.now(), data = catalog): AudienceContext => ({
  now,
  catalog: data,
});
const inGroup = (group = id(21)): Expr => ({ kind: 'inGroup', group });
const history = (where: Expr): Expr => ({
  kind: 'performed',
  within: lastYear,
  where,
  op: 'gte',
  n: 1,
});
function json(root: Expr, ctx = context()): unknown {
  const result: unknown = JSON.parse(
    JSON.stringify(resolveAudience(expression(root), ctx).root),
  );
  return result;
}
function errorCode(run: () => unknown, code: AudienceErrorCode): void {
  expect(run).toThrow(AudienceError);
  try {
    run();
  } catch (error) {
    expect(error).toMatchObject({ code });
    expect((error as Error).message).toBe(
      'Audience expression could not be resolved',
    );
  }
}
function issue(
  root: Expr,
  code: AudienceIssueCode,
  path: (string | number)[],
  data = catalog,
) {
  expect(validateAudience(expression(root), data)).toContainEqual({
    code,
    path,
  });
}
const rangeNode = (scope: Range): Expr => ({
  kind: 'attendanceScore',
  scope,
  measure: 'credit',
  op: 'gte',
  n: 1,
});

describe('time defaults', () => {
  const nodes: Expr[] = [
    section,
    inGroup(),
    { kind: 'holdsPosition', position: id(30) },
    { kind: 'hasRole', role: 'member' },
    {
      kind: 'roster',
      production: { kind: 'current' },
      state: { category: 'on_roster' },
    },
  ];
  test.each(nodes)(
    'defaults $kind at every boolean position, idempotently',
    (node) => {
      const root: Expr = {
        kind: 'and',
        of: [node, { kind: 'or', of: [{ kind: 'not', of: node }] }],
      };
      const expected = (kind: 'now' | 'atFact') => ({
        kind: 'and',
        of: [
          { ...node, at: { kind } },
          { kind: 'or', of: [{ kind: 'not', of: { ...node, at: { kind } } }] },
        ],
      });
      expect(applyTimeDefaults(expression(root)).root).toEqual(expected('now'));
      const input = expression(history(root));
      const result = applyTimeDefaults(input);
      expect(result.root).toMatchObject({ where: expected('atFact') });
      expect(applyTimeDefaults(result)).toEqual(result);
      expect(input.root).toEqual(history(root));
    },
  );
  test('preserves explicit times', () => {
    const root: Expr = {
      kind: 'inSection',
      section: id(10),
      at: { kind: 'asOf', date: '2026-09-01' },
    };
    expect(applyTimeDefaults(expression(history(root))).root).toMatchObject({
      where: root,
    });
  });
});

describe('catalog validation', () => {
  test('accepts all Phase 0 operands and both RSVP target shapes', () => {
    const of: Expr[] = [
      { kind: 'people', ids: [id(500)] },
      section,
      inGroup(),
      { kind: 'holdsPosition', position: id(30) },
      { kind: 'hasRole', role: 'org_admin' },
      {
        kind: 'roster',
        production: { kind: 'id', id: id(201) },
        state: { stateDef: id(40) },
      },
      { kind: 'rsvp', target: { event: id(1200) }, values: ['yes'] },
      {
        kind: 'notResponded',
        target: {
          production: { kind: 'current' },
          match: 'any',
          upcoming: true,
        },
      },
      { kind: 'attended', event: id(1200), values: { valueDefs: [id(50)] } },
      rangeNode(lastYear),
      {
        kind: 'auditionStage',
        category: 'accepted',
        season: { kind: 'current' },
      },
      {
        kind: 'customField',
        field: id(60),
        test: { op: 'contains', value: 'hello' },
      },
      history(section),
    ];
    expect(validateAudience(expression({ kind: 'and', of }), catalog)).toEqual(
      [],
    );
    expect(
      resolveAudience(expression({ kind: 'and', of }), context()).root.kind,
    ).toBe('and');
  });
  test.each([
    [{ kind: 'inSection', section: id(999) }, ['section']],
    [{ kind: 'inGroup', group: id(999) }, ['group']],
    [{ kind: 'holdsPosition', position: id(999) }, ['position']],
    [
      {
        kind: 'roster',
        production: { kind: 'id', id: id(999) },
        state: { category: 'candidate' },
      },
      ['production', 'id'],
    ],
    [
      {
        kind: 'roster',
        production: { kind: 'current', ensemble: id(999) },
        state: { category: 'candidate' },
      },
      ['production', 'ensemble'],
    ],
    [
      {
        kind: 'roster',
        production: { kind: 'current' },
        state: { stateDef: id(999) },
      },
      ['state', 'stateDef'],
    ],
    [
      { kind: 'rsvp', target: { event: id(999) }, values: ['yes'] },
      ['target', 'event'],
    ],
    [
      { kind: 'attended', event: id(1200), values: { valueDefs: [id(999)] } },
      ['values', 'valueDefs', 0],
    ],
    [{ kind: 'customField', field: id(999), test: { op: 'isSet' } }, ['field']],
    [
      {
        kind: 'auditionStage',
        category: 'inquiry',
        season: { kind: 'id', id: id(999) },
      },
      ['season', 'id'],
    ],
  ] satisfies [Expr, (string | number)[]][])(
    'rejects unknown reference at %j',
    (root, path) => {
      issue(root, 'unknownReference', ['root', ...path]);
      errorCode(
        () => resolveAudience(expression(root), context()),
        'unknownReference',
      );
    },
  );
  test('an ID in another org is still unknown', () => {
    const other: AudienceCatalog = {
      ...catalog,
      orgId: id(999),
      sections: [{ id: id(999), ensembleId: id(1), parentId: null }],
    };
    const root: Expr = { kind: 'inSection', section: id(999) };
    expect(validateAudience(expression(root), other)).toEqual([]);
    issue(root, 'unknownReference', ['root', 'section']);
  });
  test.each([
    [70, 'sensitiveField'],
    [71, 'retiredField'],
    [72, 'fieldNotOnPerson'],
  ] as const)('rejects field %s: %s', (n, code) => {
    issue({ kind: 'customField', field: id(n), test: { op: 'isSet' } }, code, [
      'root',
      'test',
    ]);
  });
  test('existing audiences still resolve a retired field', () => {
    expect(
      json({ kind: 'customField', field: id(71), test: { op: 'isSet' } }),
    ).toMatchObject({ key: 'retired', type: 'text' });
  });
  test('invalid time zones and errors do not echo input', () => {
    errorCode(
      () =>
        resolveAudience(
          expression(section),
          context(clock.now(), {
            ...catalog,
            timeZone: 'tactus-canary-invalid-zone',
          }),
        ),
      'invalidTimeZone',
    );
    errorCode(
      () =>
        resolveAudience(
          expression({ kind: 'inSection', section: id(999) }),
          context(),
        ),
      'unknownReference',
    );
  });
});

describe('custom-field test typing', () => {
  const allowed: Record<CustomFieldType, CustomFieldTest[]> = {
    text: [
      { op: 'eq', value: 'hi' },
      { op: 'neq', value: 'hi' },
      { op: 'contains', value: 'hi' },
    ],
    number: [
      { op: 'eq', value: 1 },
      { op: 'neq', value: 1 },
      ...(['lt', 'lte', 'gt', 'gte'] as const).map((op) => ({ op, value: 1 })),
    ],
    date: [
      { op: 'eq', value: '2026-01-01' },
      { op: 'neq', value: '2026-01-01' },
      ...(['lt', 'lte', 'gt', 'gte'] as const).map((op) => ({
        op,
        value: '2026-01-01',
      })),
    ],
    select: [
      { op: 'eq', value: 'active' },
      { op: 'neq', value: 'active' },
      { op: 'in', values: ['active'] },
    ],
    multi_select: [
      { op: 'hasAny', values: ['active'] },
      { op: 'hasAll', values: ['active'] },
    ],
    boolean: [{ op: 'eq', value: true }],
    person_ref: [
      { op: 'eq', value: id(500) },
      { op: 'neq', value: id(500) },
    ],
  };
  test.each(CUSTOM_FIELD_TYPES)(
    'covers every allowed op for %s and a rejected op',
    (type) => {
      const field = catalog.customFields.find((f) => f.type === type);
      expect(field).toBeDefined();
      if (!field) return;
      for (const test of [
        { op: 'isSet' },
        { op: 'isNotSet' },
        ...allowed[type],
      ] satisfies CustomFieldTest[]) {
        expect(
          validateAudience(
            expression({ kind: 'customField', field: field.id, test }),
            catalog,
          ),
        ).toEqual([]);
      }
      const test: CustomFieldTest =
        type === 'text'
          ? { op: 'gt', value: 1 }
          : { op: 'contains', value: 'hi' };
      issue(
        { kind: 'customField', field: field.id, test },
        'opNotForFieldType',
        ['root', 'test'],
      );
    },
  );
  test.each(['missing', 'old'])(
    'rejects unknown or retired option %s',
    (value) => {
      issue(
        { kind: 'customField', field: id(63), test: { op: 'eq', value } },
        'unknownOption',
        ['root', 'test'],
      );
    },
  );
  test.each([60, 61, 62, 63, 65, 66])(
    'rejects a mistyped value for field %s',
    (n) => {
      issue(
        {
          kind: 'customField',
          field: id(n),
          test: {
            op: 'eq',
            value: n === 65 ? 'true' : n === 60 || n === 63 ? 1 : 'not-valid',
          },
        },
        'valueNotForFieldType',
        ['root', 'test'],
      );
    },
  );
});

describe('calendar resolution', () => {
  test.each([
    ['2026-03-07', '2026-03-07T05:00:00Z'],
    ['2026-03-09', '2026-03-09T04:00:00Z'],
    ['2026-10-31', '2026-10-31T04:00:00Z'],
    ['2026-11-02', '2026-11-02T05:00:00Z'],
  ])('asOf %s uses local midnight', (day, at) => {
    expect(
      json({
        kind: 'inSection',
        section: id(10),
        at: { kind: 'asOf', date: day },
      }),
    ).toMatchObject({ at: { kind: 'instant', at } });
  });
  test('a skipped midnight uses the first instant of the date', () => {
    const at = date('2026-09-06').toZonedDateTime({
      timeZone: 'America/Santiago',
    });
    expect(at.hour).toBe(1);
    expect(
      json(
        {
          kind: 'inSection',
          section: id(10),
          at: { kind: 'asOf', date: '2026-09-06' },
        },
        context(clock.now(), { ...catalog, timeZone: 'America/Santiago' }),
      ),
    ).toMatchObject({ at: { at: '2026-09-06T04:00:00Z' } });
  });
  test.each([
    ['2027-03-31T16:00:00Z', 'month', '2027-02-28T17:00:00Z'],
    ['2028-02-29T17:00:00Z', 'year', '2027-02-28T17:00:00Z'],
    ['2026-03-09T16:00:00Z', 'day', '2026-03-08T16:00:00Z'],
    ['2026-03-09T16:00:00Z', 'week', '2026-03-02T17:00:00Z'],
  ] as const)(
    'last %s minus 1 %s constrains the local calendar',
    (now, unit, from) => {
      expect(
        json(rangeNode({ kind: 'last', n: 1, unit }), context(instant(now))),
      ).toMatchObject({ scope: { from, to: now } });
    },
  );
  test('inclusive single day, DST, and open ranges are half-open instants', () => {
    expect(
      json(
        rangeNode({ kind: 'dates', from: '2026-03-08', through: '2026-03-08' }),
      ),
    ).toMatchObject({
      scope: { from: '2026-03-08T05:00:00Z', to: '2026-03-09T04:00:00Z' },
    });
    expect(
      json(rangeNode({ kind: 'dates', from: '2026-03-08', through: null })),
    ).toMatchObject({ scope: { from: '2026-03-08T05:00:00Z', to: null } });
  });
  test('season calls the shared seasonRange and production dates use the span', () => {
    const expected = seasonRange(
      { startsOn: date('2026-09-01'), endsOn: date('2027-08-31') },
      catalog.timeZone,
    );
    expect(
      json(rangeNode({ kind: 'season', season: { kind: 'current' } })),
    ).toMatchObject({
      scope: { from: expected.from.toString(), to: expected.to.toString() },
    });
    expect(
      json(
        rangeNode({
          kind: 'productionDates',
          production: { kind: 'id', id: id(201) },
        }),
      ),
    ).toMatchObject({
      scope: { from: '2026-11-01T12:00:00Z', to: '2026-11-02T01:00:00Z' },
    });
    expect(
      json(
        rangeNode({
          kind: 'productionDates',
          production: { kind: 'id', id: id(205) },
        }),
      ),
    ).toMatchObject({ scope: null });
  });
  test('weighted credit/rate default true, explicit false is retained', () => {
    for (const measure of ['credit', 'rate'] as const) {
      expect(
        json({
          kind: 'attendanceScore',
          scope: lastYear,
          measure,
          op: 'eq',
          n: 1,
        }),
      ).toMatchObject({ weighted: true });
      expect(
        json({
          kind: 'attendanceScore',
          scope: lastYear,
          measure,
          weighted: false,
          op: 'eq',
          n: 1,
        }),
      ).toMatchObject({ weighted: false });
    }
    expect(
      json({
        kind: 'attendanceScore',
        scope: lastYear,
        measure: 'absencePoints',
        op: 'eq',
        n: 1,
      }),
    ).not.toHaveProperty('weighted');
  });
});

describe('relative production and season references', () => {
  test('current advances at the anchor end, not during the anchor', () => {
    expect(resolveProdRef({ kind: 'current' }, context())).toBe(id(201));
    expect(
      resolveProdRef(
        { kind: 'current' },
        context(instant('2026-11-02T00:00:00.000001Z')),
      ),
    ).toBe(id(202));
    expect(
      resolveProdRef(
        { kind: 'current' },
        context(instant('2026-11-02T00:00:00Z')),
      ),
    ).toBe(id(202));
  });
  test.each([
    [{ kind: 'current' }, 201],
    [{ kind: 'next' }, 202],
    [{ kind: 'previous', n: 1 }, 200],
    [{ kind: 'previous', n: 2 }, null],
    [{ kind: 'current', ensemble: id(2) }, null],
  ] satisfies [ProdRef, number | null][])(
    'orders and filters %j',
    (ref, expected) => {
      expect(resolveProdRef(ref, context())).toBe(
        expected === null ? null : id(expected),
      );
    },
  );
  test('proposed/polling count, ties use ID, cancelled/anchorless are skipped', () => {
    const ctx = context(instant('2026-11-02T23:00:00Z'));
    expect(resolveProdRef({ kind: 'current' }, ctx)).toBe(id(202));
    expect(resolveProdRef({ kind: 'next' }, ctx)).toBe(id(203));
    expect(
      resolveProdRef(
        { kind: 'current' },
        context(instant('2026-11-03T00:00:00Z')),
      ),
    ).toBe(id(207));
    expect(
      resolveProdRef(
        { kind: 'current', ensemble: id(2) },
        context(instant('2026-11-01T20:30:00Z')),
      ),
    ).toBe(id(206));
  });
  test('after all productions current/next are null, previous is the latest', () => {
    const ctx = context(instant('2030-01-01T00:00:00Z'));
    expect(resolveProdRef({ kind: 'current' }, ctx)).toBeNull();
    expect(resolveProdRef({ kind: 'next' }, ctx)).toBeNull();
    expect(resolveProdRef({ kind: 'previous', n: 1 }, ctx)).toBe(id(207));
    const noDefault = context(clock.now(), {
      ...catalog,
      defaultEnsembleId: null,
    });
    for (const ref of [
      { kind: 'current' },
      { kind: 'next' },
      { kind: 'previous', n: 1 },
    ] satisfies ProdRef[])
      expect(resolveProdRef(ref, noDefault)).toBeNull();
  });
  test.each([
    ['2024-01-01T00:00:00Z', null, 100, null],
    ['2026-09-01T04:00:00Z', 101, 102, 100],
    ['2030-01-01T00:00:00Z', 103, null, 102],
  ] as const)('season boundaries at %s', (now, current, next, previous) => {
    for (const [ref, expected] of [
      [{ kind: 'current' }, current],
      [{ kind: 'next' }, next],
      [{ kind: 'previous', n: 1 }, previous],
    ] satisfies [SeasonRef, number | null][]) {
      expect(resolveSeasonRef(ref, context(instant(now)))).toBe(
        expected === null ? null : id(expected),
      );
    }
  });
  test('current season holds through a gap', () => {
    const data = {
      ...catalog,
      seasons: catalog.seasons.filter((s) => s.id !== id(101)),
    };
    expect(
      resolveSeasonRef({ kind: 'current' }, context(clock.now(), data)),
    ).toBe(id(100));
  });
});

describe('subject references', () => {
  test('subject, its previous production, and its season are independent of now', () => {
    for (const now of ['2020-01-01T00:00:00Z', '2030-01-01T00:00:00Z']) {
      const ctx = {
        ...context(instant(now)),
        subject: { productionId: id(207) },
      };
      expect(resolveProdRef({ kind: 'subject' }, ctx)).toBe(id(207));
      expect(resolveProdRef({ kind: 'subjectPrevious' }, ctx)).toBe(id(203));
      expect(resolveSeasonRef({ kind: 'subject' }, ctx)).toBe(id(101));
      const root: Expr = {
        kind: 'roster',
        production: { kind: 'subjectPrevious' },
        state: { category: 'on_roster' },
      };
      expect(json(root, ctx)).toMatchObject({ production: id(203) });
      expect(json(root, ctx)).toEqual(
        json({ ...root, production: { kind: 'id', id: id(203) } }, ctx),
      );
      expect(
        json(
          {
            kind: 'auditionStage',
            category: 'accepted',
            season: { kind: 'subject' },
          },
          ctx,
        ),
      ).toMatchObject({ season: id(101) });
      expect(
        validateAudience(expression(root), catalog, { subjectAllowed: true }),
      ).toEqual([]);
    }
    expect(
      resolveProdRef(
        { kind: 'subjectPrevious' },
        { ...context(), subject: { productionId: id(200) } },
      ),
    ).toBeNull();
  });
  test.each(['subject', 'subjectPrevious'] as const)(
    'subject %s needs a rule context',
    (kind) => {
      const root: Expr = {
        kind: 'roster',
        production: { kind },
        state: { category: 'on_roster' },
      };
      issue(root, 'subjectRefOutsideRule', ['root', 'production']);
      errorCode(
        () => resolveAudience(expression(root), context()),
        'subjectRefOutsideRule',
      );
      errorCode(
        () => resolveProdRef({ kind }, context()),
        'subjectRefOutsideRule',
      );
    },
  );
  test('season subject needs a rule context', () => {
    issue(
      {
        kind: 'auditionStage',
        category: 'accepted',
        season: { kind: 'subject' },
      },
      'subjectRefOutsideRule',
      ['root', 'season'],
    );
    errorCode(
      () => resolveSeasonRef({ kind: 'subject' }, context()),
      'subjectRefOutsideRule',
    );
  });
});

describe('group expansion and re-evaluation', () => {
  test('chain and diamond expand per path; manual groups never expand', () => {
    expect(json(inGroup(id(22)))).toMatchObject({
      expanded: { kind: 'inGroup', expanded: { kind: 'inSection' } },
    });
    expect(json(inGroup(id(23)))).toMatchObject({
      expanded: {
        of: [
          { expanded: { expanded: { kind: 'inSection' } } },
          { expanded: { expanded: { kind: 'inSection' } } },
        ],
      },
    });
    expect(json(inGroup(id(20)))).toMatchObject({ manual: true });
    expect(json(inGroup(id(20)))).not.toHaveProperty('expanded');
  });
  test('cycles fail explicitly, without looping', () => {
    errorCode(
      () =>
        resolveAudience(
          expression(inGroup()),
          context(clock.now(), cyclicCatalog),
        ),
      'groupCycle',
    );
  });
  test('fan-out counts every expansion, including time and reference nodes', () => {
    const groups: AudienceCatalog['groups'][number][] = [
      {
        id: id(300),
        kind: 'expression',
        expression: expression({
          kind: 'and',
          of: Array.from({ length: 49 }, () => section),
        }),
      },
    ];
    groups.push({
      id: id(301),
      kind: 'expression',
      expression: expression({
        kind: 'and',
        of: Array.from({ length: 49 }, () => inGroup(id(300))),
      }),
    });
    errorCode(
      () =>
        resolveAudience(
          expression(inGroup(id(301))),
          context(clock.now(), { ...catalog, groups }),
        ),
      'tooLarge',
    );
  });
  test('exactly 2000 expanded nodes pass and 2001 fail, including defaulted time nodes', () => {
    const groups: AudienceCatalog['groups'] = [
      {
        id: id(300),
        kind: 'expression',
        expression: expression({ kind: 'people', ids: [id(500)] }),
      },
      {
        id: id(301),
        kind: 'expression',
        expression: expression({
          kind: 'and',
          of: Array.from({ length: 49 }, () => inGroup(id(300))),
        }),
      },
    ];
    const of: Expr[] = [
      ...Array.from({ length: 13 }, () => inGroup(id(301))),
      ...Array.from({ length: 16 }, () => inGroup(id(300))),
      { kind: 'people', ids: [id(500)] },
    ];
    const ctx = context(clock.now(), { ...catalog, groups });
    expect(
      resolveAudience(expression({ kind: 'and', of }), ctx).root.kind,
    ).toBe('and');
    of.push({ kind: 'people', ids: [id(500)] });
    errorCode(
      () => resolveAudience(expression({ kind: 'and', of }), ctx),
      'tooLarge',
    );
  });
  test('asOf re-evaluates defaults, production references, and event visibility', () => {
    const root: Expr = {
      kind: 'inGroup',
      group: id(24),
      at: { kind: 'asOf', date: '2026-10-01' },
    };
    expect(json(root)).toMatchObject({
      expanded: {
        of: [
          { at: { kind: 'instant', at: '2026-10-01T04:00:00Z' } },
          { production: id(200), at: { at: '2026-10-01T04:00:00Z' } },
          { evalAt: { kind: 'instant', at: '2026-10-01T04:00:00Z' } },
        ],
      },
    });
    const group = catalog.groups.find((g) => g.id === id(24));
    expect(group?.expression).toBeTruthy();
    const expanded = resolveAudience(
      expression(inGroup(id(24))),
      context(),
    ).root;
    if (
      expanded.kind !== 'inGroup' ||
      !('expanded' in expanded) ||
      !group?.expression
    )
      throw new Error('Expected expanded group');
    expect(expanded.expanded).toEqual(
      resolveAudience(group.expression, context()).root,
    );
  });
  test('atFact propagates through groups, but explicit asOf survives', () => {
    const groups: AudienceCatalog['groups'] = [
      {
        id: id(21),
        kind: 'expression',
        expression: expression({
          kind: 'and',
          of: [
            section,
            { kind: 'inSection', section: id(10), at: { kind: 'now' } },
            {
              kind: 'inSection',
              section: id(10),
              at: { kind: 'asOf', date: '2026-09-01' },
            },
            { kind: 'rsvp', target: { event: id(1200) }, values: ['yes'] },
          ],
        }),
      },
    ];
    expect(
      json(history(inGroup()), context(clock.now(), { ...catalog, groups })),
    ).toMatchObject({
      where: {
        at: { kind: 'atFact' },
        expanded: {
          of: [
            { at: { kind: 'atFact' } },
            { at: { kind: 'atFact' } },
            { at: { kind: 'instant', at: '2026-09-01T04:00:00Z' } },
            { evalAt: { kind: 'atFact' } },
          ],
        },
      },
    });
  });
  test('innermost group time wins', () => {
    const groups: AudienceCatalog['groups'] = [
      {
        id: id(21),
        kind: 'expression',
        expression: expression({
          kind: 'inGroup',
          group: id(22),
          at: { kind: 'asOf', date: '2026-09-01' },
        }),
      },
      { id: id(22), kind: 'expression', expression: expression(section) },
    ];
    expect(
      json(
        {
          kind: 'inGroup',
          group: id(21),
          at: { kind: 'asOf', date: '2026-10-01' },
        },
        context(clock.now(), { ...catalog, groups }),
      ),
    ).toMatchObject({
      expanded: { expanded: { at: { at: '2026-09-01T04:00:00Z' } } },
    });
  });
  test('expression groups reject during, relatives atFact, and nested history', () => {
    issue(
      {
        kind: 'inGroup',
        group: id(21),
        at: { kind: 'during', range: lastYear },
      },
      'expressionGroupDuring',
      ['root'],
    );
    issue(history(inGroup(id(24))), 'relativeRefAtFact', ['root', 'where']);
    for (const root of [history(section), rangeNode(lastYear)]) {
      const data: AudienceCatalog = {
        ...catalog,
        groups: [
          { id: id(21), kind: 'expression', expression: expression(root) },
        ],
      };
      issue(history(inGroup()), 'nestedHistory', ['root', 'where'], data);
    }
  });
  test.each([
    rangeNode(lastYear),
    { kind: 'auditionStage', category: 'accepted', season: { kind: 'next' } },
  ] satisfies Expr[])(
    'detects relative ranges/seasons through nested groups',
    (root) => {
      const data: AudienceCatalog = {
        ...catalog,
        groups: [
          {
            id: id(21),
            kind: 'expression',
            expression: expression(inGroup(id(22))),
          },
          { id: id(22), kind: 'expression', expression: expression(root) },
        ],
      };
      issue(history(inGroup()), 'relativeRefAtFact', ['root', 'where'], data);
    },
  );
});
