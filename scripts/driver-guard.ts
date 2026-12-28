// The driver's guard (ADR-020, "The driver"): the shared rules for both driver harnesses. Claude Code loads it as a
// PreToolUse hook (.claude/driver-settings.json); Pi's guard (.pi/extensions/guard) imports it in driver mode.
// The driver may push its own branches and merge green PRs; these it may never do. A Pi driver also may not change its
// own controls and the rest of the harness, or security-sensitive code, nor specs/ and issue briefs unless
// --allow-pi-specs was passed (scripts/drive.sh). Reading a command's text can't catch every way to write a file, so
// that is only an early answer: the Pi guard also checks what a branch changes when it's pushed.
// Only a review session (TACTUS_DRIVER=review) may take a PR out of the deep-review queue's first stage, and only the
// operator may finish it (scripts/deep-review.ts).
// The container's GitHub token is the operator's general one (.devcontainer/README.md), so the rules also keep the
// driver inside this repo.

import { posix } from 'node:path';
import {
  SENSITIVE_PATHS,
  HARNESS_PATHS,
  SHARED_REFUSED,
} from '../.pi/extensions/guard/rules.ts';

const REPO = 'tactus-project/tactus';

/** Never allowed for the driver: [pattern, why]. */
const REFUSED: readonly [RegExp, string][] = [
  [
    /\bgh\s+pr\s+merge\b(?![^\n;&|]*--match-head-commit\s+[0-9a-f]{40}\b)/,
    'merge only the verified GitHub head',
  ],
  [
    /\bgit\s+push\b[^\n]*(--force|\s-f\b|\s\+\S|--mirror|--delete|\s-d\b)/,
    'force-push and remote deletes rewrite shared history',
  ],
  [
    // Exactly one plain branch name after origin: a second refspec, or HEAD, could be main.
    /\bgit\s+push\b(?![^\n|;&]*\sorigin\s+(?!(?:refs\/heads\/)?(?:main|master|HEAD)(?=\s|$|;|&|\|))(?!-)[\w./-]+(?:\s+(?:-[\w-]+|\d*>&\d))*\s*(?:$|[\n;&|]))/,
    'push only a branch of your own by name (`git push -u origin drive/<n>`), never main: work lands through a PR',
  ],
  [/--no-verify\b/, 'hooks and checks are never skipped'],
  [
    /\bgit\s+(add\s+(-A\b|--all\b|-u\b|--update\b|\.(?=\s|$|;|&))|commit\s+[^\n]*?(?<=\s)-[a-zA-Z]*a)/,
    'commit with explicit paths, never everything',
  ],
  [
    /\bgh\s+(secret|variable|ssh-key|gpg-key|auth\s+(token|login|logout|refresh|switch|setup-git)|repo\s+(delete|edit|rename|archive|create|fork)|release\s+delete|issue\s+(delete|transfer))\b/,
    'operator-only GitHub action',
  ],
  [
    /\bgh\s+api\b[^\n]*(-X|--method)\s*(DELETE|PUT|PATCH)\b/,
    'write calls to the GitHub API are operator-only, except POST',
  ],
  [
    /\bgh\s+api\b[^\n]*\b(admin|collaborators|hooks|keys|rulesets|merges|actions\/secrets|branches\/[^\s]+\/protection)\b/,
    "repository settings and merges through the API are the operator's",
  ],
  // honest-onions #156: `gh pr checks --watch 2>&1 | tail -5; gh pr merge` merged #212 and #213 with CI red. The `;` ran the merge
  // whatever CI said, and the tail cut the failing check, which gh lists first.
  [
    /(?:;|\|\|?|\n|(?<!^\s*cd\s+[^\s;&|]+\s*)&&)\s*gh\s+pr\s+merge\b/,
    "run `gh pr merge` as a command on its own, after you've read every line of `gh pr checks <n> --watch`: merge only when all pass",
  ],
  [
    /\bgh\s+pr\s+checks\b(?:[^\n;|&]|&(?!&))*\|/,
    'read `gh pr checks` whole: a failing check is listed first, so a pipe can hide it',
  ],
  [
    /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(\/|~|\$HOME)(\s|$|\/\s|\/\*)/,
    'never delete the root or the home directory',
  ],
  ...SHARED_REFUSED,
];

/** A command that changes labels: on a PR or issue, through the API, or the labels themselves. */
const LABELS =
  /\bgh\s+(?:(?:pr|issue)\s+edit|api|label\s+(?:edit|delete))\b[^\n]*/g;

/** Why a driver session may not make this label change, or undefined when it may. */
function lockedLabel(
  command: string,
  options: DriverOptions,
): string | undefined {
  for (const [change] of command.matchAll(LABELS)) {
    if (/\bdeep-reviewed\b/.test(change))
      return 'only the operator finishes a deep review (/deep-review)';
    if (
      options.reviewer !== true &&
      /\boperator-interview\b|--remove-label[\s=]+\S*\bdeep-review\b/.test(
        change,
      )
    )
      return 'only a strong-model review session passes a deep review on to the operator';
  }
  return undefined;
}

