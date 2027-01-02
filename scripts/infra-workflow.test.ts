import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { isMap, parseDocument } from 'yaml';
import { findUnpinned } from './check-action-pins.ts';

const ci = parseDocument(readFileSync('.github/workflows/ci.yml', 'utf8'));
function mapping(...path: (string | number)[]): unknown {
  const node = ci.getIn(path);
  if (!isMap(node)) throw new Error('Missing CI mapping');
  return node.toJSON();
}
function matches(pattern: RegExp): unknown {
  return expect.stringMatching(pattern);
}

const infra = mapping('jobs', 'infra');

test('infra runs for every PR, merge group, and push to main without cloud credentials', () => {
  expect(ci.errors).toEqual([]);
  expect(mapping('on')).toEqual({
    pull_request: null,
    merge_group: { types: ['checks_requested'] },
    push: { branches: ['main'] },
  });
  expect(mapping('permissions')).toEqual({ contents: 'read' });
  expect(JSON.stringify([ci.get('env'), infra])).not.toMatch(
    /secrets\s*[.[]|id-token/i,
  );
});

test('infra installs the pinned CLI and propagates checker failures', () => {
  // Match the complete job so conditions and continue-on-error cannot silently bypass the check.
  expect(infra).toEqual({
    'runs-on': 'ubuntu-latest',
    'timeout-minutes': 15,
    steps: [
      {
        uses: matches(/^actions\/checkout@[0-9a-f]{40}$/),
        with: { 'persist-credentials': false },
      },
      {
        uses: matches(/^actions\/setup-node@[0-9a-f]{40}$/),
        with: { 'node-version-file': '.nvmrc', 'package-manager-cache': false },
      },
      {
        uses: matches(/^opentofu\/setup-opentofu@[0-9a-f]{40}$/),
        with: {
          tofu_version_file: 'infra/.opentofu-version',
          tofu_wrapper: false,
          checksums: matches(/^[0-9a-f]{64}$/),
        },
      },
      { run: 'node scripts/infra-check.ts' },
    ],
  });
});

const template = readFileSync('infra/infra-apply.yml', 'utf8');
const document = parseDocument(template);

test('deployment stays inactive pending operator approval and only accepts main after activation', () => {
  expect(existsSync('.github/workflows/infra-apply.yml')).toBe(false);
  expect(existsSync('.github/workflows/infra-apply.yaml')).toBe(false);
  expect(document.errors).toEqual([]);
  expect(findUnpinned(template)).toEqual([]);
  expect(template).not.toMatch(/credentials_json|bootstrap|pull_request/i);
  expect(document.toJS()).toMatchObject({
    on: {
      push: { branches: ['main'], paths: ['infra/**'] },
      workflow_dispatch: null,
    },
    permissions: { contents: 'read' },
    concurrency: { group: 'infra', 'cancel-in-progress': false },
  });
});

const firstAttempt =
  "github.run_attempt == '1' && github.ref == 'refs/heads/main' && github.repository_id == '1413816771' && vars.INFRA_ENABLED == 'true'";
const current = {
  name: 'Require the current main commit',
  env: { GH_TOKEN: '${{ github.token }}' },
  run: `set -euo pipefail
head=$(git rev-parse HEAD)
main=$(gh api repos/tactus-project/tactus/git/ref/heads/main --jq '.object.sha')
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ && $head == "$GITHUB_SHA" && $main == "$GITHUB_SHA" ]]
`,
};

test('queued commits, mismatched checkouts and failed lookups cannot pass the main check', () => {
  const sha = 'a'.repeat(40);
  const newer = 'b'.repeat(40);
  function check(head: string, main: string, status = '0') {
    // Run the exact script pinned below, with no access to Git or GitHub.
    return spawnSync(
      '/bin/bash',
      [
        '-c',
        `
      git() { echo "$HEAD_SHA"; }
      gh() { echo "$MAIN_SHA"; return "$STATUS"; }
    ` + current.run,
      ],
      {
        env: {
          PATH: '/nonexistent',
          GITHUB_SHA: sha,
          HEAD_SHA: head,
          MAIN_SHA: main,
          STATUS: status,
        },
      },
    ).status;
  }
  expect(check(sha, sha)).toBe(0);
  expect(check(sha, newer)).toBe(1);
  expect(check(newer, sha)).toBe(1);
  expect(check(newer, newer)).toBe(1);
  expect(check(sha, '')).toBe(1);
  expect(check(sha, sha, '1')).toBe(1);
});

test('identity, approval gates and exact saved-plan handoff are scoped to the three deployment roots', () => {
  // Resolve YAML aliases and compare complete jobs. New steps, triggers or
  // permission grants must receive the same review as the deployment script.
  const checkout: unknown = mapping('jobs', 'infra', 'steps', 0);
  const setup: unknown = mapping('jobs', 'infra', 'steps', 2);
  const identity = {
    id: 'identity',
    run: String.raw`jq -er --arg project "$PROJECT" --arg account "$ACCOUNT" '
  .[$project] | "provider=\(.wifProvider)\naccount=\(.[$account])"
' infra/environments.json >> "$GITHUB_OUTPUT"
`,
  };
  const auth = {
    id: 'auth',
    uses: 'google-github-actions/auth@9f7340860df7cdfaba9f643d21e26ff0024a5e77',
    with: {
      workload_identity_provider: '${{ steps.identity.outputs.provider }}',
      service_account: '${{ steps.identity.outputs.account }}',
      token_format: 'access_token',
    },
  };
  const privileged = {
    if: firstAttempt,
    permissions: { contents: 'read', 'id-token': 'write' },
    'runs-on': 'ubuntu-latest',
    'timeout-minutes': expect.any(Number) as unknown,
  };
  const stateToken = '${{ steps.auth.outputs.access_token }}';
  const apply = (root: string) => ({
    run: 'bash infra/deploy.sh apply ' + root,
    env: {
      PLAN_RECEIPT: '${{ needs.plan.outputs.' + root + ' }}',
      STATE_TOKEN: stateToken,
      PLAN_KEY:
        root === 'staging'
          ? '${{ secrets.STAGING_PLAN_KEY }}'
          : '${{ secrets.PRODUCTION_PLAN_KEY }}',
      ...(root === 'cloudflare'
        ? { CLOUDFLARE_API_TOKEN: '${{ secrets.CLOUDFLARE_API_TOKEN }}' }
        : {}),
    },
  });
  expect(document.toJS()).toEqual({
    name: 'Infrastructure',
    on: {
      push: { branches: ['main'], paths: ['infra/**'] },
      workflow_dispatch: null,
    },
    permissions: { contents: 'read' },
    concurrency: { group: 'infra', 'cancel-in-progress': false },
    jobs: {
      inventory: {
        if: firstAttempt,
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': 10,
        steps: [
          checkout,
          current,
          { uses: './.github/actions/setup' },
          { run: 'node scripts/infra-inventory.ts' },
        ],
      },
      plan: {
        ...privileged,
        needs: 'inventory',
        environment: 'infra-plan-${{ matrix.project }}',
        outputs: {
          risk: '${{ steps.save.outputs.risk }}',
          staging: '${{ steps.save.outputs.staging }}',
          production: '${{ steps.save.outputs.production }}',
          cloudflare: '${{ steps.save.outputs.cloudflare }}',
        },
        strategy: {
          'fail-fast': false,
          matrix: {
            include: [
              { root: 'staging', project: 'staging', key: 'STAGING_PLAN_KEY' },
              {
                root: 'production',
                project: 'production',
                key: 'PRODUCTION_PLAN_KEY',
              },
              {
                root: 'cloudflare',
                project: 'production',
                key: 'PRODUCTION_PLAN_KEY',
              },
            ],
          },
        },
        env: {
          PROJECT: '${{ matrix.project }}',
          ACCOUNT: 'tofuPlanServiceAccount',
        },
        steps: [
          checkout,
          setup,
          current,
          identity,
          auth,
          {
            id: 'save',
            run: 'bash infra/deploy.sh plan "$ROOT"',
            env: {
              ROOT: '${{ matrix.root }}',
              STATE_TOKEN: stateToken,
              PLAN_KEY: '${{ secrets[matrix.key] }}',
              CLOUDFLARE_API_TOKEN:
                "${{ matrix.root == 'cloudflare' && secrets.CLOUDFLARE_API_TOKEN || '' }}",
            },
          },
        ],
      },
      'review-staging': {
        if: firstAttempt,
        needs: 'plan',
        permissions: {},
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': 5,
        environment:
          "${{ needs.plan.outputs.risk == 'empty' && 'infra-staging' || 'infra-production' }}",
        steps: [
          {
            run: 'test -n "$PLAN_RECEIPT"',
            env: { PLAN_RECEIPT: '${{ needs.plan.outputs.staging }}' },
          },
        ],
      },
      'apply-staging': {
        ...privileged,
        needs: ['plan', 'review-staging'],
        environment: 'infra-staging',
        env: { PROJECT: 'staging', ACCOUNT: 'tofuServiceAccount' },
        steps: [checkout, setup, current, identity, auth, apply('staging')],
      },
      'apply-production': {
        ...privileged,
        needs: ['plan', 'apply-staging'],
        environment: 'infra-production',
        env: { PROJECT: 'production', ACCOUNT: 'tofuServiceAccount' },
        steps: [
          checkout,
          setup,
          current,
          identity,
          auth,
          apply('production'),
          current,
          apply('cloudflare'),
        ],
      },
    },
  });
});
