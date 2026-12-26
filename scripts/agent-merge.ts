// The operator's batch merge for agent builds (ADR-020). Run it on the host:
//   pnpm agent:merge [--dry-run] [--drive-prs]
// Each open PR from a builder's branch (pi/<issue>) is checked against its brief (scripts/review-check.ts, before
// merge) and merged as one squashed commit, in PR order, when its CI is green, it doesn't conflict, and nothing in the check holds it.
// A "Spec adaptations:" note doesn't hold a PR; it's listed for the sampled review. Merged issues are set to Done.
// --drive-prs also merges the driver's own PRs (drive/<issue>), which have no brief to check: green, no conflict, not a
// draft, and not waiting for someone (WAITING_LABELS). scripts/drive.sh passes it while Claude's usage limit lasts.
// Last, it says how many builds (Pi's and the driver's) have landed since the last strong-model review (review-builds's
// cadence). `--review-due` prints only that: the last review's sha (or "start") when a review is due, else nothing.
// scripts/drive.sh uses it to start an Opus review session between driver iterations (ADR-020, "The driver").
import { execFileSync } from 'node:child_process';
import { checkCommit, type Finding } from './review-check.ts';

/** Builds between strong-model reviews (.claude/skills/review-builds, "When to review"). */
export const REVIEW_EVERY = 10;
/** Builders' addresses before 2026-12-20. They belong to unrelated GitHub accounts, so only history uses them. */
const OLD_BUILDER_EMAILS: readonly string[] = [
  'agent@users.noreply.github.com',
  'driver@users.noreply.github.com',
];

/** Whether an address is a builder's or a driver's: any harness and model on this project's domain (identity.ts). */
const isBuilder = (email: string) =>
  email.endsWith('@jointactus.com') || OLD_BUILDER_EMAILS.includes(email);

/**
 * Which builder a commit on main is by, or undefined. PRs land squashed: GitHub makes the PR's opener (the operator's
 * account) the author, and lists each commit's author in a Co-authored-by trailer. Rebased commits, from before
 * 2026-12-23, keep the builder as author.
 */
export function builderOf(author: string, message: string): string | undefined {
  const coauthors = [
    ...message.matchAll(/^Co-authored-by:.*<([^<>]+)>\s*$/gim),
  ].map((m) => m[1] ?? '');
  return [author, ...coauthors].find(isBuilder);
}

/** How many commits are builds, from `git log -z --format=%ae%n%B`. */
export function countBuilds(log: string): number {
  return log.split('\0').filter((entry) => {
    const [author = '', ...message] = entry.split('\n');
    return builderOf(author, message.join('\n')) !== undefined;
  }).length;
}

/**
 * `gh` arguments that land a PR as one commit. The subject is given because GitHub's own adds the PR's number.
 * Bind the GitHub merge to the checked head. Never switch or delete a local branch.
 */
export function mergeArgs(pr: {
  number: number;
  title: string;
  headRefOid: string;
}): string[] {
  return [
    'pr',
    'merge',
    String(pr.number),
    '--squash',
    '--match-head-commit',
    pr.headRefOid,
    '--subject',
    pr.title,
  ];
}

/** What `--review-due` prints: the last review's sha, or "start", when `builds` reached the cadence; else "". */
export function reviewDue(builds: number, last: string): string {
  return builds >= REVIEW_EVERY ? last || 'start' : '';
}

export interface Check {
  status?: string | null;
  conclusion?: string | null;
  state?: string | null;
}

/** The issue a builder's branch is for: pi/41 → 41; undefined for any other branch. */
export function branchIssue(head: string): number | undefined {
  const m = /^pi\/([1-9]\d*)(?:-[a-f0-9]{16})?$/.exec(head);
  return m ? Number(m[1]) : undefined;
}

/** The issue a driver's branch is for: drive/41 and drive/430-gate → 41 and 430; undefined for any other branch. */
export function driveIssue(head: string): number | undefined {
  const m = /^drive\/([1-9]\d*)(?:-[\w.-]+)?$/.exec(head);
  return m ? Number(m[1]) : undefined;
}

