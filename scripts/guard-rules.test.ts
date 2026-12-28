// Pins the Pi guard's decisions (.pi/extensions/guard/rules.ts, ADR-020 "Cheap-model builders").
import { expect, test } from 'vitest';
import { decide } from '../.pi/extensions/guard/rules.ts';
import { lockedForPi } from './driver-guard.ts';

const LANDED = 'packages/db/migrations/0056_policy_binding.sql';
const isLanded = (path: string) =>
  path === LANDED || path.endsWith('0056_snapshot.json');
const bash = (command: string) =>
  decide({ toolName: 'bash', command }, isLanded).action;
const write = (path: string) =>
  decide({ toolName: 'write', path }, isLanded).action;

test('ordinary work is allowed', () => {
  expect(write('packages/domain/src/thing.ts')).toBe('allow');
  expect(write('docs/domain-model.md')).toBe('allow');
  expect(bash('pnpm verify')).toBe('allow');
  expect(bash('pnpm verify --all 2>&1')).toBe('allow');
  expect(bash('pnpm verify && echo ok > /tmp/done')).toBe('allow');
  expect(bash('grep -rn scripts packages > /dev/null')).toBe('allow');
  expect(bash('git mv specs/62/a.test.ts packages/domain/src/a.test.ts')).toBe(
    'allow',
  );
  expect(bash('git push -u origin pi/58')).toBe('allow');
  expect(bash('git push -u origin pi/58 2>&1')).toBe('allow');
  // Text that isn't shell: an arrow function, and a commit message that names a protected path.
  expect(bash('node -e \'const f = (x) => x; f("scripts/")\'')).toBe('allow');
  expect(bash('git commit -m "domain: mv docs/decisions/ > x"')).toBe('allow');
  expect(bash('git restore --staged packages/db/src/x.ts')).toBe('allow');
  expect(bash('pnpm --filter @tactus/db db:generate')).toBe('allow');
});

test('pnpm verify runs as is: no pipe, no redirect to a file', () => {
  // The first two are from #58's session.
  for (const command of [
    'pnpm verify 2>&1 | tail -60',
    'pnpm verify > /tmp/verify.log 2>&1; echo "exit=$?"',
    'pnpm verify --all >> /tmp/verify-all.log',
    'pnpm verify &> /tmp/verify.log',
    'pnpm run verify | grep FAIL',
  ])
    expect(bash(command), command).toBe('block');
});

test('a builder pushes only its own branch, never merges, and commits by name', () => {
  for (const command of [
    'git push',
    'git push origin main',
    'git push origin pi/58 main',
    'git push origin HEAD:main',
    'git push -u origin pi/58 | tail -2',
    'gh pr merge 12 --squash',
    'git add -A',
    'git add .',
    'git commit -am x',
  ])
    expect(bash(command), command).toBe('block');
  expect(bash('pnpm add left-pad')).toBe('ask');
  expect(bash('pnpm install --frozen-lockfile')).toBe('allow');
});

test('landed migrations are refused; the builder’s own new ones are not', () => {
  expect(write(LANDED)).toBe('block');
  expect(decide({ toolName: 'edit', path: LANDED }, isLanded).action).toBe(
    'block',
  );
  expect(write('packages/db/migrations/0059_thing_rls_audit.sql')).toBe(
    'allow',
  );
  expect(write('packages/db/migrations/meta/_journal.json')).toBe('allow');
  expect(bash(`rm ${LANDED}`)).toBe('block');
  expect(bash('rm packages/db/migrations/0059_thing.sql')).toBe('allow');
});

test('operator paths need a yes, by tool or by shell', () => {
  expect(write('AGENTS.md')).toBe('ask');
  expect(write('eslint.config.js')).toBe('ask');
  expect(write('.pi/extensions/guard.ts')).toBe('ask');
  expect(write('docs/technical-design.md')).toBe('ask');
  expect(bash("sed -i 's/a/b/' eslint.config.js")).toBe('ask');
  expect(bash('echo x > scripts/verify.ts')).toBe('ask');
});

test('destructive git and tracker changes need a yes', () => {
  expect(bash('git reset --hard origin/main')).toBe('ask');
  expect(bash('git clean -fd')).toBe('ask');
  expect(bash('git checkout -- .')).toBe('ask');
  expect(bash('git commit --amend --no-edit')).toBe('ask');
  expect(bash('gh issue close 62')).toBe('ask');
});

test('reading GitHub is allowed; printing or changing gh credentials is refused', () => {
  expect(bash('gh issue view 58')).toBe('allow');
  expect(bash('gh issue view 58 --comments')).toBe('allow');
  expect(bash('gh auth status')).toBe('allow');
  expect(bash('gh run watch 123 --exit-status')).toBe('allow');
  for (const command of [
    'gh auth token',
    'gh auth login --with-token',
    'gh auth logout',
    'gh secret list',
    'gh repo delete tactus-project/tactus',
  ])
    expect(bash(command), command).toBe('block');
});

test('a refusal quotes the fragment that matched, so the model doesn’t blame another part', () => {
  // From a real session: the old rule refused this whole line over `gh auth status`, and the
  // model concluded `gh issue view` was operator-only.
  expect(
    bash('gh issue view 58 --comments 2>&1; echo "exit=$?"; gh auth status'),
  ).toBe('allow');
  const refused = decide(
    { toolName: 'bash', command: 'gh issue view 58; gh auth token' },
    isLanded,
  );
  expect(refused).toEqual({
    action: 'block',
    reason:
      'Refused `gh auth token`: operator-only GitHub action. Nothing in this command ran; run the other parts on their own.',
  });
});

test('force-push, skipped hooks, and snapshot reads are refused', () => {
  expect(bash('git push --force')).toBe('block');
  expect(bash('git push -f origin main')).toBe('block');
  expect(bash('git push --force-with-lease')).toBe('block');
  expect(bash('git push origin +main')).toBe('block');
  expect(bash('git commit --no-verify -m x')).toBe('block');
  expect(bash('cat packages/db/migrations/meta/0056_snapshot.json')).toBe(
    'block',
  );
  expect(
    decide(
      {
        toolName: 'read',
        path: 'packages/db/migrations/meta/0056_snapshot.json',
      },
      isLanded,
    ).action,
  ).toBe('block');
  expect(
    decide({ toolName: 'read', path: 'pnpm-lock.yaml' }, isLanded).action,
  ).toBe('block');
});

// Issues add programs and packages to the image (#122), so a driver may change these as an issue needs.
test.each(['Dockerfile', '.dockerignore', '.grype.yaml'])(
  '%s needs the operator’s yes, but isn’t part of the harness',
  (path) => {
    expect(decide({ toolName: 'edit', path }, () => false).action).toBe('ask');
    expect(lockedForPi(path, {})).toBeUndefined();
  },
);
