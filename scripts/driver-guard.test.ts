// Pins the driver's guard (scripts/driver-guard.ts, roadmap D7).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { decide, lockedChanges, pushedRef } from './driver-guard.ts';

const act = (command: string) => decide(command).action;

test("the driver's ordinary work is allowed", () => {
  for (const command of [
    'git switch -c drive/145',
    'git add apps/api/src/app.ts packages/db/src/schema.ts',
    'git commit -m "app: scaffold (#145)" -m "Closes #145"',
    'git push -u origin drive/145',
    'git push origin specs/140-28',
    'git push origin main-menu/1',
    'git push -u origin drive/145 --quiet 2>&1',
    'git push -u origin drive/145 && gh pr create --fill',
    'git pull --rebase',
    'gh pr create --base main --head drive/145 --title "x" --body "Closes #145"',
    'gh pr checks 12 --watch',
    'gh pr merge 12 --squash --match-head-commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --subject "app: scaffold (#145)"',
    'gh issue comment 145 --body x',
    'gh issue edit 145 --add-label needs-operator',
    'gh api -X POST repos/tactus-project/tactus/issues/145/sub_issues -F sub_issue_id=1',
    'gh issue list --repo tactus-project/tactus',
    'pnpm pi:runs 140 28',
    'rm -rf node_modules/.cache',
  ])
    expect(act(command), command).toBe('allow');
});

test('main, force, and skipped checks are refused', () => {
  for (const command of [
    'git switch --ignore-other-worktrees topic',
    'git stash push',
    'gh workflow run deploy.yml',
    'gh pr merge 12 --squash --admin --delete-branch',
    'git push',
    'git push origin main',
    'git push origin HEAD:main',
    'git push -u origin drive/1 && git push origin main',
    'git push origin drive/1 main',
    'git push origin drive/1 drive/2',
    'git push origin refs/heads/main',
    'git push origin drive/1:refs/heads/main',
    'git push origin -u main',
    'git push origin HEAD',
    'git push --force origin drive/1',
    'git push origin +drive/1',
    'git push origin --delete pi/41',
    'git commit --no-verify -m "x"',
    'git add -A',
    'git commit -am "x"',
  ])
    expect(act(command), command).toBe('block');
});

test('operator-only GitHub actions and other repositories are refused', () => {
  for (const command of [
    'gh auth token',
    'gh secret set X',
    'gh repo delete tactus-project/tactus --yes',
    'gh repo create x',
    'gh issue delete 12',
    'gh api -X DELETE repos/tactus-project/tactus/git/refs/heads/x',
    'gh api repos/tactus-project/tactus/collaborators/x',
    'gh api repos/tactus-project/tactus/rulesets -f name=x',
    'gh api repos/tactus-project/tactus/merges -f base=main -f head=drive/1',
    'gh issue list --repo richard-berg/other',
    'gh issue list --repo richard-berg/tactus',
    'gh pr checks 12 -R richard-berg/tactus',
    'gh api repos/richard-berg/tactus/issues/12',
    'gh api -X POST "/repos/richard-berg/tactus/issues/145/sub_issues" -F sub_issue_id=1',
    'gh pr merge 3 -R someone/else',
    'rm -rf ~',
    'rm -rf /',
  ])
    expect(act(command), command).toBe('block');
});

const PI = { harness: 'pi' as const, root: '/w/tactus' };
const PI_SPECS = { ...PI, allowPiSpecs: true };

test("both drivers have the builder guard's refusals about checks and lint", () => {
  for (const command of [
    'pnpm verify --all | tail -5',
    'git push -u origin drive/9 | tail -2',
    'pnpm lint --suppress-all',
  ])
    for (const options of [{}, PI])
      expect(decide(command, options).action, command).toBe('block');
  for (const command of [
    'pnpm verify --all',
    'pnpm verify --all 2>&1',
    'git push -u origin drive/9',
  ])
    for (const options of [{}, PI])
      expect(decide(command, options).action, command).toBe('allow');
});

test('a line continuation or `git -C` hides nothing from the rules', () => {
  for (const command of [
    'git push \\\n  --force origin drive/9',
    'git -C /w/tactus push origin main',
    'git -C "/a b" add -A',
  ])
    expect(act(command), command).toBe('block');
  expect(act('git -C /w/tactus push -u origin drive/9')).toBe('allow');
});