/** Labels, on an issue or its PR, that leave it to the operator or a strong-model review. */
export const WAITING_LABELS: readonly string[] = [
  'needs-operator',
  'needs-review',
  'external',
];

/** A PR's CI, from its status-check rollup: green only when every check finished and passed. */
export function ciState(
  rollup: readonly Check[],
): 'green' | 'red' | 'pending' | 'none' {
  if (rollup.length === 0) return 'none';
  const outcome = (c: Check) => (c.conclusion ?? c.state ?? '').toUpperCase();
  if (
    rollup.some(
      (c) =>
        (c.status !== undefined &&
          c.status !== null &&
          c.status !== 'COMPLETED') ||
        outcome(c) === 'PENDING',
    )
  )
    return 'pending';
  return rollup.every((c) =>
    ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(outcome(c)),
  )
    ? 'green'
    : 'red';
}

/** Whether a review-check FLAG holds the PR: everything but a "Spec adaptations" note and CI (judged by the rollup). */
export function holds(f: Finding): boolean {
  return (
    !f.ok &&
    !f.what.startsWith('message has "Spec adaptations:"') &&
    !/^(CI |no CI run)/.test(f.what)
  );
}

/** Merge or hold, and why. */
export function verdict(
  ci: string,
  mergeable: string,
  holding: readonly Finding[],
): { merge: boolean; why: string } {
  if (ci !== 'green') return { merge: false, why: `CI is ${ci}` };
  if (mergeable !== 'MERGEABLE')
    return {
      merge: false,
      why:
        mergeable === 'CONFLICTING'
          ? 'conflicts with main'
          : 'waiting for mergeability',
    };
  if (holding.length > 0)
    return {
      merge: false,
      why: `${String(holding.length)} flag(s) from review-check`,
    };
  return { merge: true, why: 'green, and matches its brief' };
}

/** The same for a driver's PR, by its and its issue's labels: it has no brief, so its CI is the check. */
export function driveVerdict(
  ci: string,
  mergeable: string,
  isDraft: boolean,
  labels: readonly string[],
): { merge: boolean; why: string } {
  if (isDraft) return { merge: false, why: "it's a draft" };
  const waits = labels.filter((l) => WAITING_LABELS.includes(l));
  if (waits.length > 0)
    return { merge: false, why: `labeled ${waits.join(', ')}` };
  if (ci !== 'green') return { merge: false, why: `CI is ${ci}` };
  if (mergeable !== 'MERGEABLE')
    return {
      merge: false,
      why:
        mergeable === 'CONFLICTING'
          ? 'conflicts with main'
          : 'waiting for mergeability',
    };
  return { merge: true, why: 'green' };
}

interface Pr {
  number: number;
  title: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  labels: { name: string }[];
  statusCheckRollup: Check[];
}

const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

/** Builds on origin/main since the last review commit (its Reviewed-through: trailer), and that commit. */
function sinceReview(): { builds: number; last: string } {
  const last = run('git', [
    'log',
    '-1',
    '--format=%H',
    '--grep=^Reviewed-through:',
    'origin/main',
  ]);
  const range = last ? `${last}..origin/main` : 'origin/main';
  return {
    builds: countBuilds(run('git', ['log', '-z', '--format=%ae%n%B', range])),
    last,
  };
}

/** Merges the PR if its verdict says so, and returns the line that reports it, and whether it landed. */
function land(
  pr: Pr,
  v: { merge: boolean; why: string },
  dryRun: boolean,
): { landed: boolean; line: string } {
  const name = `PR #${String(pr.number)} (${pr.headRefName})`;
  if (!v.merge || dryRun)
    return {
      landed: false,
      line: `${v.merge ? 'WOULD MERGE' : 'HOLD'}  ${name} ${pr.title}: ${v.why}`,
    };
  try {
    run('gh', mergeArgs(pr));
    return { landed: true, line: `MERGE  ${name} ${pr.title}: ${v.why}` };
  } catch (error) {
    const why = String(error).split('\n')[0] ?? '';
    return {
      landed: false,
      line: `HOLD  ${name}: the merge failed, likely a conflict with an earlier merge: ${why}`,
    };
  }
}

