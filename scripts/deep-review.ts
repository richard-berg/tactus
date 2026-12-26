// The deep-review queue (ADR-020, "Deep reviews"). The driver merges every green PR, so the changes ADR-021 wants a
// person to look at are looked at after they land. A merged PR joins the queue when it changes a CODEOWNERS path, or
// it or its issue is labeled `sensitive-data`. Its label says where it stands:
//   deep-review         waits for a strong-model review (.claude/skills/review-builds, "Deep reviews")
//   operator-interview  reviewed; waits for the operator (.claude/skills/deep-review)
//   deep-reviewed       done
// Membership comes from git history, not from whoever merged, so no merge can skip it, by hand or by the driver.
//   pnpm deep-review              adds what has merged since, then lists the queue
//   pnpm deep-review --due <n>    adds what has merged since, then prints the PRs that wait for a strong model
//                                 (`#12 #15`) if there are at least n; scripts/drive.sh reads it
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const STAGES = [
  'deep-review',
  'operator-interview',
  'deep-reviewed',
] as const;
export type Stage = (typeof STAGES)[number];

/** The label that puts an issue's PR in the queue whatever it changes (ADR-017). */
const SENSITIVE_LABEL = 'sensitive-data';

/** The CODEOWNERS paths, without their leading slash. Throws on a pattern it can't match, so none is skipped. */
export function ownedPaths(codeowners: string): string[] {
  return codeowners.split(/\r?\n/).flatMap((line) => {
    const pattern = line.replace(/#.*/, '').trim().split(/\s+/)[0] ?? '';
    if (pattern === '') return [];
    if (!/^\/[^*?[\]!]+$/.test(pattern))
      throw new Error(
        `CODEOWNERS pattern "${pattern}": scripts/deep-review.ts only reads /path and /folder/`,
      );
    return [pattern.slice(1)];
  });
}

export interface Commit {
  sha: string;
  subject: string;
  paths: string[];
}

/** Commits from `git log --format=%x00%H%x09%s --name-only`. */
export function parseLog(log: string): Commit[] {
  return log
    .split('\0')
    .filter((entry) => entry.trim() !== '')
    .map((entry) => {
      const [head = '', ...paths] = entry.split('\n');
      const tab = head.indexOf('\t');
      return {
        sha: head.slice(0, tab),
        subject: head.slice(tab + 1),
        paths: paths.filter((p) => p !== ''),
      };
    });
}

export interface MergedPr {
  number: number;
  title: string;
  mergeCommit: { oid: string } | null;
  labels: { name: string }[];
  closingIssuesReferences: { number: number }[];
}

export interface Entry {
  /** Undefined for a commit pushed straight to main. */
  pr: number | undefined;
  sha: string;
  title: string;
  /** Undefined until it's added to the queue. */
  stage: Stage | undefined;
  /** What puts it in the queue: owned paths, and sensitive issues. */
  why: string[];
}

/** Every landed change that belongs in the queue, oldest first, with where it stands. */
export function entries(
  commits: readonly Commit[],
  prs: readonly MergedPr[],
  owned: readonly string[],
  sensitiveIssues: ReadonlySet<number>,
): Entry[] {
  const bySha = new Map(prs.map((pr) => [pr.mergeCommit?.oid, pr]));
  return commits.flatMap((commit) => {
    const pr = bySha.get(commit.sha);
    const labels = pr?.labels.map((l) => l.name) ?? [];
    // A PR says which issue it's for in its title too, "(#41)", in case its body forgot "Closes".
    const issues = [
      ...(pr?.closingIssuesReferences.map((i) => i.number) ?? []),
      ...[...commit.subject.matchAll(/\(#(\d+)\)/g)].map((m) => Number(m[1])),
    ];
    const why = [
      ...owned.filter((o) =>
        commit.paths.some((p) => (o.endsWith('/') ? p.startsWith(o) : p === o)),
      ),
      ...[...new Set(issues)]
        .filter((n) => sensitiveIssues.has(n))
        .map((n) => `#${String(n)} is ${SENSITIVE_LABEL}`),
      ...(labels.includes(SENSITIVE_LABEL) ? [`it's ${SENSITIVE_LABEL}`] : []),
    ];
    // A label put on by hand counts too: anyone may ask for a deep review.
    const stage = STAGES.findLast((s) => labels.includes(s));
    if (why.length === 0 && stage === undefined) return [];
    return [
      {
        pr: pr?.number,
        sha: commit.sha,
        title: pr?.title ?? commit.subject,
        stage,
        why,
      },
    ];
  });
}

/** The queue for people: each stage that waits, then what has no PR to label. */
export function report(all: readonly Entry[]): string {
  const line = (e: Entry) =>
    `  ${e.pr === undefined ? e.sha.slice(0, 7) : `PR #${String(e.pr)}`}  ${e.title}\n        ${e.why.join(', ') || 'added by hand'}`;
  const section = (title: string, some: readonly Entry[]) =>
    some.length === 0 ? [] : [`${title}:`, ...some.map(line), ''];
  const waiting = all.filter((e) => e.stage !== 'deep-reviewed');
  if (waiting.length === 0) return 'The deep-review queue is empty.';
  const tracked = waiting.filter((e) => e.pr !== undefined);
  return [
    ...section(
      'Waiting for a strong model (deep-review)',
      tracked.filter((e) => e.stage !== 'operator-interview'),
    ),
    ...section(
      'Waiting for you: /deep-review in Claude Code (operator-interview)',
      tracked.filter((e) => e.stage === 'operator-interview'),
    ),
    ...section(
      'Pushed to main without a PR, so nothing tracks them',
      waiting.filter((e) => e.pr === undefined),
    ),
  ]
    .join('\n')
    .trimEnd();
}

const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

/** Reads the queue, adding the PRs that merged since it was last read. */
function sync(): Entry[] {
  run('git', ['fetch', '-q', '--no-write-fetch-head', 'origin']);
  // The queue starts after the commit that added this script.
  const start = run('git', [
    'log',
    '--diff-filter=A',
    '--format=%H',
    'origin/main',
    '--',
    'scripts/deep-review.ts',
  ])
    .split('\n')
    .at(-1);
  if (!start) return [];
  const log = run('git', [
    '-c',
    'core.quotePath=false',
    'log',
    '--first-parent',
    '--reverse',
    // Both ends of a rename, and what a merge commit brought in.
    '--no-renames',
    '--diff-merges=first-parent',
    '--format=%x00%H%x09%s',
    '--name-only',
    `${start}..origin/main`,
  ]);
  const prs = JSON.parse(
    run('gh', [
      ...['pr', 'list', '--state', 'merged', '--base', 'main'],
      ...['--limit', '1000', '--json'],
      'number,title,mergeCommit,labels,closingIssuesReferences',
    ]),
  ) as MergedPr[];
  const sensitive = JSON.parse(
    run('gh', [
      ...['issue', 'list', '--state', 'all', '--label', SENSITIVE_LABEL],
      ...['--limit', '1000', '--json', 'number'],
    ]),
  ) as { number: number }[];
  const all = entries(
    parseLog(log),
    prs,
    ownedPaths(readFileSync('.github/CODEOWNERS', 'utf8')),
    new Set(sensitive.map((i) => i.number)),
  );
  for (const e of all) {
    if (e.pr === undefined || e.stage !== undefined) continue;
    run('gh', ['pr', 'edit', String(e.pr), '--add-label', STAGES[0]]);
    e.stage = STAGES[0];
  }
  return all;
}

function main(args: readonly string[]): number {
  if (args.length === 0) {
    process.stdout.write(`${report(sync())}\n`);
    return 0;
  }
  const min = args[1] ?? '';
  if (args.length !== 2 || args[0] !== '--due' || !/^[1-9]\d*$/.test(min)) {
    process.stderr.write('usage: pnpm deep-review [--due <at least n>]\n');
    return 2;
  }
  const due = sync().filter((e) => e.stage === 'deep-review');
  if (due.length >= Number(min))
    process.stdout.write(`${due.map((e) => `#${String(e.pr)}`).join(' ')}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
