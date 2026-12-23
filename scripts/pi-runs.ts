// Unattended builds of briefed issues with Pi (ADR-020). Run it INSIDE the devcontainer, from the
// clone's root, with VS Code attached (git and gh borrow its credentials):
//   pnpm pi:runs <issue> [<issue> …] [--attempts 2] [--model <id>] [--timeout-min 45] [--no-push] [--dry-run]
//                [--fresh-eyes]
//   pnpm pi:runs --clean <issue> [--keep <attempt>]
// One attempt, then one retry that is told why the first failed (scripts/builder.ts). An attempt is `pi -p` with
// .pi/prompts/build.md in its own git worktree (~/runs/<issue>-<k>, branch run/<issue>-<k>). The guard refuses every
// protected edit whose text isn't exactly the brief's (TACTUS_BRIEF_FILE). It wins with one commit, a passing
// `pnpm verify --all`, and no stop, and is pushed as pi/<issue> with a PR (unless --no-push), for `pnpm agent:merge`.
// With --fresh-eyes (the Pi driver's default), a second Pi session reviews a passing build before it wins. `REVIEW: fix`,
// or no verdict in two tries, counts as that attempt failing; an outage doesn't. The reviewer uses PI_REVIEW_MODEL, else PI_MODEL, else
// deepseek-flash-latest. The build model defaults to PI_BUILD_MODEL, else PI_MODEL, else deepseek-flash-latest.
// An attempt that stops with a question isn't retried here: a retry can't help until the brief is fixed, so whoever
// fixes it starts the retry with --attempts 1. Several issues run one after another.
// Sessions go to ~/.pi/agent/sessions/runs/<issue>/, on the persisted volume, for review-builds.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../packages/clock/src/index.ts';
import {
  ATTEMPTS,
  type Attempt,
  type Session,
  attempt,
  attemptRow,
  build,
  outcomeOf,
  promptFor,
  runSession,
  sh,
  stopTogether,
} from './builder.ts';
import { DEFAULT_PI_MODEL, commitIdentity } from './identity.ts';

/** A commit message's first line: the PR's title, even when no blank line follows it. */
export function titleOf(message: string): string {
  return message.split('\n')[0]?.trim() ?? '';
}