test("a Pi driver can't edit an issue's body without --allow-pi-specs, but can work with issues", () => {
  const api = 'gh api repos/tactus-project/tactus/issues/12';
  for (const command of [
    'gh issue edit 12 --body-file /tmp/body.md',
    'gh issue edit 12 \\\n  --body-file /tmp/body.md',
    "gh issue edit 12 --title 'a & b' --body=x",
    'gh issue edit 12 -F /tmp/body.md',
    `${api} -F body=@/tmp/b.md`,
    `${api} --raw-field body=x`,
    `${api} --input /tmp/b.json`,
    'gh api graphql -f query=\'mutation{updateIssue(input:{id:"x",body:"y"}){issue{id}}}\'',
    'gh api graphql -F query=@/tmp/q.graphql',
  ]) {
    expect(decide(command, PI).action, command).toBe('block');
    expect(decide(command, PI_SPECS).action, command).toBe('allow');
    expect(decide(command).action, command).toBe('allow');
  }
  for (const command of [
    'gh issue edit 12 --add-label needs-review',
    'gh issue edit 12 --add-label x && gh pr create --head drive/9 --title t --body b',
    'gh issue comment 12 --body x',
    `${api}/comments -f body=hello`,
    `${api} --jq .body`,
  ])
    expect(decide(command, PI).action, command).toBe('allow');
  expect(decide('TACTUS_ALLOW_PI_SPECS=1 pi -p x', PI).action).toBe('block');
});

test("a Pi driver's shell can't write specs/, but can read them and move a provided test into place", () => {
  for (const command of [
    'echo x > specs/1/a.test.ts',
    'echo x > ./specs/1/a.test.ts',
    'echo x >> /w/tactus/specs/1/a.test.ts',
    "cat <<'EOF' > specs/1/a.test.ts\nx\nEOF",
    'echo x | tee specs/1/a.test.ts',
    "sed -i 's/a/b/' specs/1/a.test.ts",
    'rm -r specs/1',
    'cp /tmp/a.ts specs/1/a.test.ts',
    'git mv packages/domain/src/a.test.ts specs/1/a.test.ts',
    'git checkout drive/9 -- specs/9',
    'pnpm exec prettier --write specs/1',
  ]) {
    expect(decide(command, PI).action, command).toBe('block');
    expect(decide(command, PI_SPECS).action, command).toBe('allow');
  }
  for (const command of [
    'cat specs/1/a.test.ts 2>/dev/null',
    'pnpm exec vitest run specs/1/a.test.ts 2>&1',
    "grep -n '=>' specs/1/a.test.ts > /tmp/out",
    'node -e \'const f = (x) => x; f("specs/1")\'',
    'git mv specs/1/a.test.ts packages/domain/src/a.test.ts',
    'git add specs/1/a.test.ts',
    'git commit -m "engines: move specs/1 > test"',
  ])
    expect(decide(command, PI).action, command).toBe('allow');
});

test("a Pi driver can't change its own controls, or security-sensitive code, even with --allow-pi-specs", () => {
  for (const command of [
    'echo x > .pi/extensions/guard/index.ts',
    'sed -i s/a/b/ scripts/driver-guard.ts',
    'sed -i s/1/2/ packages/audience/src/a.ts',
    'mv apps/api/src/auth/session.ts /tmp/x.ts',
    'echo x >> AGENTS.md',
  ]) {
    expect(decide(command, PI_SPECS).action, command).toBe('block');
    expect(decide(command).action, command).toBe('allow');
  }
  for (const command of [
    'echo x > docs/a.md',
    'echo x > apps/api/src/a.ts',
    'pnpm add zod',
    'gh pr merge 12 --squash --match-head-commit cccccccccccccccccccccccccccccccccccccccc',
  ])
    expect(decide(command, PI).action, command).toBe('allow');
});

test('a Pi driver pushes on its own, so the branch can be read first', () => {
  expect(pushedRef('cd /w/tactus && git push -u origin drive/9 2>&1')).toBe(
    'drive/9',
  );
  expect(pushedRef('git status')).toBeUndefined();
  expect(
    decide('git commit -m x && git push -u origin drive/9', PI).action,
  ).toBe('block');
  expect(decide('git commit -m x && git push -u origin drive/9').action).toBe(
    'allow',
  );
  expect(
    decide('cd /w/tactus && git push -u origin drive/9 2>&1', PI).action,
  ).toBe('allow');
});

test('a branch may use a provided test, but not edit, drop, or add one', () => {
  const paths = (diff: string, options = {}) =>
    lockedChanges(diff, { ...PI, ...options }).map((l) => l.path);
  expect(
    paths(
      'R100\tspecs/9/a.test.ts\tapps/api/test/a.test.ts\nM\tapps/api/src/app.ts\n',
    ),
  ).toEqual([]);
  expect(paths('D\tspecs/9/a.test.ts\nA\tapps/api/test/a.test.ts\n')).toEqual([
    'specs/9/a.test.ts',
  ]);
  expect(
    paths('M\tspecs/9/a.test.ts\nA\tspecs/9/b.test.ts', { allowPiSpecs: true }),
  ).toEqual([]);
  expect(
    paths('R100\tscripts/verify.ts\tapps/x.ts\nR100\tapps/y.ts\tinfra/y.tf', {
      allowPiSpecs: true,
    }),
  ).toEqual(['scripts/verify.ts', 'infra/y.tf']);
});

