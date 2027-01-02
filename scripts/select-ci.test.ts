import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { parseDocument } from 'yaml';
import { classify, selectCi } from './select-ci.ts';

const markdown = [
  'README.md',
  'AGENTS.md',
  'docs/technical-design.md',
  'docs/decisions/an interview.md',
  '.devcontainer/README.md',
  '.agents/skills/tactus-command/SKILL.md',
  '.github/pull_request_template.md',
  'packages/db/README.md',
  'apps/api/README.md',
  'tooling/eslint-plugin-tactus/docs/rules/no-disable.md',
];

test('Markdown and instructions alone need script tests, specs and local tools also need static checks', () => {
  expect(classify(markdown)).toBe('prose');
  for (const path of [
    'specs/104/app-error.test.ts',
    'scripts/verify.ts',
    'scripts/setup-project.ps1',
  ]) {
    expect(classify([...markdown, path])).toBe('tooling');
  }
});

test.each([
  'apps/api/src/main.ts',
  'apps/api/src/fixture.md',
  'packages/db/migrations/0001.sql',
  'docs/unknown.js',
  'docs/README.md\n',
  'README.md\t',
  '.agents/config.json',
  '.github/actions/setup/action.yml',
  '.github/workflows/ci.yml',
  '.github/code-scanning-exceptions.json',
  'scripts/check-sarif.ts',
  'scripts/grype-policy.ts',
  'scripts/compose-env.ts',
  'scripts/select-ci.ts',
  'scripts/new-tool.ts',
  'scripts/sync-labels.ps1',
  'Dockerfile',
  '.dockerignore',
  '.grype.yaml',
  'pnpm-lock.yaml',
  'package.json',
  'tsconfig.json',
  'turbo.json',
  'vitest.config.ts',
  'tooling/eslint-plugin-tactus/src/index.ts',
  'specs/104/package.json',
  'infra/main.tf',
])('a mixed change with %s always runs full CI', (path) => {
  expect(classify([...markdown, path, 'scripts/verify.test.ts'])).toBe('full');
});

test('there is no file-count cutoff or prefix match', () => {
  const paths = Array.from(
    { length: 40_000 },
    (_, i) => `docs/page-${String(i)}.md`,
  );
  expect(classify(paths)).toBe('prose');
  expect(classify([...paths, 'apps/api/index.ts'])).toBe('full');
  expect(classify([])).toBe('full');
});

const ci = parseDocument(readFileSync('.github/workflows/ci.yml', 'utf8'));
function runStep(job: string, index: number) {
  const run = ci.getIn(['jobs', job, 'steps', index, 'run']);
  if (typeof run !== 'string') throw new Error('Missing CI step');
  return run;
}

function directory() {
  const cwd = mkdtempSync(join(tmpdir(), 'tactus-selection-'));
  onTestFinished(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  return cwd;
}

function history() {
  const cwd = directory();
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  function commit() {
    git('add', '-A');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'fixture',
    );
    return git('rev-parse', 'HEAD');
  }
  return { cwd, commit, git };
}

test('the real Git diff covers both ends of moves, deletions, strange names and symlinks', () => {
  const { cwd, commit } = history();
  const code = join(cwd, 'code.ts');
  const prose = join(cwd, 'README.md');
  writeFileSync(code, 'data');
  const base = commit();
  renameSync(code, prose);
  const moved = commit();
  expect(selectCi(cwd, base, moved, moved)).toBe('full');
  renameSync(prose, code);
  const back = commit();
  expect(selectCi(cwd, moved, back, back)).toBe('full');
  rmSync(code);
  const deleted = commit();
  expect(selectCi(cwd, back, deleted, deleted)).toBe('full');
  expect(selectCi(cwd, moved, deleted, deleted)).toBe('prose');
  symlinkSync('target', prose);
  const linked = commit();
  expect(selectCi(cwd, deleted, linked, linked)).toBeUndefined();
  writeFileSync(join(cwd, 'README.md\nAGENTS.md'), 'data');
  const unusual = commit();
  expect(selectCi(cwd, linked, unusual, unusual)).toBe('full');
});

