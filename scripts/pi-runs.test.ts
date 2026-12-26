import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Attempt } from './builder.ts';
import {
  freshEyesReview,
  issuesIn,
  reviewPromptFor,
  reviewVerdict,
  summary,
  titleOf,
} from './pi-runs.ts';

const attempt = (k: number, over: Partial<Attempt> = {}): Attempt => ({
  k,
  branch: `run/41-${String(k)}`,
  dir: `/home/vscode/runs/41-${String(k)}`,
  sessionDir: `/s/${String(k)}`,
  text: '',
  minutes: 6,
  timedOut: false,
  outage: false,
  commits: 1,
  verifyOk: true,
  changed: 100,
  result: 'RESULT: committed abc1234',
  specQuestion: false,
  rejected: '',
  costUSD: 0.2,
  ...over,
});

test('the summary names the build that passed and how to land it', () => {
  const runs = [attempt(1, { verifyOk: false }), attempt(2)];
  const won = summary(41, runs, 2);
  expect(won).toContain('Winner: attempt 2 (run/41-2)');
  expect(won).toContain('new unique pi/41-<id> branch');
  expect(
    summary(41, runs, 2, 'Pushed as pi/41: https://github.com/o/r/pull/9'),
  ).toContain('Pushed as pi/41: https://');
});

test('without one, the summary says what the driver does next', () => {
  const failed = attempt(1, { verifyOk: false });
  const stopped = attempt(1, { commits: 0, specQuestion: true });
  expect(summary(41, [failed, { ...failed, k: 2 }], 2)).toMatch(
    /^FAILED: 2 attempt\(s\).*ESCALATE/m,
  );
  expect(summary(41, [stopped], 2)).toContain('pnpm pi:runs 41 --attempts 1');
  expect(summary(41, [stopped], 1)).toContain('ESCALATE');
  expect(summary(41, [failed, { ...stopped, k: 2 }], 2)).toContain('ESCALATE');
  const outage = summary(41, [attempt(1, { commits: 0, outage: true })], 2);
  expect(outage).toContain('OUTAGE');
  expect(outage).not.toContain('ESCALATE');
});

test('reads the issue numbers, skipping options and their values', () => {
  expect(
    issuesIn([
      '140',
      '141',
      '--attempts',
      '2',
      '--model',
      'x',
      '142',
      '--no-push',
    ]),
  ).toEqual([140, 141, 142]);
  expect(issuesIn(['--dry-run'])).toEqual([]);
});

test("a PR's title is the commit message's first line, even with no blank line after it", () => {
  expect(
    titleOf('apps: web grocery list (#176)\n- a bullet\n  wrapped\n'),
  ).toBe('apps: web grocery list (#176)');
  expect(titleOf('apps: x (#1)\n\n- a bullet\n')).toBe('apps: x (#1)');
});

test('the fresh-eyes prompt asks for an explicit pass or fix line and names the branch and worktree', () => {
  const prompt = reviewPromptFor(
    readFileSync('.pi/prompts/fresh-eyes.md', 'utf8'),
    41,
    'run/41-1',
    '/runs/41-1',
  );
  expect(prompt).toContain('issue #41');
  expect(prompt).toContain('run/41-1');
  expect(prompt).toContain('/runs/41-1');
  expect(prompt).toMatch(/REVIEW: pass/);
  expect(prompt).not.toContain('$1');
});

test('a review passes only on a verdict line of its own, with no fix anywhere', () => {
  for (const text of [
    'REVIEW: pass\nall good',
    'npm warn x\n**REVIEW: pass**\n\nnot blocking: y',
  ])
    expect(reviewVerdict(text), text).toBe('pass');
  for (const text of [
    'REVIEW: fix (1)\nbad',
    'REVIEW: fix (2)\n1. x\nOnce fixed:\nREVIEW: pass',
    'REVIEW: pass\n**REVIEW: fix**',
  ])
    expect(reviewVerdict(text), text).toBe('fix');
  for (const text of [
    '',
    'looks fine',
    "REVIEW: pass or not, I couldn't run the tests",
  ])
    expect(reviewVerdict(text), text).toBe('none');
});

test("a fresh-eyes review: an outage isn't a rejection, silence is, and the reviewer can't change what's pushed", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
      { cwd: dir, encoding: 'utf8' },
    ).trim();
  const answers = (...texts: string[]) => {
    const asked: number[] = [];
    const session = (k: number) => {
      asked.push(k);
      return Promise.resolve({
        text: texts[k - 1] ?? '',
        outage: texts[k - 1] === '402',
        timedOut: false,
      });
    };
    return { asked, session };
  };
  try {
    git('init', '-q', '-b', 'run/41-1');
    writeFileSync(join(dir, 'a.ts'), 'built\n');
    git('add', 'a.ts');
    git('commit', '-qm', 'the build');
    git('init', '--bare', '-q', 'remote.git');
    git('remote', 'add', 'origin', join(dir, 'remote.git'));
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'remote.git/\n');
    const built = git('rev-parse', 'HEAD');
    const review = (
      session: (
        k: number,
      ) => Promise<{ text: string; outage: boolean; timedOut: boolean }>,
    ) => freshEyesReview(dir, 'run/41-1', session);

    expect(await review(answers('REVIEW: pass').session)).toEqual({
      rejected: '',
      outage: false,
    });
    expect(await review(answers('402').session)).toMatchObject({
      outage: true,
    });
    expect(
      (await review(answers('REVIEW: fix (1)\nbad sum').session)).rejected,
    ).toContain('bad sum');
    const second = answers('hm', 'REVIEW: pass');
    expect(await review(second.session)).toEqual({
      rejected: '',
      outage: false,
    });
    expect(second.asked).toEqual([1, 2]);
    expect((await review(answers('hm', 'hm').session)).rejected).toContain(
      'gave no verdict',
    );

    const meddle = (_n: number, isolated: string) => {
      expect(isolated).not.toBe(dir);
      expect(readFileSync(join(isolated, 'a.ts'), 'utf8')).toBe('built\n');
      writeFileSync(join(isolated, 'a.ts'), 'review probe\n');
      return Promise.resolve({
        text: 'REVIEW: pass',
        outage: false,
        timedOut: false,
      });
    };
    expect((await freshEyesReview(dir, 'run/41-1', meddle)).rejected).toBe('');
    expect(git('rev-parse', 'run/41-1')).toBe(built);
    expect(git('branch', '--show-current')).toBe('run/41-1');
    expect(git('status', '--porcelain')).toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
