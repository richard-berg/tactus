import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import {
  compileAudience,
  compileExplanation,
  resolvedShape,
} from './compile.ts';
import { AudienceError, type ResolvedExpr } from './types.ts';
import {
  compilerCases,
  changeLiterals,
  compilerContext,
} from './fixtures/compiler.ts';
import { id } from './fixtures/catalog.ts';

describe('compiler SQL security contract', () => {
  test.each(compilerCases)(
    '%s: explaining one person binds tenant, person and literals without changing query shape',
    (_name, root) => {
      const first = compileExplanation(
        { version: 1, root },
        { ...compilerContext, orgPersonId: id(901) },
      );
      const second = compileExplanation(
        { version: 1, root: changeLiterals(root) },
        { ...compilerContext, orgId: id(999), orgPersonId: id(902) },
      );
      expect(first.text).toBe(second.text);
      expect(first.params).toContain(id(901));
      expect(first.params).toContain(compilerContext.orgId);
      expect(first.text).toMatch(
        /"op"\."org_id" = \$\d+::uuid and "op"\."id" = \$\d+::uuid/,
      );
      for (const value of first.params)
        if (typeof value === 'string' && value !== 'floor')
          expect(first.text).not.toContain(value);
    },
  );
  test.each(compilerCases)(
    '%s: exact SQL, literal invariance, and numbered bound parameters',
    (name, root) => {
      const first = compileAudience({ version: 1, root }, compilerContext);
      expect(first.text).toMatchSnapshot(name);
      const other = { version: 1 as const, root: changeLiterals(root) };
      expect(resolvedShape(other)).toBe(resolvedShape({ version: 1, root }));
      const second = compileAudience(other, {
        orgId: id(999),
        now: compilerContext.now.add({ hours: 1 }),
      });
      expect(second.text).toBe(first.text);
      expect(second.params).not.toEqual(first.params);
      for (const value of first.params) {
        // `floor` is also the SQL function and the literal in #34's `absencePointsSql()`.
        if (typeof value === 'string' && value !== 'floor')
          expect(first.text).not.toContain(value);
      }
      const numbers = [...first.text.matchAll(/\$(\d+)/g)].map((match) =>
        Number(match[1]),
      );
      expect(numbers).toEqual(
        Array.from({ length: first.params.length }, (_, i) => i + 1),
      );
      expect(first.text).toMatch(/"op"\."org_id" = \$1::uuid/);
      const tableAliases = [
        ...first.text.matchAll(/(?:from|join) "[a-z_]+" "(t\d+)"/g),
      ].map((match) => String(match[1]));
      for (const alias of tableAliases)
        expect(first.text).toMatch(
          new RegExp(`"${alias}"\\."org_id" = \\$\\d+::uuid`),
        );
      if (
        name.startsWith('section') ||
        name === 'expression-group' ||
        name === 'boolean'
      ) {
        expect(first.text).toMatch(/s\.org_id = \$\d+::uuid/);
        expect(first.text).toMatch(/c\.org_id = \$\d+::uuid/);
        expect(first.text).toContain('c.org_id = p.org_id');
      }
      // Shared builders' aliases are unquoted: every table they read is filtered too.
      for (const [, table, alias] of first.text.matchAll(
        /(?:from|join) "([a-z_]+)" ([a-z_]+)\b/g,
      )) {
        if (table === undefined || alias === undefined) continue;
        expect(first.text, `${table} ${alias}`).toMatch(
          new RegExp(`\\b${alias}"?\\.org_id = \\$\\d+::uuid`),
        );
      }
      if (name.startsWith('roster-')) {
        expect(first.text).toMatch(/rea_entry\.org_id = \$\d+::uuid/);
        expect(first.text).toMatch(/rea_state\.org_id = \$\d+::uuid/);
      }
      if (name.startsWith('auditionStage-')) {
        expect(first.text).toMatch(/aus_audition\.org_id = \$\d+::uuid/);
        expect(first.text).toMatch(/aus_stage\.org_id = \$\d+::uuid/);
      }
    },
  );
  test.each([
    "'",
    "'; drop table org_person; --",
    '$1',
    '\\',
    '\u2028',
    'a'.repeat(500),
    '%_',
  ])('hostile text and keys stay bound: %s', (value) => {
    const root: ResolvedExpr = {
      kind: 'customField',
      field: id(60),
      key: value,
      type: 'text',
      test: { op: 'contains', value },
    };
    const query = compileAudience({ version: 1, root }, compilerContext);
    const baseline = compileAudience(
      {
        version: 1,
        root: {
          ...root,
          key: 'ordinary',
          test: { op: 'contains', value: 'ordinary' },
        },
      },
      compilerContext,
    );
    expect(query.text).toBe(baseline.text);
    expect(query.params).toContain(value);
    if (value !== "'" && value !== '$1')
      expect(query.text).not.toContain(value);
  });
  test('compiled query can be embedded after other bound parameters', () => {
    const query = compileAudience(
      { version: 1, root: { kind: 'people', ids: [id(500)] } },
      compilerContext,
    );
    const embedded = new PgDialect().sqlToQuery(
      sql`select ${'earlier'}::text, org_person_id from (${query.query}) members`,
    );
    expect(embedded.params).toEqual(['earlier', ...query.params]);
    expect(embedded.sql).toContain('"op"."org_id" = $2::uuid');
  });
  test('shape changes when kind, op, type, time kind or structure changes', () => {
    const people: ResolvedExpr = { kind: 'people', ids: [id(500)] };
    const field: ResolvedExpr = {
      kind: 'customField',
      field: id(60),
      key: 'name',
      type: 'text',
      test: { op: 'eq', value: 'a' },
    };
    const time: ResolvedExpr = {
      kind: 'inSection',
      section: id(10),
      at: { kind: 'instant', at: compilerContext.now },
    };
    for (const [left, right] of [
      [people, { kind: 'not', of: people }],
      [field, { ...field, test: { op: 'neq', value: 'a' } }],
      [field, { ...field, type: 'select' }],
      [time, { ...time, at: { kind: 'range', range: null } }],
      [
        { kind: 'and', of: [people] },
        { kind: 'and', of: [people, people] },
      ],
      [
        { kind: 'and', of: [people] },
        { kind: 'or', of: [people] },
      ],
    ] satisfies [ResolvedExpr, ResolvedExpr][]) {
      expect(resolvedShape({ version: 1, root: left })).not.toBe(
        resolvedShape({ version: 1, root: right }),
      );
    }
  });
  test('production target match and upcoming flags are structural shape', () => {
    const root: ResolvedExpr = {
      kind: 'rsvp',
      target: { production: id(201), match: 'all', upcoming: false },
      values: ['yes'],
      evalAt: { kind: 'instant', at: compilerContext.now },
    };
    const original = resolvedShape({ version: 1, root });
    expect(
      resolvedShape({
        version: 1,
        root: {
          ...root,
          target: { production: id(201), match: 'any', upcoming: false },
        },
      }),
    ).not.toBe(original);
    expect(
      resolvedShape({
        version: 1,
        root: {
          ...root,
          target: { production: id(201), match: 'all', upcoming: true },
        },
      }),
    ).not.toBe(original);
  });
  const atFact = { kind: 'atFact' } as const;
  test.each([
    ['inSection', { kind: 'inSection', section: id(10), at: atFact }, 'at'],
    [
      'inGroup',
      { kind: 'inGroup', group: id(20), manual: true, at: atFact },
      'at',
    ],
    [
      'holdsPosition',
      { kind: 'holdsPosition', position: id(30), at: atFact },
      'at',
    ],
    ['hasRole', { kind: 'hasRole', role: 'member', at: atFact }, 'at'],
    [
      'roster',
      {
        kind: 'roster',
        production: id(201),
        state: { category: 'on_roster' },
        at: atFact,
      },
      'at',
    ],
    [
      'rsvp',
      {
        kind: 'rsvp',
        target: { event: id(1200) },
        values: ['yes'],
        evalAt: atFact,
      },
      'evalAt',
    ],
  ] satisfies [string, ResolvedExpr, string][])(
    'atFact outside performed.where is an invalid tree: %s',
    (_kind, root, slot) => {
      expect(() =>
        compileAudience(
          { version: 1, root: { kind: 'not', of: root } },
          compilerContext,
        ),
      ).toThrow(
        expect.objectContaining({
          code: 'invalidTree',
          path: ['root', 'of', slot],
        }) as AudienceError,
      );
    },
  );
});
