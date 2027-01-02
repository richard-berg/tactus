import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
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
  plan) echo "$ENVELOPE" > "$RUNNER_TEMP/$ROOT.tfplan"; exit "\${PLAN_STATUS:-0}" ;;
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
  writeFileSync(
    join(cwd, 'infra/plan-receipt.sh'),
    readFileSync('infra/plan-receipt.sh'),
  );
  const project = root === 'cloudflare' ? 'production' : root;
  const prefix =
    root === 'cloudflare' ? 'cloudflare' : root === 'staging' ? 'ci' : 'env';
  const bucket =
    'fixture-' + project + (root === 'staging' ? '-tfstate-ci' : '-tfstate');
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
  writeFileSync(join(cwd, 'gcloud'), '#!/bin/bash\necho canary\n', {
    mode: 0o700,
  });
  writeFileSync(
    join(cwd, 'infra/inspect-plan.sh'),
    readFileSync('infra/inspect-plan.sh'),
  );
  writeFileSync(
    join(cwd, 'curl'),
    `#!/bin/bash
set -eu
echo "$*" >> calls
read -r header
[[ $header == 'Authorization: Bearer canary' ]]
url=\${!#}
case $url in
  *-tfstate/*|*-tfstate-ci/*) echo "$METADATA"; exit "$STATUS";;
esac
bucket="fixture-$PROJECT-tfplans"
name="$ROOT-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
case $url in
  *.tfplan*) name+=.tfplan; gen=1234;;
  *.txt*) name+=.txt; gen=5678;;
  *.receipt*) name+=.receipt; gen=9012;;
  *) exit 1;;
esac
case $url in
  "https://storage.googleapis.com/upload/storage/v1/b/$bucket/o?uploadType=media&name=$name&ifGenerationMatch=0")
    [[ ! -f $name.saved ]]
    cp "\${11#@}" "$name.saved"
    printf '{"bucket":"%s","name":"%s","generation":"%s","size":"12"}' "$bucket" "$name" "$gen"
    ;;
  "https://storage.googleapis.com/storage/v1/b/$bucket/o/$name?alt=media&ifGenerationMatch=$gen")
    cat "$name.saved"
    ;;
  *) exit 1;;
esac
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
  const output = join(cwd, 'output');
  const env = {
    GITHUB_OUTPUT: output,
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
    const applyDir = mkdtempSync(join(cwd, 'apply-'));
    const receipt = existsSync(output)
      ? readFileSync(output, 'utf8').trim().split('\n').at(-1)?.split('=')[1]
      : '';
    const result = spawnSync('/bin/bash', [deploy, operation, root], {
      cwd,
      encoding: 'utf8',
      env: {
        ...env,
        PLAN_RECEIPT: receipt,
        RUNNER_TEMP: operation === 'apply' ? applyDir : cwd,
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
    const receiptAfter = existsSync(output)
      ? readFileSync(output, 'utf8').trim().split('\n').at(-1)?.split('=')[1]
      : '';
    return {
      status: result.status,
      calls,
      summary,
      applyDir,
      receipt: receiptAfter ?? '',
    };
  }
  const saved = join(cwd, root + '-' + env.GITHUB_SHA + '-100-1');
  function inspect(generation: string) {
    const result = spawnSync(
      '/bin/bash',
      [
        join(cwd, 'infra/inspect-plan.sh'),
        root,
        env.GITHUB_SHA,
        '100',
        generation,
      ],
      { cwd, env, encoding: 'utf8' },
    );
    return { ...result, calls: readFileSync(join(cwd, 'calls'), 'utf8') };
  }
  return {
    run,
    inspect,
    plan,
    bucket,
    prefix,
    state,
    inventory,
    saved,
    output,
  };
}

test.each(['staging', 'production', 'cloudflare'])(
  '%s checks its exact state before init and applies only the saved, locked plan',
  (root) => {
    const { run, plan, bucket, prefix } = fixture(root);
    const planned = run();
    expect(planned.status).toBe(0);
    const dir =
      '-chdir=infra/roots/' + (root === 'staging' ? 'staging-ci' : root);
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
    const base = root + '-' + 'a'.repeat(40) + '-100-1';
    const plans = bucket.replace(/-tfstate(?:-ci)?$/, '-tfplans');
    const path = '--disable --silent --fail --max-time 60 --header @- ';
    const upload = (type: string, source: string, ext: string) =>
      path +
      '--header Content-Type: ' +
      type +
      ' --data-binary @' +
      source +
      ' https://storage.googleapis.com/upload/storage/v1/b/' +
      plans +
      '/o?uploadType=media&name=' +
      base +
      ext +
      '&ifGenerationMatch=0';
    const load = (ext: string, generation: string) =>
      path +
      'https://storage.googleapis.com/storage/v1/b/' +
      plans +
      '/o/' +
      base +
      ext +
      '?alt=media&ifGenerationMatch=' +
      generation;
    expect(planned.calls.trim().split('\n')).toEqual([
      state,
      init,
      dir + ' plan' + flags + '-detailed-exitcode -out=' + plan,
      upload('application/octet-stream', plan, '.tfplan'),
      dir + ' show -json ' + plan,
      upload(
        'text/plain',
        plan.replace(root + '.tfplan', base + '.txt.local'),
        '.txt',
      ),
      load('.tfplan', '1234'),
      load('.txt', '5678'),
      upload(
        'text/plain',
        plan.replace(root + '.tfplan', base + '.txt.receipt'),
        '.receipt',
      ),
      load('.receipt', '9012'),
    ]);
    expect(planned.summary).toContain('No resource changes.');
    const applied = run('apply');
    expect(applied.status).toBe(0);
    expect(
      applied.calls.slice(planned.calls.length).trim().split('\n'),
    ).toEqual([
      state,
      load('.receipt', '9012'),
      load('.tfplan', '1234'),
      load('.txt', '5678'),
      init,
      dir + ' show -json ' + join(applied.applyDir, root + '.tfplan'),
      dir + ' apply' + flags + join(applied.applyDir, root + '.tfplan'),
    ]);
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

test('stale, missing, substituted and cross-run receipts cannot authorize apply', () => {
  const { run, saved } = fixture();
  const { receipt } = run();
  expect(receipt).toMatch(/^1234:5678:[0-9a-f]{64}:[0-9]{10}:9012$/);
  for (const change of [
    { GITHUB_SHA: 'b'.repeat(40) },
    { GITHUB_RUN_ID: '101' },
    { PLAN_RECEIPT: '' },
    { PLAN_RECEIPT: receipt.replace(/^1234/, '4321') },
    { PLAN_RECEIPT: receipt.replace(':5678:', ':9876:') },
    { PLAN_RECEIPT: receipt.replace(/[0-9]{10}:9012$/, '1000000000:9012') },
    { PLAN_RECEIPT: receipt.replace(/[0-9]{10}:9012$/, '9000000000:9012') },
  ]) {
    expect(run('apply', change).status).toBe(1);
  }
  writeFileSync(
    saved + '.tfplan.saved',
    envelope.replace('fixture', 'changed'),
  );
  expect(run('apply').status).toBe(1);
  writeFileSync(saved + '.txt.saved', 'canary');
  const result = run('apply');
  expect(result.status).toBe(1);
  expect(result.calls).not.toContain(' apply ');
});

test.each([
  'google_project_iam_member',
  'cloudflare_r2_bucket',
  'google_secret_manager_secret',
  'unknown_resource',
  'google_storage_bucket',
  'google_cloud_run_v2_service',
])(
  'private review requires the operator for uncertain or consequential changes to %s',
  (type) => {
    const { run, saved } = fixture();
    const result = run('plan', {
      SHOW: JSON.stringify({
        errored: false,
        format_version: '1.2',
        resource_changes: [
          {
            type,
            address: 'canary',
            change: {
              actions: ['delete', 'create'],
              after: { secret: 'canary' },
            },
          },
        ],
      }),
    });
    expect(result.status).toBe(0);
    const report = readFileSync(saved + '.txt.saved', 'utf8');
    expect(report).toContain('Review: operator required');
    expect(report).not.toContain('canary');
    expect(result.summary).not.toContain('SHA256');
  },
);

test('only a provably empty staging plan avoids operator review', () => {
  const empty = {
    errored: false,
    format_version: '1.2',
    terraform_version: '1.13.13',
    resource_changes: [
      {
        address: 'terraform_data.baseline',
        mode: 'managed',
        provider_name: 'terraform.io/builtin/terraform',
        change: { actions: ['no-op'] },
      },
    ],
  };
  for (const root of ['staging', 'production', 'cloudflare']) {
    const { run, output, saved } = fixture(root);
    expect(run('plan', { SHOW: JSON.stringify(empty) }).status).toBe(0);
    const risk = readFileSync(output, 'utf8');
    if (root === 'staging') expect(risk).toContain('risk=empty\n');
    else {
      expect(risk).not.toContain('risk=empty');
      expect(readFileSync(saved + '.txt.saved', 'utf8')).toContain(
        'operator required',
      );
    }
  }
  for (const patch of [
    { complete: false },
    { resource_changes: [] },
    { terraform_version: '1.13.14' },
    { deferred_changes: [{}] },
    { output_changes: { changed: true } },
    { resource_drift: [{}] },
  ]) {
    const { run, output } = fixture();
    expect(
      run('plan', { SHOW: JSON.stringify({ ...empty, ...patch }) }).status,
    ).toBe(0);
    expect(readFileSync(output, 'utf8')).toContain('risk=operator\n');
  }
  const { run, output } = fixture();
  expect(
    run('plan', { SHOW: JSON.stringify(empty), PLAN_STATUS: '2' }).status,
  ).toBe(0);
  expect(readFileSync(output, 'utf8')).toContain('risk=operator\n');
  expect(fixture().run('plan', { PLAN_STATUS: '1' }).status).toBe(1);
});

test('rejects concatenated plan documents and unrecognized formats before review', () => {
  const empty = JSON.stringify({
    format_version: '1.2',
    errored: false,
    complete: true,
    resource_changes: [],
    output_changes: {},
    resource_drift: [],
  });
  for (const SHOW of [empty + '\n' + empty, empty.replace('1.2', '2.0')]) {
    expect(fixture().run('plan', { SHOW }).status).toBe(1);
  }
});

test('the pinned empty-plan format omits changes and requires operator review', () => {
  const { run, output, saved } = fixture();
  const result = run('plan', {
    SHOW: JSON.stringify({
      errored: false,
      format_version: '1.2',
      terraform_version: '1.13.13',
    }),
  });
  expect(result.status).toBe(0);
  expect(readFileSync(output, 'utf8')).toContain('risk=operator');
  const receipt = readFileSync(saved + '.receipt.saved', 'utf8')
    .trim()
    .split('\n');
  if (!receipt[1]) throw new Error('Missing saved receipt digest.');
  expect(receipt[1] + ':9012').toBe(result.receipt);
  writeFileSync(saved + '.receipt.saved', 'foreign');
  expect(run('apply').status).toBe(1);
});

test('inspection uses the exact receipt and private report generations without loading the plan', () => {
  const { run, inspect, saved } = fixture();
  const planned = run();
  expect(planned.status).toBe(0);
  const result = inspect('9012');
  expect(result.calls.slice(planned.calls.length)).not.toContain('.tfplan');
  expect(result.status).toBe(0);
  const checksum = createHash('sha256')
    .update(readFileSync(saved + '.txt.saved'))
    .digest('hex');
  expect(result.stdout).toContain(
    'Report generation 5678\nReceipt generation 9012\nReport SHA256 ' +
      checksum +
      '\n',
  );
  expect(result.stdout).not.toContain('canary');
  expect(inspect('9013').status).toBe(1);
  writeFileSync(saved + '.txt.saved', 'canary');
  const changed = inspect('9012');
  expect(changed.status).toBe(1);
  expect(changed.stdout + changed.stderr).not.toContain('canary');
});

test('staging rehearsal uses its own bootstrapped inventory without production output or zone IDs', () => {
  const { run, inventory } = fixture();
  const before = readFileSync(inventory, 'utf8');
  writeFileSync(
    inventory,
    before
      .replace(/"production":\{[^}]+\}/, '"production":{}')
      .replace(/"cloudflare":\{[^}]+\}/, '"cloudflare":{}'),
  );
  expect(run().status).toBe(0);
  const production = fixture('production');
  writeFileSync(production.inventory, readFileSync(inventory, 'utf8'));
  expect(production.run().status).toBe(1);
});
