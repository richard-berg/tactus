// Covers the code-scanning gate (ADR-021, #19). The fixtures are CodeQL 2.27.7's own reports on this
// repo plus a file with two planted flaws, cut down to the parts that matter.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { judge, readExceptions } from './check-sarif.ts';

const JS_FILE = 'scripts/fixtures/codeql-javascript.sarif.json';
const js: unknown = JSON.parse(readFileSync(JS_FILE, 'utf8'));
const actions: unknown = JSON.parse(
  readFileSync('scripts/fixtures/codeql-actions.sarif.json', 'utf8'),
);

const REDOS = {
  ruleId: 'js/redos',
  path: 'proof-codeql.ts',
  count: 1,
  reason: 'test',
};
const EXEC = { ...REDOS, ruleId: 'js/indirect-command-line-injection' };

function result(ruleId: string, path: string, extra: object = {}) {
  return {
    ruleId,
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: path },
          region: { startLine: 7 },
        },
      },
    ],
    ...extra,
  };
}

function report(results: unknown[], run: object = {}): unknown {
  const rules = [
    { id: 'js/a', defaultConfiguration: { level: 'error' } },
    { id: 'js/note', defaultConfiguration: { level: 'note' } },
    { id: 'js/unset' },
  ];
  return {
    runs: [
      {
        tool: { driver: { name: 'CodeQL' }, extensions: [{ rules }] },
        invocations: [{ executionSuccessful: true }],
        results,
        ...run,
      },
    ],
  };
}

const blocked = (sarif: unknown, exceptions = [] as (typeof REDOS)[]) =>
  judge([sarif], exceptions).blocking.map(
    (f) => `${f.ruleId} ${f.path}:${String(f.line)}`,
  );

test("CodeQL's real findings block", () => {
  expect(blocked(js).sort()).toEqual([
    'js/indirect-command-line-injection proof-codeql.ts:4',
    'js/redos proof-codeql.ts:8',
  ]);
  expect(blocked(actions)).toEqual([]);
});

test('an exception is accepted by both CodeQL jobs, which share the file', () => {
  const accepted = { blocking: [], stale: [] };
  expect(judge([js], [REDOS, EXEC])).toEqual(accepted);
  expect(judge([actions], [REDOS, EXEC])).toEqual(accepted);
});

test('an exception covers only its rule, its path, and its count', () => {
  const a = result('js/a', 'src/a.ts');
  const one = { ruleId: 'js/a', path: 'src/a.ts', count: 1, reason: 'test' };
  expect(blocked(report([a]), [one])).toEqual([]);
  expect(blocked(report([a, a]), [one])).toHaveLength(2);
  expect(blocked(report([a, a]), [{ ...one, count: 2 }])).toEqual([]);
  expect(blocked(report([a]), [{ ...one, path: 'src/b.ts' }])).toHaveLength(1);
  expect(blocked(report([a]), [{ ...one, ruleId: 'js/note' }])).toHaveLength(1);
});

test('an exception with fewer findings than its count is stale', () => {
  const gone = { ...REDOS, path: 'src/gone.ts' };
  const tooMany = { ...EXEC, count: 2 };
  expect(judge([js], [REDOS, gone, tooMany]).stale).toEqual([gone, tooMany]);
});

test("a level comes from the result, then its rule, then SARIF's default of warning", () => {
  const sarif = report([
    result('js/a', 'rule-error.ts'),
    result('js/a', 'result-note.ts', { level: 'note' }),
    result('js/a', 'result-none.ts', { level: 'none' }),
    result('js/note', 'rule-note.ts'),
    result('js/note', 'result-warning.ts', { level: 'warning' }),
    result('js/unset', 'default.ts'),
  ]);
  expect(blocked(sarif)).toEqual([
    'js/a rule-error.ts:7',
    'js/note result-warning.ts:7',
    'js/unset default.ts:7',
  ]);
});

test('an inline suppression is ignored, and an encoded path is decoded', () => {
  const suppressed = result('js/a', 'src/%5Bid%5D.ts', {
    suppressions: [{ kind: 'inSource' }],
  });
  expect(blocked(report([suppressed]))).toEqual(['js/a src/[id].ts:7']);
});

test.each([
  ['an empty object', {}],
  ['null', null],
  ['no runs', { runs: [] }],
  ['another tool', report([], { tool: { driver: { name: 'Semgrep OSS' } } })],
  ['no results array', report([], { results: undefined })],
  [
    'a failed scan',
    report([], { invocations: [{ executionSuccessful: false }] }),
  ],
  ['no rules evaluated', report([], { tool: { driver: { name: 'CodeQL' } } })],
])('a report with %s is an error, not a pass', (_name, sarif) => {
  expect(() => judge([sarif], [])).toThrow();
  expect(() => judge([js, sarif], [])).toThrow();
});

test.each([
  ['malformed JSON', '{'],
  ['a non-array', '{}'],
  ['a non-object entry', '[null]'],
  ['a rule from another tool', JSON.stringify([{ ...REDOS, ruleId: 'x.y' }])],
  ['a glob', JSON.stringify([{ ...REDOS, path: 'src/*.ts' }])],
  ['an absolute path', JSON.stringify([{ ...REDOS, path: '/src/a.ts' }])],
  ['no count', JSON.stringify([{ ...REDOS, count: undefined }])],
  ['a zero count', JSON.stringify([{ ...REDOS, count: 0 }])],
  ['a blank reason', JSON.stringify([{ ...REDOS, reason: ' ' }])],
  ['a duplicate', JSON.stringify([REDOS, { ...REDOS, count: 2 }])],
])('readExceptions rejects %s', (_name, json) => {
  expect(() => readExceptions(json)).toThrow();
});

test('the CLI exits 0, 1, or 2, and never prints report text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tactus-check-sarif-'));
  try {
    const file = (name: string, text: string) => {
      const path = join(dir, name);
      writeFileSync(path, text);
      return path;
    };
    const run = (...args: string[]) => {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        ['scripts/check-sarif.ts', ...args],
        { encoding: 'utf8' },
      );
      expect(stdout + stderr).not.toMatch(/backtracking|unsanitized|SECRET/);
      return { status, stdout };
    };
    const none = file('none.json', '[]');
    const both = file('both.json', JSON.stringify([REDOS, EXEC]));
    const stale = file(
      'stale.json',
      JSON.stringify([REDOS, { ...EXEC, count: 2 }]),
    );

    expect(run(both, JS_FILE).status).toBe(0);
    const failed = run(none, JS_FILE);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('js/redos proof-codeql.ts:8');

    expect(run(stale, JS_FILE).status).toBe(0);
    const failedStale = run('--fail-on-stale', stale, JS_FILE);
    expect(failedStale.status).toBe(1);
    expect(failedStale.stdout).toContain('stale exception: js/indirect');

    expect(run().status).toBe(2);
    expect(run(none).status).toBe(2);
    expect(run(none, join(dir, 'missing.sarif')).status).toBe(2);
    expect(run(none, file('bad.sarif', 'SECRET')).status).toBe(2);
    expect(run(none, file('empty.sarif', '{}')).status).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