/** The run's summary: each attempt, then the winner and where it landed, or what to do next. */
export function summary(
  issue: number,
  attempts: readonly Attempt[],
  allowed: number,
  landing?: string,
): string {
  const lines = [
    `Unattended runs of #${String(issue)}:`,
    ...attempts.map(attemptRow),
    '',
  ];
  const last = attempts.at(-1);
  if (last === undefined) return lines.join('\n');
  const n = String(issue);
  switch (outcomeOf(last)) {
    case 'won':
      lines.push(
        `Winner: attempt ${String(last.k)} (${last.branch}), session in ${last.sessionDir}`,
        landing ??
          `Not pushed (--no-push). To open its PR: git push origin ${last.branch}:pi/${n}, then gh pr create --base main --head pi/${n} --fill`,
        'CI runs on the PR; the operator merges green PRs with `pnpm agent:merge` on the host. Clean up the worktrees with:',
        `  pnpm pi:runs --clean ${n}`,
      );
      break;
    case 'outage':
      lines.push(
        'OUTAGE: the model never got to work, or was cut off (out of OpenRouter credit, or the provider is down). This',
        `isn't a failed build, and uses up no attempt: once it's back, pnpm pi:runs --clean ${n}, and run it again.`,
      );
      break;
    case 'stopped':
      lines.push(
        `STOPPED with a question: read ${String(last.k)}.out beside this file. A SPEC QUESTION goes to /fix-spec; anything`,
        'else is a brief gap.',
        last.k < allowed
          ? `The retry is still unused: fix the brief, then pnpm pi:runs --clean ${n}, and pnpm pi:runs ${n} --attempts 1.`
          : 'No attempt is left: ESCALATE it (label needs-review).',
      );
      break;
    case 'failed':
      lines.push(
        `FAILED: ${String(attempts.length)} attempt(s), and no retry is left: ESCALATE it (label needs-review). Beside this file are`,
        "each attempt's final message (<k>.out) and its checks (<k>.verify.log).",
      );
      break;
  }
  return lines.join('\n');
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function clean(issue: number, keep: number | undefined): void {
  const runs = join(homedir(), 'runs');
  for (const name of existsSync(runs) ? readdirSync(runs) : []) {
    const k = Number(new RegExp(`^${String(issue)}-(\\d+)$`).exec(name)?.[1]);
    if (!Number.isInteger(k) || k === keep) continue;
    sh('git', ['worktree', 'remove', '--force', join(runs, name)]);
    try {
      sh('git', ['branch', '-D', `run/${String(issue)}-${String(k)}`]);
    } catch {
      // Already gone.
    }
    process.stdout.write(`removed attempt ${String(k)}\n`);
  }
  sh('git', ['worktree', 'prune']);
}

interface Options {
  attempts: number;
  model: string | undefined;
  timeoutMin: number;
  dryRun: boolean;
  push: boolean;
  freshEyes: boolean;
}

/** A fresh-eyes reviewer's answer. A pass is a line of its own, in a report that says `REVIEW: fix` nowhere. */
export function reviewVerdict(text: string): 'pass' | 'fix' | 'none' {
  if (/REVIEW:\W*fix\b/i.test(text)) return 'fix';
  return /^\W*REVIEW:\W*pass\W*$/im.test(text) ? 'pass' : 'none';
}

/**
 * Reviews the commit checked out in `dir`: why it's rejected ("" when it passes), and whether the model was out, which
 * says nothing about the build. The reviewer has a shell, and `pnpm verify` ran before it, so whatever it did to the
 * branch is undone: what's pushed is the commit that passed.
 */
export async function freshEyesReview(
  dir: string,
  branch: string,
  session: (
    k: number,
  ) => Promise<Pick<Session, 'text' | 'outage' | 'timedOut'>>,
): Promise<{ rejected: string; outage: boolean }> {
  const head = sh('git', ['rev-parse', 'HEAD'], dir);
  let review = await session(1);
  if (
    !review.outage &&
    !review.timedOut &&
    reviewVerdict(review.text) === 'none'
  )
    review = await session(2);
  sh('git', ['checkout', '-q', '-f', '-B', branch, head], dir);
  const said = review.text.trim();
  if (review.outage)
    return {
      outage: true,
      rejected: `fresh-eyes review unavailable: ${said.slice(-500) || 'no answer'}`,
    };
  const verdict = reviewVerdict(review.text);
  if (verdict === 'pass') return { outage: false, rejected: '' };
  const why =
    verdict === 'fix'
      ? 'found problems'
      : review.timedOut
        ? 'ran out of time'
        : 'gave no verdict';
  return {
    outage: false,
    rejected: `fresh-eyes review ${why}: ${said.slice(-1200) || 'no answer'}`,
  };
}

/** The fresh-eyes prompt for one issue's branch and worktree. */
export function reviewPromptFor(
  template: string,
  issue: number,
  branch: string,
  worktree: string,
): string {
  return template
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replaceAll('$1', String(issue))
    .replaceAll('$BRANCH', branch)
    .replaceAll('$WORKTREE', worktree);
}

/** The issue numbers among the arguments, skipping each option and the value it takes. */
export function issuesIn(args: readonly string[]): number[] {
  const takesValue = new Set([
    '--attempts',
    '--model',
    '--timeout-min',
    '--clean',
    '--keep',
  ]);
  const issues: number[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (takesValue.has(a)) i++;
    else if (/^[1-9]\d*$/.test(a)) issues.push(Number(a));
  }
  return issues;
}

/** Pushes the winner as pi/<issue>, opens its PR, and returns the summary's line about it. */
function land(
  issue: number,
  winner: Attempt,
  runDir: string,
  freshEyes: boolean,
): string {
  const head = `pi/${String(issue)}`;
  try {
    sh('git', ['push', 'origin', `${winner.branch}:refs/heads/${head}`]);
    const title = titleOf(
      sh('git', ['log', '-1', '--format=%B', winner.branch]),
    );
    const report = readFileSync(
      join(runDir, `${String(winner.k)}.out`),
      'utf8',
    ).slice(-6000);
    const review = freshEyes
      ? 'Fresh-eyes review: Pi (a cheap-model review, not a strong-model review).\n\n'
      : '';
    const body = `Unattended build (\`pnpm pi:runs\`), attempt ${String(winner.k)}.\n\n${review}${report}\n\nCloses #${String(issue)}\n`;
    const url = sh('gh', [
      'pr',
      'create',
      '--base',
      'main',
      '--head',
      head,
      '--title',
      title,
      '--body',
      body,
    ]);
    try {
      sh('pwsh', [
        'scripts/agent-queue.ps1',
        '-Issue',
        String(issue),
        '-SetStatus',
        'In review',
      ]);
    } catch {
      // The status is a convenience; the PR is what matters.
    }
    return `Pushed as ${head}: ${url}`;
  } catch (error) {
    return `Couldn't push or open the PR (${String(error).split('\n')[0] ?? ''}). By hand: git push origin ${winner.branch}:${head}, then gh pr create --base main --head ${head} --fill`;
  }
}

/** Builds one issue, with a retry if it fails, and lands the winner. */
async function runIssue(
  issue: number,
  opts: Options,
  briefed: readonly number[],
): Promise<number> {
  const { attempts, timeoutMin, dryRun, freshEyes } = opts;
  const model =
    opts.model ??
    process.env['PI_BUILD_MODEL'] ??
    process.env['PI_MODEL'] ??
    DEFAULT_PI_MODEL;
  const reviewModel =
    process.env['PI_REVIEW_MODEL'] ??
    process.env['PI_MODEL'] ??
    DEFAULT_PI_MODEL;
  // The issue must be on the briefed frontier, as /issue requires.
  if (!briefed.includes(issue)) {
    process.stderr.write(
      `#${String(issue)} isn't in agent-queue.ps1 -Briefed (Ready, Agent, unblocked, agent-brief).\n`,
    );
    return 1;
  }
  sh('git', ['fetch', '-q', 'origin']);
  const stamp = new SystemClock()
    .now()
    .toString({ smallestUnit: 'second' })
    .replace(/:/g, '-')
    .slice(0, 19);
  const runDir = join(
    homedir(),
    '.pi',
    'agent',
    'runs',
    `${String(issue)}-${stamp}`,
  );
  mkdirSync(runDir, { recursive: true });
  const briefFile = join(runDir, 'brief.md');
  writeFileSync(
    briefFile,
    sh('gh', [
      'issue',
      'view',
      String(issue),
      '--json',
      'body',
      '--jq',
      '.body',
    ]),
  );
  const identity = commitIdentity('pi', model, 'agent');
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    TACTUS_BRIEF_FILE: briefFile,
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
  delete buildEnv['TACTUS_PI_DRIVER'];
  const template = readFileSync('.pi/prompts/build.md', 'utf8');
  const reviewTemplate = freshEyes
    ? readFileSync('.pi/prompts/fresh-eyes.md', 'utf8')
    : '';

  const name = (k: number) => `${String(issue)}-${String(k)}`;
  const sessions = join(homedir(), '.pi', 'agent', 'sessions');
  const dirOf = (k: number) => join(homedir(), 'runs', name(k));
  for (let k = 1; k <= attempts; k++) {
    if (!existsSync(dirOf(k))) continue;
    process.stderr.write(
      `${dirOf(k)} exists from an earlier run: pnpm pi:runs --clean ${String(issue)}\n`,
    );
    return 1;
  }
  // A retry starts from the same commit as the first attempt, whatever lands on main meanwhile.
  const base = sh('git', ['rev-parse', 'origin/main']);
  if (dryRun) {
    process.stdout.write(
      `attempt 1: pi in ${dirOf(1)} on run/${name(1)}, from ${base.slice(0, 7)}\n`,
    );
    process.stdout.write(
      `prompt:\n${promptFor(template, issue, briefFile, `run/${name(1)}`)}\ndry run: nothing ran.\n`,
    );
    return 0;
  }

  try {
    sh('pwsh', [
      'scripts/agent-queue.ps1',
      '-Issue',
      String(issue),
      '-SetStatus',
      'In progress',
    ]);
  } catch {
    process.stderr.write(
      "couldn't set the Project status to In progress; carrying on\n",
    );
  }
  process.stdout.write(
    `started #${String(issue)} (up to ${String(attempts)} attempt(s)); logs in ${runDir}\n`,
  );
  const runs = await build(
    (k, note) => {
      const dir = dirOf(k);
      const branch = `run/${name(k)}`;
      sh('git', ['worktree', 'add', '-q', '-b', branch, dir, base]);
      sh(
        'pnpm',
        ['install', '--frozen-lockfile', '--prefer-offline', '--silent'],
        dir,
      );
      return attempt(
        { harness: 'pi', id: model },
        {
          k,
          branch,
          dir,
          sessionDir: join(
            sessions,
            'runs',
            String(issue),
            `${stamp}-${String(k)}`,
          ),
          base,
          runDir,
          prompt: promptFor(template, issue, briefFile, branch) + note,
          env: buildEnv,
          timeoutMin,
          ...(freshEyes
            ? {
                review: () =>
                  freshEyesReview(dir, branch, async (n) => {
                    const file = `${String(k)}.review${n === 1 ? '' : `-${String(n)}`}`;
                    const review = await runSession(
                      { harness: 'pi', id: reviewModel },
                      reviewPromptFor(reviewTemplate, issue, branch, dir),
                      {
                        cwd: dir,
                        sessionDir: join(
                          sessions,
                          'reviews',
                          String(issue),
                          `${stamp}-${String(k)}-${String(n)}`,
                        ),
                        log: join(runDir, `${file}.log`),
                        env: buildEnv,
                        timeoutMin,
                        tools: ['read', 'bash'],
                      },
                    );
                    writeFileSync(join(runDir, `${file}.out`), review.text);
                    return review;
                  }),
              }
            : {}),
        },
      );
    },
    { attempts, retryStops: false, runDir },
  );
  const winner = runs.find((a) => outcomeOf(a) === 'won');
  const landing =
    winner && opts.push ? land(issue, winner, runDir, freshEyes) : undefined;
  const text = summary(issue, runs, attempts, landing);
  writeFileSync(join(runDir, 'summary.txt'), `${text}\n`);
  process.stdout.write(`${text}\n(also in ${join(runDir, 'summary.txt')})\n`);
  return winner ? 0 : 1;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const cleanArg = option(args, '--clean');
  if (cleanArg !== undefined) {
    const keep = option(args, '--keep');
    clean(Number(cleanArg), keep === undefined ? undefined : Number(keep));
    return 0;
  }
  const issues = issuesIn(args);
  if (issues.length === 0) {
    process.stderr.write(
      'usage: pnpm pi:runs <issue> [<issue> …] [--attempts 2] [--model <id>] [--timeout-min 45] [--no-push] [--dry-run] [--fresh-eyes]\n',
    );
    return 2;
  }
  const opts: Options = {
    attempts: Number(option(args, '--attempts') ?? ATTEMPTS),
    model: option(args, '--model'),
    timeoutMin: Number(option(args, '--timeout-min') ?? 45),
    dryRun: args.includes('--dry-run'),
    push: !args.includes('--no-push'),
    freshEyes:
      args.includes('--fresh-eyes') || process.env['PI_FRESH_EYES'] === '1',
  };
  const queue = JSON.parse(
    sh('pwsh', ['scripts/agent-queue.ps1', '-Briefed', '-Json']) || '[]',
  ) as unknown;
  const briefed = (
    (Array.isArray(queue) ? queue : [queue]) as { Issue?: number }[]
  ).flatMap((r) => (r.Issue === undefined ? [] : [r.Issue]));
  stopTogether();
  // One issue at a time: two issues' verify runs would fight over the CPU.
  let failed = 0;
  for (const issue of issues)
    if ((await runIssue(issue, opts, briefed)) !== 0) failed++;
  if (issues.length > 1)
    process.stdout.write(
      `${String(issues.length - failed)} of ${String(issues.length)} issue(s) have a winner.\n`,
    );
  return failed === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main();
