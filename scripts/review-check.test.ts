import { expect, test } from 'vitest';
import {
  briefOf,
  briefPaths,
  compact,
  contractLine,
  expectation,
  fencedBlocks,
  mentions,
  review,
} from './review-check.ts';

const brief = [
  '## Agent brief',
  'Hardened against `abc1234` on 2026-11-28 (Standard tier).',
  '',
  '**Files**',
  '- modify: `packages/domain/src/rounding/index.ts`: two rules.',
  '- modify: `packages/domain/README.md`: exact text in **Docs**.',
  '- golden: `docs/product-requirements.md`: one line.',
  '- move: `specs/41/rounding.test.ts` → `packages/domain/src/rounding.test.ts`',
  '- do not touch: `packages/domain/src/cli.ts`, `packages/audience/`.',
  '',
  '**Contracts** (exact; copy them):',
  '```ts',
  '// a comment line is not checked',
  'export function formatSuggestion(s: Suggestion, expected = false): string;',
  '```',
  '',
  '**Steps**',
  '1. Example, not exact text:',
  '   ```ts',
  '   const x = 1;',
  '   ```',
  '',
  '**Docs:** in `packages/domain/README.md`, replace',
  '',
  '```text',
  '`unconsumed-rest`)',
  '```',
  '',
  'with',
  '',
  '````text',
  '`unconsumed-rest`, `split-overdraw`)',
  '```ts',
  'inner fence',
  '```',
  '````',
  '',
  'and directly after the line',
  '',
  '```text',
  '  - `pnpm x <y>`, for menus.',
  '```',
].join('\n');

test('the brief starts at its heading; an issue without one has none', () => {
  expect(
    briefOf(`spec text\r\n---\r\n${brief}`)?.startsWith(
      '## Agent brief\nHardened',
    ),
  ).toBe(true);
  expect(briefOf('## Agent briefing notes\nno')).toBeUndefined();
  expect(briefOf('just a spec')).toBeUndefined();
});

test('finds fenced blocks with their paragraph and lead, including longer fences around inner ones', () => {
  const blocks = fencedBlocks(brief).map((b) => ({
    section: b.section,
    text: b.text,
    kind: expectation(b),
  }));
  expect(blocks).toEqual([
    {
      section: 'Contracts',
      text: '// a comment line is not checked\nexport function formatSuggestion(s: Suggestion, expected = false): string;',
      kind: 'lines',
    },
    { section: 'Steps', text: 'const x = 1;', kind: 'skip' },
    { section: 'Docs', text: '`unconsumed-rest`)', kind: 'absent' },
    {
      section: 'Docs',
      text: '`unconsumed-rest`, `split-overdraw`)\n```ts\ninner fence\n```',
      kind: 'present',
    },
    {
      section: 'Docs',
      text: '  - `pnpm x <y>`, for menus.',
      kind: 'present',
    },
  ]);
});

test('reads the paths a brief allows and the ones it forbids, with folders and short forms', () => {
  const { named, forbidden } = briefPaths(brief);
  expect(named.has('packages/domain/src/rounding/index.ts')).toBe(true);
  expect(named.has('specs/41/rounding.test.ts')).toBe(true);
  expect([...forbidden]).toEqual([
    'packages/domain/src/cli.ts',
    'packages/audience/',
  ]);
  expect(mentions(forbidden, 'packages/audience/src/quantity.ts')).toBe(true);
  expect(
    mentions(new Set(['core/expand.ts']), 'packages/domain/src/core/expand.ts'),
  ).toBe(true);
  expect(
    mentions(
      new Set(['core/expand.ts']),
      'packages/domain/src/core/unexpand.ts',
    ),
  ).toBe(false);
});

test('a folder named without its slash, or a db:generate step, covers the files under it (#175)', () => {
  const migrations = new Set(['packages/db/migrations']);
  expect(
    mentions(migrations, 'packages/db/migrations/meta/_journal.json'),
  ).toBe(true);
  expect(mentions(migrations, 'packages/db/migrations-old/0001.sql')).toBe(
    false,
  );
  const { named } = briefPaths(
    '- modify: `packages/db/src/schema/imports.ts`; then `pnpm --filter @tactus/db db:generate`.',
  );
  expect(mentions(named, 'packages/db/migrations/0009_x.sql')).toBe(true);
  expect(
    mentions(
      briefPaths('- modify: `apps/api/src/app.ts`').named,
      'packages/db/migrations/0009_x.sql',
    ),
  ).toBe(false);
});

