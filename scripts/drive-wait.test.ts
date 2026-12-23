import { expect, test } from 'vitest';
import {
  type Briefed,
  launched,
  mainIsRed,
  overlap,
  pickBuild,
  writesOf,
} from './drive-wait.ts';

const brief = (files: string) => `Reads \`apps/api/src/old.ts\`.

## Agent brief (light)
**Read:** \`packages/recipe-schema/src/canonical.ts\`.

**Files**
${files}

**Decisions**
- Don't touch \`apps/web/src/routes.tsx\`.
`;
const issue = (n: number, file: string, labels: string[] = []): Briefed => ({
  issue: n,
  labels: ['agent-brief', ...labels],
  body: brief(`- modify: \`${file}\``),
});

test("a brief's writes are its Files section's, without what it reads, moves from, or mustn't touch", () => {
  const files = `- modify: \`apps/api/src/imports.ts\`; \`apps/api/src/app.ts\` (one line)
- move: \`specs/446/a.test.ts\` → \`apps/api/test/a.test.ts\`
- do not touch: \`packages/reference-data/\``;
  expect([...writesOf(brief(files))]).toEqual([
    'apps/api/src/imports.ts',
    'apps/api/src/app.ts',
    'apps/api/test/a.test.ts',
  ]);
  expect(
    writesOf('## Agent brief\n**Files**\n- create: `packages/db/src/x.ts`'),
  ).toEqual(new Set(['packages/db/src/x.ts']));
  expect(writesOf('**Files**\n- modify: `packages/db/src/x.ts`').size).toBe(0);
});

test('a brief that generates a migration writes the migrations folder', () => {
  const body = `${brief('- modify: `packages/db/src/schema/x.ts`')}Run \`pnpm --filter @tactus/db db:generate\`.`;
  expect(writesOf(body)).toContain('packages/db/migrations/');
});

test('two builds overlap on a file, or a folder either names', () => {
  const a = new Set(['apps/api/src/app.ts']);
  expect(overlap(a, new Set(['apps/api/src/app.ts', 'x/y.ts']))).toBe(true);
  expect(overlap(a, new Set(['apps/api/src/']))).toBe(true);
  expect(overlap(new Set(['apps/api/src/']), a)).toBe(true);
  expect(overlap(a, new Set(['apps/api/src/problems.ts']))).toBe(false);
});

test("picks the first issue never launched, not waiting for anyone, and clear of what's in flight", () => {
  const queue = [
    issue(1, 'a/launched.ts'),
    issue(2, 'a/waits.ts', ['needs-operator']),
    issue(3, 'a/busy.ts'),
    { issue: 4, labels: [], body: '## Agent brief\nno files' },
    issue(5, 'a/free.ts'),
    issue(6, 'a/also-free.ts'),
  ];
  expect(pickBuild(queue, new Set([1]), [new Set(['a/busy.ts'])])).toBe(5);
  expect(
    pickBuild(queue.slice(0, 4), new Set([1]), [new Set(['a/busy.ts'])]),
  ).toBeUndefined();
});

test('an issue counts as launched by its run folder or its launch log', () => {
  expect([
    ...launched([
      '41-2026-12-23T01-02-03',
      'launch-42.log',
      'launch-41.log',
      'notes',
    ]),
  ]).toEqual([41, 42]);
});

test('main is red by its last finished run, skipping running and superseded ones', () => {
  const ok = { status: 'completed', conclusion: 'success' };
  const bad = { status: 'completed', conclusion: 'failure' };
  const running = { status: 'in_progress', conclusion: '' };
  const superseded = { status: 'completed', conclusion: 'cancelled' };
  expect(mainIsRed([running, superseded, bad, ok])).toBe(true);
  expect(mainIsRed([running, ok, bad])).toBe(false);
  expect(mainIsRed([])).toBe(false);
});