/** `--repo` / `-R` naming another repository. */
const OTHER_REPO = /\bgh\b[^\n]*\s(?:--repo|-R)[\s=]+(\S+)/g;

export type Verdict = { action: 'allow' } | { action: 'block'; reason: string };

export interface DriverOptions {
  /** Which harness is driving; a Pi driver has the extra spec/brief restriction unless allowed. */
  harness?: 'claude' | 'pi';
  /** A strong-model review session, which may move a PR from `deep-review` to `operator-interview`. */
  reviewer?: boolean;
  /** --allow-pi-specs: let a Pi driver write specs/ and issue briefs like the Claude driver. */
  allowPiSpecs?: boolean;
  /** The checkout's absolute path, with forward slashes, so absolute paths into it are recognized. */
  root?: string;
}

/** Why a Pi driver may not change this repo-relative path, or undefined when it may. */
export function lockedForPi(
  path: string,
  options: DriverOptions,
): string | undefined {
  const under = (dir: string) =>
    dir.endsWith('/') ? `${path}/`.startsWith(dir) : path === dir;
  if (HARNESS_PATHS.some(under))
    return "the harness, its own guard included, is not a Pi driver's to change";
  if (SENSITIVE_PATHS.some(under))
    return 'security-sensitive code is for Claude or the operator';
  if (options.allowPiSpecs !== true && under('specs/'))
    return 'a Pi driver keeps specs/ and briefs read-only unless --allow-pi-specs is passed';
  return undefined;
}

/**
 * The locked paths a branch changes, from `git diff --name-status -M100%`. A provided test moved out of specs/ unchanged
 * (R100) is how a build uses it (AGENTS.md), so only its new place counts.
 */
export function lockedChanges(
  nameStatus: string,
  options: DriverOptions,
): { path: string; why: string }[] {
  return nameStatus.split('\n').flatMap((line) => {
    const [status = '', from = '', to] = line.split('\t');
    const touched =
      to === undefined ? [from] : from.startsWith('specs/') ? [to] : [from, to];
    return touched.flatMap((path) => {
      const why = status === '' ? undefined : lockedForPi(path, options);
      return why === undefined ? [] : [{ path, why }];
    });
  });
}

