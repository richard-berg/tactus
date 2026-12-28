import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const deploy = resolve('infra/deploy.sh');
const envelope = JSON.stringify({
  encrypted_data: 'fixture',
  encryption_version: 'v0',
  meta: { 'key_provider.pbkdf2.ci': {} },
});
const fakeTofu = `#!/bin/bash
set -eu
echo "$*" >> calls
[[ $TF_WORKSPACE == default && -z \${TF_CLI_ARGS:-} && -z \${STATE_TOKEN:-} ]]
[[ $TF_ENCRYPTION == *'enforced = true'* && $TF_ENCRYPTION == *'method.aes_gcm.ci'* ]]
[[ $TF_ENCRYPTION == *"-$ROOT-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"* ]]
if [[ $ROOT != cloudflare ]]; then [[ -z \${CLOUDFLARE_API_TOKEN:-} ]]; fi
echo canary >&2
case $2 in
  init) ;;
  plan) echo "$ENVELOPE" > "$RUNNER_TEMP/$ROOT.tfplan" ;;
  show) echo "$SHOW" ;;
  apply) [[ $(cat "$6") == "$ENVELOPE" ]] ;;
  *) exit 1 ;;
esac
`;

function fixture(root = 'staging') {
  const cwd = mkdtempSync(join(tmpdir(), 'infra-deploy-'));
  onTestFinished(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  mkdirSync(join(cwd, 'infra'));
  const project = root === 'cloudflare' ? 'production' : root;
  const prefix = root === 'cloudflare' ? 'cloudflare' : 'env';
  const bucket = 'fixture-' + project + '-tfstate';
  const plan = join(cwd, root + '.tfplan');
  const inventory = join(cwd, 'infra/environments.json');
  const account = {
    tofuPlanServiceAccount: 'fixture-plan',
    tofuServiceAccount: 'fixture-apply',
    wifProvider: 'fixture-provider',
  };
  writeFileSync(
    inventory,
    JSON.stringify({
      staging: {
        ...account,
        projectId: 'fixture-staging',
        projectNumber: '111',
      },
      production: {
        ...account,
        projectId: 'fixture-production',
        projectNumber: '222',
      },
      cloudflare: { accountId: 'fixture-account', zoneId: 'fixture-zone' },
    }),
  );
  writeFileSync(join(cwd, 'tofu'), fakeTofu, { mode: 0o700 });
  writeFileSync(
    join(cwd, 'curl'),
    `#!/bin/bash
set -eu
echo "$*" >> calls
read -r header
[[ $header == 'Authorization: Bearer canary' ]]
echo "$METADATA"
exit "$STATUS"
`,
    { mode: 0o700 },
  );
  for (const name of ['calls', 'summary']) writeFileSync(join(cwd, name), '');
  const state = {
    bucket,
    name: prefix + '/default.tfstate',
    size: '10',
    generation: '123',
  };
  const env = {
    PATH: cwd + ':/usr/bin:/bin',
    GOOGLE_APPLICATION_CREDENTIALS: inventory,
    STATE_TOKEN: 'canary',
    CLOUDFLARE_API_TOKEN: 'canary',
    PLAN_KEY: 'a'.repeat(64),
    PROJECT: project,
    ROOT: root,
    GITHUB_WORKFLOW_REF:
      'tactus-project/tactus/.github/workflows/infra-apply.yml@refs/heads/main',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_SHA: 'a'.repeat(40),
    GITHUB_RUN_ID: '100',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_STEP_SUMMARY: join(cwd, 'summary'),
    RUNNER_TEMP: cwd,
    METADATA: JSON.stringify(state),
    STATUS: '0',
    ENVELOPE: envelope,
    TF_CLI_ARGS: '-lock=false',
    TF_WORKSPACE: 'other',
    SHOW: JSON.stringify({
      errored: false,
      format_version: '1.2',
      resource_changes: [],
    }),
  };
  function run(operation = 'plan', overrides: Record<string, string> = {}) {
    const result = spawnSync('/bin/bash', [deploy, operation, root], {
      cwd,
      encoding: 'utf8',
      env: {
        ...env,
        ACCOUNT:
          operation === 'plan'
            ? 'tofuPlanServiceAccount'
            : 'tofuServiceAccount',
        ...overrides,
      },
    });
    const calls = readFileSync(join(cwd, 'calls'), 'utf8');
    const summary = readFileSync(join(cwd, 'summary'), 'utf8');
    expect(result.stdout + result.stderr + calls + summary).not.toContain(
      'canary',
    );
    return { status: result.status, calls, summary };
  }
  return { run, plan, bucket, prefix, state, inventory };
}

test.each(['staging', 'production', 'cloudflare'])(
  '%s checks its exact state before init and applies only the saved, locked plan',
  (root) => {
    const { run, plan, bucket, prefix } = fixture(root);
    const planned = run();
    expect(planned.status).toBe(0);
    const dir = '-chdir=infra/roots/' + root;
    const state =
      '--disable --silent --fail --max-time 30 --header @- https://storage.googleapis.com/storage/v1/b/' +
      bucket +
      '/o/' +
      prefix +
      '%2Fdefault.tfstate?fields=bucket,name,size,generation';
    const init =
      dir +
      ' init -input=false -lockfile=readonly -backend-config=bucket=' +
      bucket +
      ' -backend-config=prefix=' +
      prefix;
    const flags = ' -input=false -lock=true -lock-timeout=5m ';
    expect(planned.calls.trim().split('\n')).toEqual([
      state,
      init,
      dir + ' plan' + flags + '-out=' + plan,
      dir + ' show -json ' + plan,
    ]);
    expect(planned.summary).toContain('No resource changes.');
    const applied = run('apply');
    expect(applied.status).toBe(0);
    expect(
      applied.calls.slice(planned.calls.length).trim().split('\n'),
    ).toEqual([state, init, dir + ' apply' + flags + plan]);
  },
);

test.each(['plan', 'apply'])(
  'missing, inaccessible, empty or unexpected state stops %s before init',
  (operation) => {
    const { run, state } = fixture();
    for (const override of [
      { STATUS: '22' },
      { METADATA: '' },
      { METADATA: '{}' },
      { METADATA: 'canary' },
      ...[
        { bucket: 'other-tfstate' },
        { name: 'bootstrap/default.tfstate' },
        { name: 'env/other.tfstate' },
        { size: '0' },
        { generation: null },
      ].map((change) => ({
        METADATA: JSON.stringify({ ...state, ...change }),
      })),
    ]) {
      const result = run(operation, override);
      expect(result.status).toBe(1);
      expect(result.calls).not.toContain('-chdir');
    }
  },
);

test.each(['plan', 'apply'])(
  'a rerun cannot reach state access for %s',
  (operation) => {
    const { run } = fixture();
    for (const GITHUB_EVENT_NAME of ['push', 'workflow_dispatch']) {
      expect(
        run(operation, { GITHUB_EVENT_NAME, GITHUB_RUN_ATTEMPT: '2' }),
      ).toMatchObject({
        status: 1,
        calls: '',
      });
    }
  },
);

test('wrong workflows, roles, roots, projects, credentials or inventory stop before state access', () => {
  for (const root of [
    'bootstrap-staging',
    'bootstrap-production',
    '../production',
    'unknown',
  ]) {
    const result = fixture(root).run();
    expect(result.status).toBe(1);
    expect(result.calls).toBe('');
  }
  const { run, inventory } = fixture('cloudflare');
  for (const override of [
    { PROJECT: 'staging' },
    { ACCOUNT: 'tofuServiceAccount' },
    { STATE_TOKEN: '' },
    { PLAN_KEY: '' },
    { PLAN_KEY: 'bad' },
    { CLOUDFLARE_API_TOKEN: '' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_WORKFLOW_REF: 'refs/heads/other' },
  ]) {
    expect(run('plan', override)).toMatchObject({ status: 1, calls: '' });
  }
  writeFileSync(inventory, '{}');
  expect(run()).toMatchObject({ status: 1, calls: '' });
});

test('neither upload nor apply accepts a plaintext plan and missing plans never trigger replanning', () => {
  const { run } = fixture();
  expect(run('apply').status).toBe(1);
  expect(run('plan', { ENVELOPE: 'canary' }).status).toBe(1);
  const result = run('apply');
  expect(result.status).toBe(1);
  expect(result.calls).not.toMatch(/ apply | show /);
});

test('the public summary shows imports and action types without resource values or instance keys', () => {
  const { run } = fixture('cloudflare');
  const result = run('plan', {
    SHOW: JSON.stringify({
      errored: false,
      format_version: '1.2',
      resource_changes: [
        {
          type: 'cloudflare_zone',
          address: 'canary',
          change: { actions: ['no-op'], importing: { id: 'canary' } },
        },
        {
          type: 'cloudflare_zone_setting',
          index: 'canary',
          change: { actions: ['update'], before: 'canary', after: 'canary' },
        },
      ],
    }),
  });
  expect(result.status).toBe(0);
  expect(result.summary).toBe(
    '### cloudflare\n\n- `cloudflare_zone` import no-op\n- `cloudflare_zone_setting` update\n',
  );
});

test.each([['create'], ['delete'], ['delete', 'create']])(
  'rejects a zone creation, deletion or replacement (%s)',
  (...actions) => {
    const { run } = fixture('cloudflare');
    expect(
      run('plan', {
        SHOW: JSON.stringify({
          errored: false,
          format_version: '1.2',
          resource_changes: [{ type: 'cloudflare_zone', change: { actions } }],
        }),
      }).status,
    ).toBe(1);
  },
);