function main(): number {
  const dryRun = process.argv.includes('--dry-run');
  run('git', ['fetch', '-q', '--no-write-fetch-head', 'origin']);
  if (process.argv.includes('--review-due')) {
    const { builds, last } = sinceReview();
    const due = reviewDue(builds, last);
    if (due) process.stdout.write(`${due}\n`);
    return 0;
  }
  const listed = (
    JSON.parse(
      run('gh', [
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '100',
        '--json',
        'number,title,baseRefName,headRefName,headRefOid,mergeable,isDraft,isCrossRepository,labels,statusCheckRollup',
      ]),
    ) as Pr[]
  )
    // A fork can name its branch pi/<n> too.
    .filter((p) => !p.isCrossRepository && p.baseRefName === 'main')
    .sort((a, b) => a.number - b.number);
  const prs = listed.filter((p) => branchIssue(p.headRefName) !== undefined);
  if (prs.length === 0) process.stdout.write('No open agent PRs (pi/<n>).\n');

  for (const pr of prs) {
    const issue = branchIssue(pr.headRefName) ?? 0;
    if (pr.isDraft || pr.mergeable !== 'MERGEABLE') {
      process.stdout.write(
        `HOLD  PR #${String(pr.number)}: ${pr.isDraft ? 'draft' : pr.mergeable}\n`,
      );
      continue;
    }
    const findings = checkCommit(issue, pr.headRefOid, { preMerge: true });
    const holding =
      findings === undefined
        ? [{ ok: false, what: `#${String(issue)} has no Agent brief` }]
        : findings.filter(holds);
    const notes = (findings ?? []).filter(
      (f) => !f.ok && !holds(f) && !/^(CI |no CI run)/.test(f.what),
    );
    const v = verdict(ciState(pr.statusCheckRollup), pr.mergeable, holding);
    const { landed, line: report } = land(pr, v, dryRun);
    let line = report;
    if (landed) {
      try {
        run('pwsh', [
          'scripts/agent-queue.ps1',
          '-Issue',
          String(issue),
          '-SetStatus',
          'Done',
        ]);
      } catch {
        line += ' (merged; set its Status to Done by hand)';
      }
    }
    process.stdout.write(`${line}\n`);
    for (const f of [...holding, ...notes])
      process.stdout.write(
        `      ${holds(f) ? 'FLAG' : 'NOTE'}  ${f.what.split('\n')[0] ?? ''}\n`,
      );
  }

  for (const pr of process.argv.includes('--drive-prs') ? listed : []) {
    const issue = driveIssue(pr.headRefName);
    if (issue === undefined) continue;
    const labels = run('gh', [
      'issue',
      'view',
      String(issue),
      '--json',
      'labels',
      '--jq',
      '.labels[].name',
    ]).split('\n');
    const all = [...labels, ...pr.labels.map((l) => l.name)];
    const v = driveVerdict(
      ciState(pr.statusCheckRollup),
      pr.mergeable,
      pr.isDraft,
      all,
    );
    // Its "Closes #…" lines close its issues, and the Project sets those Done.
    process.stdout.write(`${land(pr, v, dryRun).line}\n`);
  }

  // The review cadence. In the container, scripts/drive.sh starts the review itself.
  run('git', ['fetch', '-q', '--no-write-fetch-head', 'origin']);
  const { builds, last } = sinceReview();
  process.stdout.write(
    `\n${String(builds)} build(s) by Pi or the driver on main since the last review${last ? ` (${last.slice(0, 7)})` : ''}.` +
      (reviewDue(builds, last)
        ? ` Time for a batch review: in Claude Code, "review the builds since ${last ? last.slice(0, 7) : 'the start'}".\n`
        : ` The next batch review is due at ${String(REVIEW_EVERY)}.\n`),
  );
  return 0;
}

if (import.meta.main) process.exitCode = main();
