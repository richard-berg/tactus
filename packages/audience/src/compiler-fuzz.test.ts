import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { parseAudienceExpression } from '@tactus/domain';
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { compileAudience, resolvedShape } from './compile.ts';
import { catalog, id, instant } from './fixtures/catalog.ts';
import { resolveAudience } from './resolve.ts';
import {
  HOSTILE_STRINGS,
  arbitraryCase,
  arbitraryLiteralVariant,
} from './testing/arbitraries.ts';
import { settings } from './testing/settings.ts';
import { validateAudience } from './validate.ts';

const now = instant('2026-11-15T17:00:00Z');
const pairs = arbitraryCase(catalog).chain(({ expression, subject }) =>
  fc.tuple(
    fc.constant({ expression, subject }),
    arbitraryLiteralVariant(expression, catalog),
  ),
);

test(
  'P1. Changing bound literals preserves the SQL text for a resolved shape',
  () => {
    fc.assert(
      fc.property(pairs, ([{ expression, subject }, variant]) => {
        const ctx = { now, catalog, ...(subject ? { subject } : {}) };
        const resolve = (expr: typeof expression) => {
          const parsed = parseAudienceExpression(expr);
          if (!parsed.ok)
            throw new Error('Generated an invalid expression', {
              cause: parsed.issues,
            });
          expect(
            validateAudience(parsed.value, catalog, {
              subjectAllowed: subject !== undefined,
            }),
          ).toEqual([]);
          return resolveAudience(parsed.value, ctx);
        };
        const a = resolve(expression);
        const b = resolve(variant);
        expect(resolvedShape(a)).toEqual(resolvedShape(b));
        const input = { now, orgId: catalog.orgId };
        const first = compileAudience(a, input);
        const second = compileAudience(b, input);
        expect(first.text).toBe(second.text);
        if (JSON.stringify(a) !== JSON.stringify(b))
          expect(first.params).not.toEqual(second.params);
      }),
      settings(2000),
    );
  },
  process.env.AUDIENCE_FUZZ_RUNS ? 1_800_000 : 60_000,
);

// A field key in this catalog can never coincide with a SQL identifier.
const synthetic = {
  ...catalog,
  customFields: catalog.customFields.map((field, i) => ({
    ...field,
    key: 'synthetic_field_' + String(i),
  })),
};
const scalar = (v: unknown) =>
  v === null ||
  typeof v === 'string' ||
  typeof v === 'number' ||
  typeof v === 'boolean';
// Substrings of fixed SQL vocabulary (casts, JSON operators, aliases and placeholders).
const vocabulary = [
  '::text',
  '::uuid',
  '::boolean',
  '::numeric',
  '::date',
  '::timestamptz',
  "''",
  'true',
  'false',
  'null',
  'floor',
  'select',
  'jsonb_typeof',
  'org_person_id',
  'production_id',
  'event_id',
  '::text[]',
  'group_membership',
  ' at time zone ',
  'not',
  'none',
  'on_roster',
  'attendance_value_def',
  'role_assignment',
  'audition_stage_def',
  'absence_points',
  'weighted_credit',
  'rsvp_value',
  'invitation_mode_override',
  'recorded_at',
  'calendar_only',
  'cancelled',
  'in_progress',
  'import',
  'expected',
  'count',
  'position_holder',
  'section_assignment',
  'season_id',
  'string',
  'array',
  'number',
  'group_id',
  'exists',
  'where',
  'and',
  'case',
  'when',
  'then',
  'else',
  'end',
  'any',
  'all',
  'lower',
  'order',
  'limit',
  'from',
  'join',
  'sum',
  'coalesce',
  'roster_state_def',
  'flag_in_debrief',
];
function assertBindings(text: string, params: unknown[], expression: unknown) {
  const slots = [...text.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  expect(slots).toEqual(Array.from({ length: params.length }, (_, i) => i + 1));
  expect(text).not.toMatch(
    /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|\d{4}-\d\d-\d\d[T ]\d\d:|synthetic_field_/i,
  );
  for (const param of params) {
    expect(Array.isArray(param) ? param.every(scalar) : scalar(param)).toBe(
      true,
    );
  }
  function check(value: unknown): void {
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        // Discriminants select fixed compiler templates.
        if (key !== 'kind' && key !== 'op' && key !== 'measure') check(child);
      }
      return;
    }
    if (
      typeof value !== 'string' ||
      value.length < 2 ||
      /^\$\d+$/.test(value) ||
      vocabulary.some((word) => word.includes(value))
    )
      return;
    if (text.includes(value))
      throw new Error('Unexpected literal in statement', { cause: value });
  }
  check(params);
  check(expression);
}
test(
  'P2. Literal values stay in numbered parameters',
  () => {
    fc.assert(
      fc.property(arbitraryCase(synthetic), ({ expression, subject }) => {
        const resolved = resolveAudience(expression, {
          now,
          catalog: synthetic,
          ...(subject ? { subject } : {}),
        });
        const { text, params } = compileAudience(resolved, {
          orgId: synthetic.orgId,
          now,
        });
        assertBindings(text, params, expression);
      }),
      settings(2000),
    );
  },
  process.env.AUDIENCE_FUZZ_RUNS ? 1_800_000 : 60_000,
);

