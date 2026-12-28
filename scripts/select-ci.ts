// Run the base revision's copy in a separate job before any PR code. Only fixed strings go to Actions.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const prose = [
  /^(?:README|AGENTS)\.md$/,
  /^docs\/(?:[\w-]+\/)*[\w -]+\.md$/,
  /^\.agents\/skills\/[\w-]+\/SKILL\.md$/,
  /^\.github\/pull_request_template\.md$/,
  /^(?:\.devcontainer|deploy\/compose|infra|(?:apps|packages)\/[\w-]+)\/README\.md$/,
  /^tooling\/eslint-plugin-tactus\/docs\/rules\/[\w-]+\.md$/,
];

// Keep all static checks for standalone test specs and local tooling. A new script, even
// under scripts/, might be called by the image build, a security gate or a privileged job.
const tooling = [
  /^specs\/\d+\/[\w-]+\.test\.tsx?$/,
  /^scripts\/(?:verify(?:\.test)?\.ts|setup-project\.ps1|frontmatter\.test\.ts)$/,
];

export function classify(paths: string[]): 'full' | 'prose' | 'tooling' {
  if (paths.length === 0) return 'full';
  let mode: 'prose' | 'tooling' = 'prose';
  for (const path of paths) {
    if (prose.some((pattern) => pattern.test(path))) continue;
    if (!tooling.some((pattern) => pattern.test(path))) return 'full';
    mode = 'tooling';
  }
  return mode;
}

function changedPaths(
  cwd: string,
  ...revisions: string[]
): string[] | undefined {
  // NUL delimiters preserve all filename bytes. Turn renames into delete + add, so
  // moving code into the docs tree still selects application tests and vice versa.
  let diff: string;
  try {
    diff = execFileSync(
      'git',
      [
        'diff',
        '--raw',
        '-z',
        '--no-abbrev',
        '--no-renames',
        '--no-ext-diff',
        '--ignore-submodules=none',
        ...revisions,
        '--',
      ],
      {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 32 * 1024 * 1024,
      },
    );
  } catch {
    // Missing history, ambiguous merge base, or even more data than we can buffer.
    return undefined;
  }
  const fields = diff.split('\0');
  if (fields.pop() !== '' || fields.length % 2 !== 0) return undefined;
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    // Only ordinary files. In particular, a symlink named README.md is not prose.
    if (
      !/^:(?:100644|000000) (?:100644|000000) [a-f0-9]{40} [a-f0-9]{40} [ADM]$/.test(
        fields[i] ?? '',
      )
    )
      return undefined;
    paths.push(fields[i + 1] ?? '');
  }
  return paths;
}

// The package jobs use Turbo's --affected against BASE and the tested merge.
// Only opt in for source files in existing workspaces, with no other inputs
// (including manifests, migrations, tooling or shared configuration) changing.
function sourceOnly(
  cwd: string,
  base: string,
  merge: string,
  pr: string[],
  candidate: string[],
) {
  const roots = new Set<string>();
  const changed = new Set(candidate);
  if (!pr.every((path) => changed.has(path))) return false;
  for (const path of changed) {
    const root =
      /^((?:apps|packages)\/[a-z0-9-]+)\/src\/(?:[\w-]+\/)*[\w.-]+\.(?:tsx?|css)$/.exec(
        path,
      )?.[1];
    if (!root) return false;
    roots.add(root);
  }
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'false')
      return false;
    git('merge-base', '--is-ancestor', base, merge);
    for (const root of roots)
      git('cat-file', '-e', `${base}:${root}/package.json`);
    return true;
  } catch {
    return false;
  }
}

export function selectCi(
  cwd: string,
  base: string,
  head: string,
  merge: string,
) {
  if (![base, head, merge].every((sha) => /^[0-9a-f]{40}$/.test(sha)))
    return undefined;
  // Cover both the author's complete PR diff and the actual merge commit under test.
  const pr = changedPaths(cwd, '--merge-base', base, head);
  const candidate = changedPaths(cwd, base, merge);
  if (!pr?.length || !candidate?.length) return undefined;
  if (sourceOnly(cwd, base, merge, pr, candidate)) return 'affected';
  return classify([...pr, ...candidate]);
}

if (import.meta.main) {
  const env = process.env;
  const mode = selectCi(
    process.cwd(),
    env['BASE'] ?? '',
    env['PR_HEAD'] ?? '',
    env['GITHUB_SHA'] ?? '',
  );
  const reason = {
    affected:
      'Run all CI jobs. Turbo selects changed workspaces and their dependents for typecheck, lint and each test shard.',
    full: 'A change outside the allowlists requires all CI jobs.',
    unavailable: 'Incomplete, empty or unsupported diff. Running all CI jobs.',
    prose:
      'Only known Markdown changed. Skip static checks (Prettier ignores Markdown), package tests, browsers, Compose and image.',
    tooling:
      'Only known specs, local tools or Markdown changed. Keep typecheck, lint, format and the commands structure test. Skip other package tests, browsers, Compose and image.',
  }[mode ?? 'unavailable'];
  appendFileSync(
    env['GITHUB_STEP_SUMMARY'] ?? '',
    `### CI selection\n\n${reason}\n\nScript tests, action pins, migration checks, infra and code scanning still run.\n`,
  );
  // Retain the full job set and its required shard gate. Missing or old selectors
  // never supply the extra opt-in, so all packages run by default.
  appendFileSync(
    env['GITHUB_OUTPUT'] ?? '',
    mode === 'affected'
      ? 'mode=full\naffected=true\n'
      : `mode=${mode ?? 'full'}\n`,
  );
}