test('the workflow loads the base selector and checks both PR and merge diffs without reporting paths', () => {
  const { cwd, commit } = history();
  const temp = directory();
  const selector = join(cwd, 'scripts/select-ci.ts');
  mkdirSync(join(cwd, 'scripts'));
  writeFileSync(selector, readFileSync('scripts/select-ci.ts'));
  mkdirSync(join(cwd, 'apps/web/src'), { recursive: true });
  writeFileSync(join(cwd, 'apps/web/package.json'), '{"name":"@tactus/web"}');
  const base = commit();
  writeFileSync(join(cwd, 'README.md'), 'text');
  const prose = commit();
  writeFileSync(join(cwd, 'apps/web/src/main.tsx'), 'data');
  const source = commit();
  writeFileSync(join(cwd, 'secret\nmode=prose'), 'test');
  const code = commit();
  writeFileSync(selector, 'process.exit(11)');
  const edited = commit();
  function plan(
    event: string,
    head: string,
    merge: string,
    baseSha = base,
    target = 'main',
  ) {
    const output = join(temp, 'output');
    const summary = join(temp, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    execFileSync('bash', ['-eo', 'pipefail', '-c', runStep('select', 2)], {
      cwd,
      env: {
        PATH: process.env['PATH'],
        RUNNER_TEMP: temp,
        GITHUB_EVENT_NAME: event,
        GITHUB_BASE_REF: target,
        BASE: baseSha,
        PR_HEAD: head,
        GITHUB_SHA: merge,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    const message = readFileSync(summary, 'utf8');
    expect(message).not.toContain('secret');
    expect(message).not.toBe('');
    return readFileSync(output, 'utf8');
  }
  expect(plan('pull_request', prose, prose)).toBe('mode=prose\n');
  expect(plan('pull_request', source, source, prose)).toBe(
    'mode=full\naffected=true\n',
  );
  expect(plan('pull_request', source, source, prose, 'release')).toBe(
    'mode=full\n',
  );
  expect(plan('pull_request', source, source)).toBe('mode=full\n');
  expect(plan('pull_request', code, prose)).toBe('mode=full\n');
  expect(plan('pull_request', prose, code)).toBe('mode=full\n');
  expect(plan('pull_request', edited, edited)).toBe('mode=full\n');
  expect(plan('pull_request', 'a'.repeat(40), prose)).toBe('mode=full\n');
  expect(plan('pull_request', prose, prose, '')).toBe('mode=full\n');
  expect(plan('pull_request', base, base)).toBe('mode=full\n');
  expect(plan('pull_request', prose, prose, base, 'topic')).toBe('mode=full\n');
  expect(() => plan('pull_request', edited, edited, edited)).toThrow();
  for (const event of ['push', 'merge_group']) {
    expect(plan(event, prose, prose)).toBe('mode=full\n');
    expect(plan(event, source, source, prose)).toBe('mode=full\n');
  }
});

test.each(['test', 'e2e'])('%s gates shard results', (job) => {
  const cwd = directory();
  const output = join(cwd, 'output');
  const gate = runStep(job, 0);
  function result(
    mode: string,
    shards: string,
    select = 'success',
    event = 'pull_request',
    target = 'main',
  ) {
    writeFileSync(output, '');
    const { status } = spawnSync('bash', ['-eo', 'pipefail', '-c', gate], {
      cwd,
      env: {
        MODE: mode,
        SHARDS: shards,
        SELECT: select,
        GITHUB_BASE_REF: target,
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: output,
      },
    });
    return status === 0 ? readFileSync(output, 'utf8') : 'blocked';
  }
  for (const event of ['pull_request', 'merge_group', 'push']) {
    expect(result('full', 'success', 'success', event)).toBe('');
    for (const mode of ['prose', 'tooling']) {
      expect(result(mode, 'skipped', 'success', event)).toBe(
        event !== 'pull_request'
          ? 'blocked'
          : job === 'test'
            ? 'scripts=true\n'
            : '',
      );
    }
  }
  for (const failed of ['failure', 'cancelled', 'skipped', '']) {
    expect(result('full', failed)).toBe('blocked');
    expect(result('full', 'success', failed)).toBe('blocked');
    expect(result('prose', 'skipped', failed)).toBe('blocked');
  }
  expect(result('prose', 'skipped', 'success', 'pull_request', 'topic')).toBe(
    'blocked',
  );
  expect(result('', 'skipped')).toBe('blocked');
  expect(result('prose', 'failure')).toBe('blocked');
  expect(result('unexpected', 'success')).toBe('blocked');
});

test('required checks keep their names and only unrelated jobs skip', () => {
  expect(ci.errors).toEqual([]);
  for (const job of [
    'test',
    'e2e',
    'action-pins',
    'migrations',
    'typecheck',
    'lint',
    'format',
  ]) {
    expect(ci.hasIn(['jobs', job])).toBe(true);
    expect(ci.hasIn(['jobs', job, 'name'])).toBe(false);
    expect(ci.hasIn(['jobs', job, 'continue-on-error'])).toBe(false);
  }
  for (const job of ['select', 'action-pins', 'migrations']) {
    expect(ci.hasIn(['jobs', job, 'if'])).toBe(false);
    expect(ci.hasIn(['jobs', job, 'needs'])).toBe(false);
  }
  for (const job of [
    'test-shard',
    'e2e-shard',
    'compose-smoke',
    'typecheck',
    'lint',
    'format',
  ]) {
    const condition = ['typecheck', 'lint', 'format'].includes(job)
      ? "!= 'prose'"
      : "== 'full'";
    expect(ci.getIn(['jobs', job, 'needs'])).toBe('select');
    expect(ci.getIn(['jobs', job, 'if'])).toBe(
      `github.event_name != 'pull_request' || needs.select.outputs.mode ${condition}`,
    );
  }
  expect(ci.getIn(['jobs', 'select', 'outputs', 'mode'])).toBe(
    '${{ steps.plan.outputs.mode }}',
  );
  expect(ci.getIn(['jobs', 'select', 'steps', 0, 'with', 'fetch-depth'])).toBe(
    0,
  );
  expect(
    ci.getIn(['jobs', 'select', 'steps', 0, 'with', 'persist-credentials']),
  ).toBe(false);
});

test('the rollup checks the classifier, requires script tests on both paths and keeps the commands import check for tooling', () => {
  const check = 'pnpm exec vitest run --dir scripts';
  const shouldRun = "steps.gate.outputs.scripts == 'true'";
  expect(ci.toJS()).toMatchObject({
    jobs: {
      e2e: {
        needs: ['select', 'e2e-shard'],
        if: 'always()',
        steps: [
          {
            env: {
              SELECT: '${{ needs.select.result }}',
              MODE: '${{ needs.select.outputs.mode }}',
              SHARDS: '${{ needs.e2e-shard.result }}',
            },
          },
        ],
      },
      'test-shard': {
        strategy: {
          'fail-fast': false,
          matrix: {
            include: [
              { shard: 'synthetic' },
              { shard: 'db' },
              { shard: 'commands' },
              { shard: 'rest' },
            ],
          },
        },
      },
      test: {
        needs: ['select', 'test-shard'],
        if: 'always()',
        steps: [
          {
            id: 'gate',
            shell: 'bash',
            env: {
              SELECT: '${{ needs.select.result }}',
              MODE: '${{ needs.select.outputs.mode }}',
              SHARDS: '${{ needs.test-shard.result }}',
            },
          },
          { if: shouldRun, with: { 'persist-credentials': false } },
          { if: shouldRun, uses: './.github/actions/setup' },
          { if: shouldRun, run: check },
          {
            if: "needs.select.outputs.mode == 'tooling'",
            run: 'pnpm exec vitest run --passWithNoTests=false --testTimeout=30000 packages/commands/src/structure.test.ts',
          },
        ],
      },
    },
  });
  expect(ci.toJS()).toHaveProperty(
    'jobs.test-shard.steps',
    expect.arrayContaining([{ if: "matrix.shard == 'rest'", run: check }]),
  );
  for (const job of ['test', 'test-shard', 'select']) {
    expect(JSON.stringify(ci.getIn(['jobs', job]))).not.toContain(
      'continue-on-error',
    );
  }
});

test('only source in existing workspaces can opt into filtering and incomplete history falls back', () => {
  const { cwd, commit, git } = history();
  mkdirSync(join(cwd, 'apps/web/src'), { recursive: true });
  writeFileSync(join(cwd, 'apps/web/package.json'), '{"name":"@tactus/web"}');
  const base = commit();
  writeFileSync(join(cwd, 'apps/web/src/index.tsx'), 'data');
  const source = commit();
  expect(selectCi(cwd, base, source, source)).toBe('affected');
  const shallow = directory();
  git('clone', '-q', '--depth=1', 'file://' + cwd, shallow);
  expect(selectCi(shallow, base, source, source)).toBeUndefined();
  mkdirSync(join(cwd, 'apps/unknown/src'), { recursive: true });
  writeFileSync(join(cwd, 'apps/unknown/src/main.ts'), 'data');
  const unknown = commit();
  expect(selectCi(cwd, source, unknown, unknown)).toBe('full');
  rmSync(join(cwd, 'apps/web'), { recursive: true });
  const removed = commit();
  expect(selectCi(cwd, unknown, removed, removed)).toBe('full');
  writeFileSync(
    join(cwd, 'apps/unknown/package.json'),
    '{"name":"@tactus/unknown"}',
  );
  let previous = commit();
  for (const file of [
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package.json',
    'tsconfig.base.json',
    'vitest.config.ts',
    'eslint.config.js',
    'turbo.json',
    'apps/api/package.json',
    'apps/api/vitest.config.ts',
    'packages/db/migrations/001.sql',
  ]) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    writeFileSync(join(cwd, file), 'data');
    writeFileSync(join(cwd, 'apps/unknown/src/main.ts'), file);
    const mixed = commit();
    expect(selectCi(cwd, previous, mixed, mixed)).toBe('full');
    previous = mixed;
  }
});

test('the package jobs use the tested merge, complete history, and keep the root checks', () => {
  expect(ci.getIn(['env', 'TURBO_SCM_BASE'])).toBe(
    '${{ github.event.pull_request.base.sha }}',
  );
  expect(ci.getIn(['env', 'TURBO_SCM_HEAD'])).toBe('${{ github.sha }}');
  expect(ci.getIn(['jobs', 'select', 'outputs', 'affected'])).toBe(
    '${{ steps.plan.outputs.affected }}',
  );
  for (const job of ['typecheck', 'lint', 'test-shard']) {
    expect(ci.getIn(['jobs', job, 'steps', 0, 'with', 'fetch-depth'])).toBe(
      "${{ needs.select.outputs.affected == 'true' && '0' || '1' }}",
    );
    expect(ci.getIn(['jobs', job, 'steps', 2, 'env', 'SCOPE'])).toBe(
      "${{ needs.select.outputs.affected == 'true' && '--affected' || '' }}",
    );
    if (job !== 'test-shard') {
      expect(runStep(job, 2)).toBe(`pnpm exec turbo run ${job} $SCOPE`);
      expect(runStep(job, 3)).toBe(`pnpm run ${job}:root`);
    }
  }
  expect(runStep('test-shard', 2)).toBe(
    'pnpm exec turbo run test $SCOPE $FILTERS',
  );
  expect(ci.getIn(['jobs', 'test-shard', 'steps', 2, 'env', 'FILTERS'])).toBe(
    '${{ matrix.filters }}',
  );
  expect(
    ci.getIn(['jobs', 'test-shard', 'steps', 2, 'env', 'TURBO_CONCURRENCY']),
  ).toBe("${{ matrix.shard == 'rest' && '1' || '' }}");
  expect(runStep('test-shard', 3)).toContain(
    'packages/commands/src/structure.test.ts packages/commands/src/people/go-live-structure.test.ts',
  );
  expect(runStep('format', 2)).toBe('pnpm format:check');
  expect(JSON.parse(readFileSync('package.json', 'utf8'))).toMatchObject({
    scripts: {
      'typecheck:root': 'tsc --noEmit',
      'lint:root':
        'eslint --max-warnings 0 *.js *.ts scripts && pnpm run lint:hard-rules',
    },
  });
});

test('Turbo intersects the dependency graph with the actual shards and reports a broken transitive consumer', () => {
  const { cwd, commit, git } = history();
  function write(path: string, text: string) {
    writeFileSync(join(cwd, path), text);
  }
  const { packageManager } = JSON.parse(
    readFileSync('package.json', 'utf8'),
  ) as { packageManager: string };
  write(
    'package.json',
    JSON.stringify({ name: 'fixture', private: true, packageManager }),
  );
  write('.gitignore', 'node_modules/\n.turbo/\n');
  write(
    'pnpm-workspace.yaml',
    'packages:\n  - apps/*\n  - packages/*\nverifyDepsBeforeRun: false\n',
  );
  write('turbo.json', readFileSync('turbo.json', 'utf8'));
  function add(path: string, name: string, deps: string[] = []) {
    mkdirSync(join(cwd, path, 'src'), { recursive: true });
    write(
      path + '/package.json',
      JSON.stringify({
        name: '@tactus/' + name,
        type: 'module',
        scripts: {
          test: 'node src/check.ts',
          typecheck: 'node src/check.ts',
          lint: 'node src/check.ts',
        },
        devDependencies: Object.fromEntries(
          deps.map((dep) => ['@tactus/' + dep, 'workspace:*']),
        ),
      }),
    );
    write(path + '/src/check.ts', 'export {}');
  }
  add('packages/clock', 'clock');
  add('packages/domain', 'domain', ['clock']);
  add('packages/commands', 'commands', ['domain']);
  add('packages/audience', 'audience');
  add('packages/synthetic', 'synthetic', ['commands']);
  add('packages/test-db', 'test-db', ['domain']);
  add('apps/api', 'api', ['commands']);
  add('apps/web', 'web');
  write('packages/clock/src/value.ts', 'export const value = 1');
  write(
    'packages/domain/src/value.ts',
    "export {value} from '../../clock/src/value.ts'",
  );
  write(
    'packages/commands/src/check.ts',
    "import {value} from '../../domain/src/value.ts'; if (value !== 1) throw new Error('broken consumer')",
  );
  const fork = commit();
  git('checkout', '-qb', 'feature');
  write('apps/web/src/main.tsx', 'export {}');
  const head = commit();
  git('checkout', '-q', 'main');
  write('apps/api/src/main.ts', 'export {}');
  const base = commit();
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'merge',
    '-q',
    '--no-edit',
    head,
  );
  const merge = git('rev-parse', 'HEAD');
  expect(selectCi(cwd, base, head, merge)).toBe('affected');
  const shards = ci.getIn([
    'jobs',
    'test-shard',
    'strategy',
    'matrix',
    'include',
  ]) as { toJSON(): { shard: string; filters: string }[] };
  const turbo = resolve('node_modules/.bin/turbo');
  function run(
    baseSha: string,
    candidate: string,
    task: string,
    flags: string[],
  ) {
    return spawnSync(turbo, ['run', task, '--affected', ...flags], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        TURBO_SCM_BASE: baseSha,
        TURBO_SCM_HEAD: candidate,
      },
    });
  }
  function selected(
    baseSha: string,
    candidate: string,
    task: string,
    filters = '',
  ) {
    const result = run(baseSha, candidate, task, [
      '--dry=json',
      ...filters.split(/\s+/).filter(Boolean),
    ]);
    expect(result.status, result.stderr).toBe(0);
    const dry = JSON.parse(result.stdout) as { packages: string[] };
    return dry.packages.sort();
  }
  for (const task of ['typecheck', 'lint', 'test']) {
    expect(selected(base, merge, task)).toEqual(['@tactus/web']);
    expect(selected(fork, base, task)).toEqual(['@tactus/api']);
    expect(selected(fork, merge, task)).toEqual(['@tactus/api', '@tactus/web']);
  }
  write('packages/clock/src/value.ts', 'export const value = 2');
  const broken = commit();
  const matrix = shards.toJSON();
  for (const { shard, filters } of matrix) {
    expect(selected(base, merge, 'test', filters)).toEqual(
      shard === 'rest' ? ['@tactus/web'] : [],
    );
  }
  const scope = Object.fromEntries(
    matrix.map(({ shard, filters }) => [
      shard,
      selected(merge, broken, 'test', filters),
    ]),
  );
  expect(scope).toEqual({
    synthetic: ['@tactus/synthetic'],
    db: ['@tactus/test-db'],
    commands: ['@tactus/commands'],
    rest: ['@tactus/api', '@tactus/clock', '@tactus/domain'],
  });
  const commands = matrix.find((entry) => entry.shard === 'commands');
  if (!commands) throw new Error('Missing commands shard');
  const filters = commands.filters.split(/\s+/);
  const empty = run(base, merge, 'test', filters);
  expect(empty.status, empty.stderr).toBe(0);
  expect(empty.stdout + empty.stderr).toContain('0 total');
  const failure = run(merge, broken, 'test', filters);
  expect(failure.status).toBe(1);
  expect(failure.stdout + failure.stderr).toContain('broken consumer');
}, 30000);