function checkParse(input: unknown) {
  const result = parseAudienceExpression(input);
  if (!result.ok) {
    expect(result.issues.length).toBeGreaterThan(0);
    for (const issue of result.issues) {
      expect(Array.isArray(issue.path)).toBe(true);
      expect(typeof issue.code).toBe('string');
    }
    return;
  }
  expect(
    parseAudienceExpression(JSON.parse(JSON.stringify(result.value))),
  ).toEqual(result);
}

test(
  'P3. Parser accepts round-trippable trees or returns structured issues',
  () => {
    const mutated = arbitraryCase(catalog).chain(({ expression }) => {
      const replacements: Array<() => unknown> = [];
      const visit = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        for (const [key, child] of Object.entries(node)) {
          if (child && typeof child === 'object') {
            replacements.push(() => Reflect.set(node, key, null));
            visit(child);
          }
          if (typeof child === 'string')
            replacements.push(() =>
              Reflect.set(
                node,
                key,
                HOSTILE_STRINGS[key.length % HOSTILE_STRINGS.length],
              ),
            );
        }
        if (!Array.isArray(node))
          replacements.push(() => Reflect.set(node, 'unexpected', true));
      };
      // Mutate a fresh tree for each draw so shrinking never sees an earlier mutation.
      return fc.nat().map((i) => {
        const copy = structuredClone(expression);
        replacements.length = 0;
        visit(copy);
        replacements[i % replacements.length]?.();
        return copy;
      });
    });
    fc.assert(
      fc.property(
        fc.oneof(
          fc.json().map((value): unknown => JSON.parse(value)),
          fc.anything(),
          mutated,
        ),
        checkParse,
      ),
      settings(5000),
    );
  },
  process.env.AUDIENCE_FUZZ_RUNS ? 1_800_000 : 60_000,
);

test('rejects malformed IDs, dates, enum values and numeric thresholds', () => {
  for (const value of HOSTILE_STRINGS) {
    for (const root of [
      { kind: 'people', ids: [value] },
      {
        kind: 'inSection',
        section: catalog.sections[0]?.id,
        at: { kind: 'asOf', date: value },
      },
      { kind: 'hasRole', role: value },
      {
        kind: 'attendanceScore',
        scope: { kind: 'last', unit: 'year', n: 1 },
        op: 'gte',
        n: value,
        measure: 'credit',
      },
    ])
      expect(parseAudienceExpression({ version: 1, root }).ok).toBe(false);
  }
});

test('the reference and generators are independent of the SQL compiler', () => {
  const root = join(import.meta.dirname, 'testing');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.ts'),
  );
  expect(files).toContain('reference.ts');
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    for (const { fileName } of ts.preProcessFile(source, true, true)
      .importedFiles) {
      if (fileName.startsWith('.')) {
        const target = join(root, file, '..', fileName);
        expect(
          target === join(import.meta.dirname, 'types.ts') ||
            target === join(import.meta.dirname, 'validate.ts') ||
            files.some((name) => target === join(root, name)),
          file + ' imports ' + fileName,
        ).toBe(true);
      } else expect(fileName).not.toMatch(/^@tactus\/audience(?:\/|$)/);
    }
  }
});

test('P2. A single changed value or key changes its binding, even for SQL vocabulary', () => {
  const compile = (root: Parameters<typeof compileAudience>[0]['root']) =>
    compileAudience({ version: 1, root }, { orgId: catalog.orgId, now });
  const text = (key: string, value: string) =>
    compile({
      kind: 'customField',
      field: id(1),
      type: 'text',
      key,
      test: { op: 'eq', value },
    });
  const key = 'synthetic_field_a';
  const base = text(key, 'synthetic value');
  for (const value of HOSTILE_STRINGS) {
    const next = text(key, value);
    expect(next.text).toBe(base.text);
    expect(next.params).toContain(value);
    expect(next.params).not.toContain('synthetic value');
  }
  const other = text('synthetic_field_b', 'synthetic value');
  expect(other.text).toBe(base.text);
  expect(other.params).toContain('synthetic_field_b');
  expect(other.params).not.toContain(key);
  const people = (ids: string[]) => compile({ kind: 'people', ids });
  const threshold = (value: number) =>
    compile({
      kind: 'customField',
      field: id(2),
      type: 'number',
      key,
      test: { op: 'gte', value },
    });
  for (const n of [101, 202]) {
    const ids = [id(n), id(n + 1)];
    expect(people(ids).text).toBe(people([id(0)]).text);
    expect(people(ids).params).toContainEqual(ids);
    expect(threshold(n).text).toBe(threshold(0).text);
    expect(threshold(n).params).toContain(n);
  }
});