const files: Record<string, string> = {
  'packages/domain/src/rounding/index.ts':
    "export function formatSuggestion(s: Suggestion, expected = false): string {\n  return '';\n}\n",
  'packages/domain/README.md':
    'rules (`unconsumed-rest`, `split-overdraw`)\n```ts\ninner fence\n```\n  - `pnpm x <y>`, for menus.\n',
  'docs/product-requirements.md': '{}',
  'packages/domain/src/rounding.test.ts': 'test',
};
const good = {
  issue: 41,
  brief,
  message:
    'scale: practical rounding (#41)\n\n- rounds\n\nCloses #41\n\nCo-authored-by: Pi <noreply@pi.dev>\n',
  changes: [
    { status: 'M', path: 'packages/domain/src/rounding/index.ts' },
    { status: 'M', path: 'packages/domain/README.md' },
    { status: 'M', path: 'docs/product-requirements.md' },
    {
      status: 'R100',
      path: 'packages/domain/src/rounding.test.ts',
      from: 'specs/41/rounding.test.ts',
    },
  ],
  contentAt: (path: string) => files[path],
  specsBefore: ['specs/41/rounding.test.ts'],
};

test('a build that matches its brief has no flags', () => {
  const findings = review(good);
  expect(findings.filter((f) => !f.ok)).toEqual([]);
  expect(findings.length).toBe(9);
});

test('flags an edited spec, stray and forbidden files, an unnamed golden file, and missing exact text', () => {
  const flags = review({
    ...good,
    message:
      "scale: practical rounding\n\nSpec adaptations: the brief's path was wrong.\n",
    changes: [
      { status: 'M', path: 'packages/domain/src/rounding/index.ts' },
      {
        status: 'R091',
        path: 'packages/domain/src/rounding.test.ts',
        from: 'specs/41/rounding.test.ts',
      },
      { status: 'M', path: 'packages/domain/src/cli.ts' },
      { status: 'M', path: 'packages/domain/src/scale/index.ts' },
      { status: 'M', path: 'packages/domain/src/lint.test.ts' },
    ],
    contentAt: (path: string) =>
      path === 'packages/domain/src/rounding/index.ts'
        ? 'export function formatSuggestion(s: Suggestion): string {}'
        : '',
  })
    .filter((f) => !f.ok)
    .map((f) => f.what.split('\n')[0]);
  expect(flags).toEqual([
    'specs/41/rounding.test.ts → packages/domain/src/rounding.test.ts was edited while moving (R091)',
    'M packages/domain/src/cli.ts: the brief says not to touch it',
    'M packages/domain/src/scale/index.ts: not named in the brief',
    'M packages/domain/src/lint.test.ts: not named in the brief',
    'golden M packages/domain/src/lint.test.ts: NOT named',
    'Contracts block "// a comment line is not checked": 1 line(s) not in any changed file (rewrapped, or changed?):',
    'Docs block "`unconsumed-rest`, `split-overdraw`)" is in no changed file',
    'Docs block "- `pnpm x <y>`, for menus." is in no changed file',
    'title ends with (#41): "scale: practical rounding"',
    'message says "Closes #41"',
    "Pi's Co-authored-by trailer",
    'message has "Spec adaptations:": each one is a brief gap',
  ]);
});

test("flags a provided test that wasn't moved, and old text that's still there", () => {
  const flags = review({
    ...good,
    changes: good.changes.filter((c) => c.from === undefined),
    contentAt: (path: string) =>
      path === 'packages/domain/README.md' ? '`unconsumed-rest`)' : files[path],
  })
    .filter((f) => !f.ok)
    .map((f) => f.what);
  expect(flags).toEqual([
    "specs/41/rounding.test.ts wasn't moved (it's still in specs/, or was deleted)",
    'Docs block "`unconsumed-rest`)" (old text) is still in packages/domain/README.md',
    'Docs block "`unconsumed-rest`, `split-overdraw`)" is in no changed file',
    'Docs block "- `pnpm x <y>`, for menus." is in no changed file',
  ]);
});

