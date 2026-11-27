// The one validation command for agents (AGENTS.md). It formats changed files, then runs the CI checks
// on the packages that changed since the base and their dependents, and prints only what failed, trimmed.
//   pnpm verify          changed packages vs origin/main (uncommitted and untracked files included)
//   pnpm verify --all    every package: exactly what CI runs. Use it before pushing.
import { spawnSync } from 'node:child_process';

const BASE = process.env['VERIFY_BASE'] ?? 'origin/main';
const KEEP = 60; // lines kept from each end of a failing step's output

export function trim(output: string, keep = KEEP): string {
  const lines = output.trimEnd().split(/\r?\n/);
  if (lines.length <= keep * 2) return lines.join('\n');
  const cut = lines.length - keep * 2;
  return [
    ...lines.slice(0, keep),
    `… ${String(cut)} lines cut; rerun the step shown above to see them …`,
    ...lines.slice(-keep),
  ].join('\n');
}

function run(command: string): { ok: boolean; output: string } {
  const result = spawnSync(command, {
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    output: `${result.stdout}${result.stderr}`,
  };
}

function changedFiles(): string[] {
  const tracked = run(`git diff --name-only --diff-filter=ACMR ${BASE}`);
  const untracked = run('git ls-files --others --exclude-standard');
  return [...new Set(`${tracked.output}\n${untracked.output}`.split(/\r?\n/))]
    .map((file) => file.trim())
    .filter(Boolean);
}

if (import.meta.main) {
  const all = process.argv.includes('--all');
  const filter = all ? '' : ` --filter=...[${BASE}]`;
  const turbo = `pnpm exec turbo run --output-logs=errors-only --continue${filter}`;

  const files = changedFiles();
  if (files.length > 0) {
    // Formatting is never worth a failed check: fix it first. Quoted for paths with spaces.
    const list = files.map((file) => `"${file}"`).join(' ');
    run(`pnpm exec prettier --write --ignore-unknown --log-level warn ${list}`);
  }

  const steps: [name: string, command: string][] = [
    ['landed migrations unchanged', `node scripts/check-migrations.ts ${BASE}`],
    ['typecheck', `${turbo} typecheck && pnpm exec tsc --noEmit`],
    [
      'lint',
      `${turbo} lint && pnpm exec eslint --max-warnings 0 *.js *.ts scripts && pnpm run lint:hard-rules`,
    ],
    [
      'test',
      `${turbo} test -- --reporter=dot && pnpm exec vitest run --dir scripts --reporter=dot`,
    ],
    ['format', 'pnpm exec prettier --check --log-level warn .'],
  ];

  let failed = 0;
  if (!run('docker info').ok) {
    // Without a container engine, Testcontainers' global setup fails and Vitest prints noise that looks
    // like broken tests. Say what's actually wrong so nobody "fixes" passing tests.
    console.log(
      'FAIL  docker\n  Docker isn’t running, so the database tests can’t run. This is the environment, not your code:\n  start Docker (or ask the operator), then run pnpm verify again. Don’t change tests to work around it.\n',
    );
    failed += 1;
    steps.splice(
      steps.findIndex(([name]) => name === 'test'),
      1,
    );
  }
  for (const [name, command] of steps) {
    const { ok, output } = run(command);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) {
      failed += 1;
      console.log(`  $ ${command}\n${trim(output)}\n`);
    }
  }
  console.log(
    failed === 0
      ? `verify: all checks passed (${all ? 'every package' : `changed since ${BASE}`}).`
      : `verify: ${String(failed)} check(s) failed. Fix the first failure, then run pnpm verify again.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}