test("the Pi guard, in a driver's session, refuses the push of a locked change however it was made", () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-driver-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      {
        cwd: dir,
        stdio: 'pipe',
      },
    );
  try {
    git('init', '-q', '-b', 'main');
    mkdirSync(join(dir, 'specs/9'), { recursive: true });
    writeFileSync(join(dir, 'specs/9/a.test.ts'), 'expect(1).toBe(1);\n');
    git('add', 'specs');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('switch', '-qc', 'drive/8');
    git('mv', 'specs/9/a.test.ts', 'a.test.ts');
    git('commit', '-qm', 'use the test');
    git('switch', '-qc', 'drive/9', 'main');
    writeFileSync(join(dir, 'specs/9/a.test.ts'), 'expect(1).toBe(2);\n');
    git('commit', '-qam', 'weaken the test');
    // The extension as Pi loads it, in that repository: each call's reason, or null when it may run.
    const script = `
      const { default: guard } = await import(${JSON.stringify(pathToFileURL(resolve('.pi/extensions/guard/index.ts')).href)});
      let call;
      guard({ on: (event, handler) => { if (event === "tool_call") call = handler; } });
      const calls = [
        ["bash", { command: "git push -u origin drive/8" }],
        ["bash", { command: "git push -u origin drive/9" }],
        ["bash", { command: "git push -u origin drive/none" }],
        ["write", { path: "scripts/driver-guard.ts" }],
        ["edit", { path: "specs/9/a.test.ts" }],
        ["write", { path: "apps/api/src/a.ts" }],
      ];
      const out = [];
      for (const [toolName, input] of calls) out.push((await call({ toolName, input }, { hasUI: false }))?.reason ?? null);
      console.log(JSON.stringify(out));`;
    const out = execFileSync('node', ['--input-type=module', '-e', script], {
      cwd: dir,
      env: {
        ...process.env,
        TACTUS_PI_DRIVER: '1',
        TACTUS_ALLOW_PI_SPECS: '0',
      },
      encoding: 'utf8',
    });
    const [moved, weakened, unknown, guard, spec, app] = JSON.parse(out) as (
      string | null
    )[];
    expect(moved).toBeNull();
    expect(weakened).toContain('specs/9/a.test.ts');
    expect(unknown).toContain("couldn't compare drive/none");
    expect(guard).toContain('the harness');
    expect(spec).toContain('--allow-pi-specs');
    expect(app).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a merge runs on its own, after checks read whole (#156)', () => {
  for (const command of [
    'cd /workspaces/tactus && gh pr merge 12 --squash --match-head-commit bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'gh pr checks 12',
  ])
    expect(act(command), command).toBe('allow');
  for (const command of [
    'sleep 8; gh pr checks --watch 2>&1 | tail -5; gh pr merge --rebase --delete-branch',
    'gh pr checks 12 --watch && gh pr merge 12 --rebase',
    'cd /workspaces/tactus && gh pr checks 12 --watch && gh pr merge 12',
    'gh issue edit 156 --add-label agent-brief && gh pr merge 212 --rebase --delete-branch',
    'gh pr checks 12 | grep fail',
    'gh pr checks 12 --watch 2>&1 | tail -5',
  ])
    expect(act(command), command).toBe('block');
});

test('only a review session moves a PR through the deep-review queue, and only the operator finishes it', () => {
  const pass =
    'gh pr edit 12 --remove-label deep-review --add-label operator-interview';
  expect(act(pass)).toBe('block');
  expect(decide(pass, { reviewer: true }).action).toBe('allow');
  for (const command of [
    'gh pr edit 12 --add-label operator-interview',
    'gh pr edit 12 --remove-label=needs-review,deep-review',
    'gh api -X POST repos/tactus-project/tactus/issues/12/labels -f labels[]=operator-interview',
  ])
    expect(act(command), command).toBe('block');
  for (const command of [
    'gh pr edit 12 --add-label deep-reviewed',
    'gh issue edit 12 --add-label deep-reviewed',
    'gh label delete deep-reviewed --yes',
  ])
    for (const options of [{}, { reviewer: true }, PI])
      expect(decide(command, options).action, command).toBe('block');
  for (const command of [
    'gh pr list --state merged --label deep-reviewed',
    'gh pr edit 12 --add-label deep-review',
    'pnpm deep-review',
  ])
    expect(act(command), command).toBe('allow');
});