/** A heredoc: its body is text, not shell, but the rest of its first line (`cat <<EOF > file`) is a command. */
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?\s*\2(?=\n|$)/g;
/** A separator, a redirect, or a word with its quotes. */
const TOKEN =
  /(\n|&&|\|\|?|;|&(?!>)|[()])|((?:\d+|&)?>>?(?:&[\d-]|\|)?)|((?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^\s'"\\;&|<>()])+)/g;

/** The simple commands in a shell command: their words without quotes or leading assignments, and what they redirect to. */
function simpleCommands(
  command: string,
): { words: string[]; redirects: string[] }[] {
  const all: { words: string[]; redirects: string[] }[] = [];
  let now = { words: [] as string[], redirects: [] as string[] };
  let redirecting = false;
  for (const [, separator, redirect, word] of command
    .replace(HEREDOC, '$3')
    .matchAll(TOKEN)) {
    if (separator !== undefined) {
      all.push(now);
      now = { words: [], redirects: [] };
      redirecting = false;
    } else if (redirect !== undefined) {
      redirecting = !/&[\d-]$/.test(redirect);
    } else if (word !== undefined) {
      const bare = word.replace(/'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"/g, '$1$2');
      if (redirecting) now.redirects.push(bare);
      else if (now.words.length > 0 || !/^\w+=/.test(bare))
        now.words.push(bare);
      redirecting = false;
    }
  }
  return [...all, now].filter(
    (c) => c.words.length > 0 || c.redirects.length > 0,
  );
}

/** The paths a shell command plainly writes. It misses the unplain ones (a script, `git apply`): see checkPush. */
function writes(command: string): string[] {
  return simpleCommands(command).flatMap(({ words, redirects }) => {
    const git = words[0] === 'git';
    const [name = '', ...args] = git ? words.slice(1) : words;
    const paths = args.filter((a) => !a.startsWith('-'));
    const inPlace = args.some(
      (a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'),
    );
    const written = (): string[] => {
      if (words.includes('prettier'))
        return words.some((w) => w === '--write' || w === '-w') ? words : [];
      if (name === 'mv')
        return paths.filter(
          (p, i) => i === paths.length - 1 || !/^(?:\.\/)?specs\//.test(p),
        );
      if (name === 'rm') return paths;
      if (git && name === 'restore') return paths;
      if (git && name === 'checkout')
        return args.includes('--')
          ? args.slice(args.indexOf('--') + 1)
          : paths.slice(1);
      if (git) return [];
      if (
        ['tee', 'truncate', 'touch', 'patch', 'unlink', 'rmdir'].includes(name)
      )
        return paths;
      if (name === 'sed' || name === 'perl') return inPlace ? paths : [];
      return ['cp', 'ln', 'install', 'rsync'].includes(name)
        ? paths.slice(-1)
        : [];
    };
    return [...redirects, ...written()];
  });
}

/** Whether one simple command rewrites an issue's body, where its brief is. */
function editsBrief(words: readonly string[]): boolean {
  if (words[0] !== 'gh') return false;
  if (words[1] === 'issue' && words[2] === 'edit')
    return words.some((w) => /^(?:--body(?:-file)?(?:=|$)|-[bF])/.test(w));
  if (words[1] !== 'api') return false;
  const fields = words.some((w) =>
    /^(?:-[fFX]|--(?:field|raw-field|input|method)(?:=|$))/.test(w),
  );
  if (words.includes('graphql'))
    return words.some(
      (w) => /\bupdateIssue\b|^query=@/.test(w) || /^--input(?:=|$)/.test(w),
    );
  return fields && words.some((w) => /(?:^|\/)issues\/\d+$/.test(w));
}

/** The branch a command pushes, by the name `git push` gives it, or undefined when it doesn't push. */
export function pushedRef(command: string): string | undefined {
  const push = simpleCommands(plain(command)).find(
    (c) => c.words[0] === 'git' && c.words[1] === 'push',
  );
  return push?.words.filter((w) => !w.startsWith('-')).at(-1);
}

/** The command with its line continuations joined, and `git -C <dir>` and `git -c <setting>` as plain `git`. */
function plain(command: string): string {
  return command
    .replace(/\\\r?\n/g, ' ')
    .replace(/\bgit(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))+/g, 'git');
}

/** What only a Pi driver is refused. */
function decidePi(command: string, options: DriverOptions): Verdict {
  const block = (reason: string): Verdict => ({ action: 'block', reason });
  const commands = simpleCommands(command);
  if (/\bTACTUS_ALLOW_PI_SPECS\s*=/.test(command))
    return block(
      'Refused setting TACTUS_ALLOW_PI_SPECS: only the operator passes --allow-pi-specs.',
    );
  if (
    options.allowPiSpecs !== true &&
    commands.some((c) => editsBrief(c.words))
  )
    return block(
      "Refused editing an issue's body: a Pi driver keeps specs/ and briefs read-only unless --allow-pi-specs is passed.",
    );
  // The Pi guard reads what the branch changes before the command runs, so a commit made in it would go unseen.
  if (
    pushedRef(command) !== undefined &&
    commands.some((c) => c.words[0] !== 'cd' && c.words[1] !== 'push')
  )
    return block(
      'Refused `git push` with other commands: commit first, then run the push as a command on its own.',
    );
  for (const written of writes(command)) {
    const local =
      options.root !== undefined && written.startsWith(`${options.root}/`);
    const path = posix.normalize(
      local ? written.slice((options.root ?? '').length + 1) : written,
    );
    const why = lockedForPi(path, options);
    if (why !== undefined) return block(`Refused writing ${path}: ${why}.`);
  }
  return { action: 'allow' };
}

/** Decides one Bash command for the driver. */
export function decide(raw: string, options: DriverOptions = {}): Verdict {
  const command = plain(raw);
  for (const [pattern, why] of REFUSED) {
    const match = pattern.exec(command)?.[0];
    if (match !== undefined)
      return {
        action: 'block',
        reason: `Refused \`${match.trim()}\`: ${why}.`,
      };
  }
  const label = lockedLabel(command, options);
  if (label !== undefined)
    return { action: 'block', reason: `Refused the label change: ${label}.` };
  for (const m of command.matchAll(OTHER_REPO)) {
    const repo = (m[1] ?? '').replace(/^["']|["']$/g, '');
    if (repo !== REPO)
      return {
        action: 'block',
        reason: `Refused \`--repo ${repo}\`: the driver works in ${REPO} only.`,
      };
  }
  // A REST endpoint can select a repository without --repo.
  for (const { words } of simpleCommands(command)) {
    if (words[0] !== 'gh' || words[1] !== 'api') continue;
    for (const word of words.slice(2)) {
      const repo = /^\/?repos\/([\w.-]+\/[\w.-]+)(?:[/?]|$)/.exec(word)?.[1];
      if (repo !== undefined && repo !== REPO)
        return {
          action: 'block',
          reason: `Refused API access to ${repo}: the driver works in ${REPO} only.`,
        };
    }
  }
  return options.harness === 'pi'
    ? decidePi(command, options)
    : { action: 'allow' };
}

/** The hook: reads Claude Code's PreToolUse JSON on stdin; exit 2 blocks the call and shows the reason to the model. */
function main(): void {
  const role = process.env['TACTUS_DRIVER'];
  if (role !== '1' && role !== 'review') return;
  const chunks: Buffer[] = [];
  process.stdin.on('data', (c: Buffer) => chunks.push(c));
  process.stdin.on('end', () => {
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const command =
      typeof input === 'object' && input !== null && 'tool_input' in input
        ? (input.tool_input as { command?: unknown }).command
        : undefined;
    if (typeof command !== 'string') return;
    const v = decide(command, { reviewer: role === 'review' });
    if (v.action === 'block') {
      process.stderr.write(
        `${v.reason} Nothing in this command ran. If the work truly needs it, file it for the operator (label needs-operator) and move on.\n`,
      );
      process.exitCode = 2;
    }
  });
}

if (import.meta.main) main();
