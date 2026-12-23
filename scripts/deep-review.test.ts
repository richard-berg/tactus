import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  entries,
  type MergedPr,
  ownedPaths,
  parseLog,
  report,
  STAGES,
} from './deep-review.ts';

const owned = ['packages/audience/', 'pnpm-workspace.yaml'];
const pr = (number: number, over: Partial<MergedPr> = {}): MergedPr => ({
  number,
  title: `t${String(number)}`,
  mergeCommit: { oid: `sha${String(number)}` },
  labels: [],
  closingIssuesReferences: [],
  ...over,
});
const commit = (n: number, paths: string[], subject = 'x') => ({
  sha: `sha${String(n)}`,
  subject,
  paths,
});

test('reads every pattern in the real CODEOWNERS, and refuses one it would misread', () => {
  const paths = ownedPaths(readFileSync('.github/CODEOWNERS', 'utf8'));
  expect(paths).toContain('packages/db/migrations/');
  expect(paths).toContain('AGENTS.md');
  for (const pattern of ['*.sql @x', '/apps/*/auth/ @x', 'docs/ @x'])
    expect(() => ownedPaths(pattern), pattern).toThrow();
});

test('a change to an owned path joins the queue; a look-alike path doesn’t', () => {
  const found = entries(
    [
      commit(1, ['packages/audience/src/compile.ts', 'README.md']),
      commit(2, ['packages/audience-ui/src/x.ts', 'a/pnpm-workspace.yaml']),
      commit(3, ['pnpm-workspace.yaml']),
    ],
    [pr(1), pr(2), pr(3)],
    owned,
    new Set(),
  );
  expect(found.map((e) => [e.pr, e.stage, e.why])).toEqual([
    [1, undefined, ['packages/audience/']],
    [3, undefined, ['pnpm-workspace.yaml']],
  ]);
});

test('a sensitive issue puts its PR in the queue, linked by "Closes" or only by the title', () => {
  const found = entries(
    [commit(1, ['a.ts']), commit(2, ['a.ts'], 'y (#41)'), commit(3, ['a.ts'])],
    [
      pr(1, { closingIssuesReferences: [{ number: 41 }] }),
      pr(2),
      pr(3, { labels: [{ name: 'sensitive-data' }] }),
    ],
    owned,
    new Set([41]),
  );
  expect(found.map((e) => e.pr)).toEqual([1, 2, 3]);
});

test('the furthest label is the stage, and a commit without a PR is still found', () => {
  const at = (n: number, ...names: string[]) =>
    pr(n, { labels: names.map((name) => ({ name })) });
  const found = entries(
    [1, 2, 3, 4].map((n) => commit(n, ['packages/audience/x.ts'])),
    [
      at(1, 'deep-review'),
      at(2, 'operator-interview', 'deep-review'),
      at(3, 'deep-reviewed'),
    ],
    owned,
    new Set(),
  );
  expect(found.map((e) => e.stage)).toEqual([...STAGES, undefined]);
  const text = report(found);
  expect(text).toMatch(/strong model[^]*PR #1[^]*Waiting for you[^]*PR #2/);
  expect(text).toMatch(/without a PR[^]*sha4/);
  expect(text).not.toContain('PR #3');
  expect(report(found.slice(2, 3))).toBe('The deep-review queue is empty.');
});

test('a label added by hand is enough', () => {
  const labels = [{ name: 'deep-review' }];
  expect(
    entries([commit(1, ['a.ts'])], [pr(1, { labels })], owned, new Set()),
  ).toHaveLength(1);
});

test('reads git’s log, with commits that changed nothing and subjects with tabs', () => {
  expect(parseLog('\0aaa\tone\ttwo\n\na.ts\nb c.ts\n\0bbb\tempty\n')).toEqual([
    { sha: 'aaa', subject: 'one\ttwo', paths: ['a.ts', 'b c.ts'] },
    { sha: 'bbb', subject: 'empty', paths: [] },
  ]);
});

test('the queue’s labels exist, and every label description fits GitHub’s 100 characters', () => {
  const labels = JSON.parse(readFileSync('.github/labels.json', 'utf8')) as {
    name: string;
    description: string;
  }[];
  // One that's too long stops scripts/sync-labels.ps1 before it creates any label.
  expect(
    labels.filter((l) => l.description.length > 100).map((l) => l.name),
  ).toEqual([]);
  expect(labels.map((l) => l.name)).toEqual(
    expect.arrayContaining([...STAGES]),
  );
});
