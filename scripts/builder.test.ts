import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  type Attempt,
  attempt,
  build,
  changedLines,
  commandFor,
  outcomeOf,
  parseModel,
  promptFor,
  readClaude,
  readOutcome,
  readPi,
  retries,
  retryNote,
} from './builder.ts';

const made = (k: number, over: Partial<Attempt> = {}): Attempt => ({
  k,
  branch: `run/41-${String(k)}`,
  dir: `/home/vscode/runs/41-${String(k)}`,
  sessionDir: `/s/${String(k)}`,
  text: 'RESULT: committed abc1234',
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

test('a model names its harness; a Pi id keeps its own slashes and colons', () => {
  expect(parseModel('claude:sonnet')).toEqual({
    harness: 'claude',
    id: 'sonnet',
  });
  expect(parseModel('pi:openrouter/z-ai/glm-5.3:high')).toEqual({
    harness: 'pi',
    id: 'openrouter/z-ai/glm-5.3:high',
  });
  for (const bad of ['sonnet', 'gpt:x', 'pi:', 'claude: sonnet'])
    expect(() => parseModel(bad), bad).toThrow();
});

test('each harness gets its own command, and both load a guard', () => {
  const pi = commandFor(parseModel('pi:a/b'), 'Build it', '/s');
  expect(pi.cmd).toBe('pi');
  expect(pi.args).toEqual(
    expect.arrayContaining([
      '.pi/extensions/guard/index.ts',
      '--model',
      'a/b',
      'Build it',
    ]),
  );
  const claude = commandFor(parseModel('claude:opus'), 'Build it', '/s');
  expect(claude.cmd).toBe('claude');
  expect(claude.args.join(' ')).toContain('driver-guard.ts');
  expect(
    commandFor({ harness: 'pi', id: undefined }, 'x', '/s').args,
  ).not.toContain('--model');
  expect(
    commandFor(parseModel('pi:a/b'), 'Build it', '/s', {
      tools: ['read', 'bash'],
    }).args,
  ).toEqual(expect.arrayContaining(['--tools', 'read,bash']));
});

test('a review runs only for a build that would win, and its answer counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attempt-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
      { cwd: dir, encoding: 'utf8' },
    ).trim();
  try {
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    let reviews = 0;
    // The model's program doesn't exist, so the session is an outage: nothing to review.
    const a = await attempt(
      { harness: 'pi', id: 'none' },
      {
        ...{
          k: 1,
          branch: 'run/1-1',
          dir,
          sessionDir: join(dir, 's'),
          base,
          runDir: dir,
          prompt: '',
          timeoutMin: 1,
        },
        env: { ...process.env, PATH: '' },
        review: () => {
          reviews++;
          return Promise.resolve({ rejected: '', outage: false });
        },
      },
    );
    expect(outcomeOf(a)).toBe('outage');
    expect(reviews).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // An outage in the review isn't the build's failure, so it uses up no attempt.
  expect(
    outcomeOf({
      ...made(1),
      rejected: 'fresh-eyes review unavailable',
      outage: true,
    }),
  ).toBe('outage');
});

test("a Claude build starts with the driver's trimmed context, and no memory, skills, subagents, or web", () => {
  const { args } = commandFor(parseModel('claude:opus'), 'Build it', '/s');
  const settings = JSON.parse(
    args[args.indexOf('--settings') + 1] ?? '',
  ) as Record<string, unknown>;
  expect(settings).toMatchObject({
    syncClaudeAiPlugins: false,
    disableBundledSkills: true,
    autoMemoryEnabled: false,
  });
  expect(args).toContain('--disable-slash-commands');
  expect(args[args.indexOf('--disallowedTools') + 1]).toBe(
    'Agent,WebFetch,WebSearch',
  );
});

test('an attempt wins with one commit, passing checks, and nothing rejected', () => {
  expect(outcomeOf(made(1))).toBe('won');
  for (const over of [
    { verifyOk: false },
    { commits: 0 },
    { commits: 2 },
    { timedOut: true },
    { rejected: 'x' },
  ])
    expect(outcomeOf(made(1, over)), JSON.stringify(over)).toBe('failed');
  expect(outcomeOf(made(1, { specQuestion: true }))).toBe('stopped');
  expect(
    outcomeOf(made(1, { result: 'RESULT: stopped at step 4: guard' })),
  ).toBe('stopped');
  expect(outcomeOf(made(1, { outage: true, commits: 0 }))).toBe('outage');
});

test('one retry after a failure; a stop is retried only when nobody will fix the brief; an outage never is', () => {
  expect(retries(['failed'], 2, false)).toBe(true);
  expect(retries(['failed', 'failed'], 2, false)).toBe(false);
  expect(retries(['failed'], 1, false)).toBe(false);
  expect(retries(['won'], 2, true)).toBe(false);
  expect(retries(['stopped'], 2, false)).toBe(false);
  expect(retries(['stopped'], 2, true)).toBe(true);
  expect(retries(['outage'], 2, true)).toBe(false);
});

test('build() tells the retry why the first attempt failed, and stops when one wins', async () => {
  const notes: string[] = [];
  const done = await build(
    (k, note) => {
      notes.push(note);
      return Promise.resolve(
        made(k, k === 1 ? { commits: 3, text: 'I made three commits' } : {}),
      );
    },
    { attempts: 2, retryStops: false, runDir: '/nowhere' },
  );
  expect(done.map(outcomeOf)).toEqual(['failed', 'won']);
  expect(notes[0]).toBe('');
  expect(notes[1]).toContain('It left 3 commits');
  expect(notes[1]).toContain('I made three commits');
  expect(retryNote(made(1, { verifyOk: false }), 'FAIL  lint')).toContain(
    'FAIL  lint',
  );
});

test("fills the build prompt's placeholders and drops its frontmatter", () => {
  const prompt = promptFor(
    readFileSync('.pi/prompts/build.md', 'utf8'),
    41,
    '/runs/41-x/brief.md',
    'run/41-2',
  );
  expect(prompt.startsWith('Build GitHub issue #41, **unattended**.')).toBe(
    true,
  );
  expect(prompt).toContain('`/runs/41-x/brief.md`');
  expect(prompt).toContain('branch `run/41-2`');
  expect(prompt).not.toMatch(/\$1|\$BRIEF_FILE|\$BRANCH|^---/m);
});

test("reads a Pi session's cost and output, skipping a partial last line", () => {
  const jsonl = [
    '{"type":"session"}',
    '{"type":"message","message":{"role":"assistant","usage":{"output":5,"cost":{"total":0.012}}}}',
    '{"type":"message","message":{"role":"user"}}',
    '{"type":"message","message":{"role":"assistant","usage":{"output":7,"cost":{"total":0.003}}}}',
    '{"type":"mess',
  ].join('\n');
  expect(readPi(jsonl).costUSD).toBeCloseTo(0.015);
  expect(readPi(jsonl).output).toBe(12);
});

test("reads a Claude transcript's final message and cost, and tells a usage limit from a failed build", () => {
  const said = '{"type":"assistant","message":{}}\n';
  const end = (o: object) => said + JSON.stringify({ type: 'result', ...o });
  expect(
    readClaude(end({ result: 'RESULT: committed abc', total_cost_usd: 0.9 })),
  ).toEqual({
    text: 'RESULT: committed abc',
    costUSD: 0.9,
    outage: false,
  });
  expect(
    readClaude(
      end({
        is_error: true,
        result: "You've hit your session limit · resets 2:40am (UTC)",
      }),
    ).outage,
  ).toBe(true);
  // A builder may write about rate limits; only an error result is an outage.
  expect(
    readClaude(end({ result: 'RESULT: committed abc\nAdded the rate limit' }))
      .outage,
  ).toBe(false);
  expect(readClaude(said).outage).toBe(false);
  expect(readClaude('claude: command not found').outage).toBe(true);
});

test("reads an attempt's RESULT line and spec question", () => {
  expect(readOutcome('…\nRESULT: committed abc1234\n\nSummary')).toEqual({
    result: 'RESULT: committed abc1234',
    specQuestion: false,
  });
  expect(
    readOutcome(
      'RESULT: stopped at step 3: test bug\n````text\nSPEC QUESTION #41\nTest: …',
    ),
  ).toEqual({
    result: 'RESULT: stopped at step 3: test bug',
    specQuestion: true,
  });
  expect(readOutcome('it crashed').result).toBe('(no RESULT line)');
});

test("counts changed lines from git's shortstat", () => {
  expect(
    changedLines(' 5 files changed, 169 insertions(+), 13 deletions(-)'),
  ).toBe(182);
  expect(changedLines(' 1 file changed, 1 insertion(+)')).toBe(1);
  expect(changedLines('')).toBe(0);
});