test("old text that its replacement keeps (a line added after it) isn't flagged", () => {
  const addLine = [
    '## Agent brief (light)',
    '**Files**',
    '- modify: `packages/domain/src/rounding/index.ts`',
    '',
    '**Fix:** replace:',
    '```text',
    '  readonly output?: boolean;',
    '```',
    'with:',
    '```text',
    '  readonly output?: boolean;',
    '  readonly discard?: boolean;',
    '```',
  ].join('\n');
  const findings = review({
    ...good,
    brief: addLine,
    specsBefore: [],
    changes: [{ status: 'M', path: 'packages/domain/src/rounding/index.ts' }],
    contentAt: () =>
      'interface Draw {\n  readonly output?: boolean;\n  readonly discard?: boolean;\n}\n',
  });
  expect(findings.filter((f) => !f.ok)).toEqual([]);
  expect(findings.map((f) => f.what)).toContain(
    'Fix block "readonly output?: boolean;" (old text) is kept inside its replacement',
  );
});

test("old text in a provided test moved unchanged isn't flagged (#430)", () => {
  const findings = review({
    ...good,
    contentAt: (path: string) =>
      path === 'packages/domain/src/rounding.test.ts'
        ? '`unconsumed-rest`)'
        : files[path],
  });
  expect(findings.filter((f) => !f.ok)).toEqual([]);
});

test("Contracts lines match through Prettier's wrapping and the builder's notes (#218, #157)", () => {
  const contracts = [
    '## Agent brief',
    '**Files**',
    '- create: `apps/api/src/recipes.ts`',
    '',
    '**Contracts:**',
    '```ts',
    'export interface LoadedRecipe {',
    '  library: Library; // from buildLibrary',
    '}',
    "/** undefined when the household doesn't hold `versionId`. */",
    'export function loadRecipe(db: NodePgDatabase, versionId: string): Promise<LoadedRecipe | undefined>;',
    'export function createPageFetcher(deps?: {',
    '```',
  ].join('\n');
  const built = [
    'export interface LoadedRecipe {',
    "  /** The household's Products. */",
    '  library: Library;',
    '}',
    "/** `undefined` when the household doesn't hold the Version. */",
    'export async function loadRecipe(',
    '  db: NodePgDatabase,',
    '  versionId: string,',
    '): Promise<LoadedRecipe | undefined> {',
    'export function createPageFetcher(',
    '  deps: {',
  ].join('\n');
  const flags = review({
    ...good,
    brief: contracts,
    specsBefore: [],
    changes: [{ status: 'A', path: 'apps/api/src/recipes.ts' }],
    contentAt: () => built,
  })
    .filter((f) => !f.ok)
    .map((f) => f.what);
  // `deps?:` became `deps: … = {}`: equivalent for callers, but a change the reviewer must judge.
  expect(flags[0]).toBe(
    'Contracts block "export interface LoadedRecipe {": 1 line(s) not in any changed file (rewrapped, or changed?):\n      export function createPageFetcher(deps?:',
  );
  expect(contractLine('  library: Library; // from buildLibrary')).toBe(
    'library: Library;',
  );
  expect(contractLine(' url: "https://x"; // a note')).toBe(
    'url: "https://x";',
  );
  expect(contractLine('/** a note */')).toBe('');
  expect(compact('async function f(\n  a: A,\n): B')).toBe(
    compact('function f(a: A): B'),
  );
});

test("a Contracts line ending in a last parameter's comma matches (#274, #161)", () => {
  const contracts = [
    '**Contracts**',
    '```ts',
    'export function queueConversion(',
    '  db: NodePgDatabase,',
    '  request: { ref: string; model: string },',
    '): Promise<{ id: string }>;',
    '```',
  ].join('\n');
  const built = [
    'export function queueConversion(',
    '  db: NodePgDatabase,',
    '  request: { ref: string; model: string },',
    '): Promise<{ id: string }> {',
  ].join('\n');
  const flags = review({
    ...good,
    brief: contracts,
    specsBefore: [],
    changes: [{ status: 'A', path: 'apps/api/src/conversion.ts' }],
    contentAt: () => built,
  }).filter((f) => f.what.startsWith('Contracts'));
  expect(flags).toEqual([
    {
      ok: true,
      what: `Contracts block "export function queueConversion(": every line is in the commit`,
    },
  ]);
});

test('"Spec adaptations: none." is no adaptation', () => {
  for (const line of [
    'Spec adaptations: none.',
    'Spec adaptations: None needed.',
  ])
    expect(
      review({ ...good, message: `${good.message}\n${line}\n` }).filter(
        (f) => !f.ok,
      ),
    ).toEqual([]);
});
