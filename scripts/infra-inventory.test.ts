import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { deploymentInventory, inventory } from './infra-inventory.ts';
import { matchesPlanScope } from './infra-plan-scope.ts';

test('the checked-in non-secret inventory matches the approved projects, region, zone and GitHub IDs', () => {
  const contents: unknown = JSON.parse(
    readFileSync('infra/environments.json', 'utf8'),
  );
  // Never echo unexpected inventory values in CI.
  expect(inventory.safeParse(contents).success).toBe(true);
});

// Synthetic test inputs only. No environment IDs are inferred from these.
function environment(projectId: string) {
  const suffix = '@' + projectId + '.iam.gserviceaccount.com';
  return {
    projectId,
    region: 'us-east1',
    mailDomain:
      projectId === 'tactus-518404'
        ? 'mail.jointactus.com'
        : 'mail.staging.jointactus.com',
    sesOrgs: [],
    artifactRepository: 'us-east1-docker.pkg.dev/' + projectId + '/tactus',
    deployerServiceAccount: 'tactus-deployer' + suffix,
    apiServiceAccount: 'tactus-api' + suffix,
    workerServiceAccount: 'tactus-worker' + suffix,
    migratorServiceAccount: 'tactus-migrator' + suffix,
    dbAdminServiceAccount: 'tactus-db-admin' + suffix,
    mediaServiceAccount: 'tactus-media' + suffix,
  };
}
const staging = environment('tactus-staging-518404');
const production = environment('tactus-518404');
function bootstrapped(p: typeof staging, projectNumber: string) {
  return {
    ...p,
    projectNumber,
    wifProvider:
      'projects/' +
      projectNumber +
      '/locations/global/workloadIdentityPools/github-actions/providers/github',
    tofuServiceAccount:
      'tactus-tofu@' + p.projectId + '.iam.gserviceaccount.com',
    tofuPlanServiceAccount:
      'tactus-tofu-plan@' + p.projectId + '.iam.gserviceaccount.com',
  };
}
const before = {
  github: {
    repository: 'tactus-project/tactus',
    repositoryId: '1413816771',
    ownerId: '374112408',
  },
  cloudflare: { zone: 'jointactus.com' },
  aws: { accountId: '148452406534', region: 'us-east-1' },
  staging,
  production,
};
const after = {
  ...before,
  cloudflare: {
    ...before.cloudflare,
    accountId: 'a'.repeat(32),
    zoneId: 'b'.repeat(32),
  },
  staging: bootstrapped(staging, '111111111111'),
  production: bootstrapped(production, '222222222222'),
};

test('accepts an empty bootstrap, one project number, staged outputs and complete inventory', () => {
  for (const value of [
    before,
    {
      ...before,
      staging: { ...staging, projectNumber: after.staging.projectNumber },
    },
    { ...before, staging: after.staging },
    after,
  ]) {
    expect(inventory.safeParse(value).success).toBe(true);
  }
});

test.each([
  ['unknown keys', { alertEmail: 'admin@example.test' }],
  [
    'a credential in a nested object',
    { production: { ...production, password: 'fixture' } },
  ],
  ['wrong owner', { github: { ...before.github, ownerId: '12' } }],
  ['previous owner', { github: { ...before.github, ownerId: '23229242' } }],
  [
    'previous repository name',
    { github: { ...before.github, repository: 'richard-berg/tactus' } },
  ],
  [
    'numeric repository ID',
    { github: { ...before.github, repositoryId: 1413816771 } },
  ],
  [
    'foreign mail domain',
    { staging: { ...staging, mailDomain: production.mailDomain } },
  ],
  ['wrong region', { staging: { ...staging, region: 'us-east2' } }],
  [
    'a foreign registry',
    {
      staging: {
        ...staging,
        artifactRepository: production.artifactRepository,
      },
    },
  ],
  [
    'a foreign deployer',
    {
      production: {
        ...production,
        deployerServiceAccount: staging.deployerServiceAccount,
      },
    },
  ],
  [
    'a missing media account',
    { staging: { ...staging, mediaServiceAccount: undefined } },
  ],
  [
    'an API running as admin',
    {
      staging: { ...staging, apiServiceAccount: staging.dbAdminServiceAccount },
    },
  ],
  ['swapped project IDs', { staging: production, production: staging }],
  [
    'mock number',
    { production: { ...production, projectNumber: '123456789012' } },
  ],
  [
    'numeric project number',
    { staging: { ...staging, projectNumber: 111111111111 } },
  ],
  [
    'a duplicate number',
    { production: bootstrapped(production, after.staging.projectNumber) },
  ],
  [
    'incomplete outputs',
    { staging: { ...staging, wifProvider: after.staging.wifProvider } },
  ],
  [
    'a foreign WIF provider',
    {
      staging: { ...after.staging, wifProvider: after.production.wifProvider },
    },
  ],
  [
    'swapped service accounts',
    {
      production: {
        ...after.production,
        tofuPlanServiceAccount: after.production.tofuServiceAccount,
      },
    },
  ],
  [
    'a foreign apply account',
    {
      staging: {
        ...after.staging,
        tofuServiceAccount: after.production.tofuServiceAccount,
      },
    },
  ],
  [
    'missing zone ID',
    {
      cloudflare: {
        ...before.cloudflare,
        accountId: after.cloudflare.accountId,
      },
    },
  ],
  [
    'invalid account ID',
    { cloudflare: { ...after.cloudflare, accountId: 'short' } },
  ],
  [
    'mock account ID',
    {
      cloudflare: {
        ...after.cloudflare,
        accountId: '01010101010101010101010101010101',
      },
    },
  ],
  [
    'identical account and zone IDs',
    { cloudflare: { ...after.cloudflare, zoneId: after.cloudflare.accountId } },
  ],
] as const)('rejects %s', (_why, change) => {
  expect(inventory.safeParse({ ...after, ...change }).success).toBe(false);
});

test('deployment waits for both projects and Cloudflare and enforces the offline schema', () => {
  expect(deploymentInventory.safeParse(after).success).toBe(true);
  for (const value of [
    before,
    { ...after, staging: before.staging },
    { ...after, production: before.production },
    { ...after, cloudflare: before.cloudflare },
    {
      ...after,
      staging: { ...staging, projectNumber: after.staging.projectNumber },
    },
    {
      ...after,
      production: {
        ...after.production,
        wifProvider: after.staging.wifProvider,
      },
    },
  ]) {
    expect(deploymentInventory.safeParse(value).success).toBe(false);
  }
});

const first = {
  id: '01920000-0000-7000-8000-000000007f01',
  slug: 'synthetic-one',
};
const second = {
  id: '01920000-0000-7000-8000-000000007f02',
  slug: 'synthetic-two',
};

test('accepts listed SES orgs and separate off-zone domains', () => {
  expect(
    inventory.safeParse({
      ...before,
      staging: {
        ...staging,
        sesOrgs: [first, second],
        sesTestbedDomains: ['synthetic.test'],
      },
      production: { ...production, sesTestbedDomains: ['other.test'] },
    }).success,
  ).toBe(true);
});

test.each([
  ['missing list', undefined],
  ['non UUID', [{ ...first, id: '1234' }]],
  ['duplicate ID', [first, { ...second, id: first.id.toUpperCase() }]],
  ['duplicate slug', [first, { ...second, slug: first.slug }]],
  ['invalid slug', [{ ...first, slug: 'synthetic--one' }]],
  ['MAIL FROM conflict', [{ ...first, slug: 'bounce' }]],
  ['extra data', [{ ...first, address: 'canary@example.test' }]],
] as const)('rejects the SES org list with %s', (_why, sesOrgs) => {
  expect(
    inventory.safeParse({ ...before, staging: { ...staging, sesOrgs } })
      .success,
  ).toBe(false);
});

test.each([
  ['jointactus.com'],
  ['other.jointactus.com'],
  ['SYNTHETIC.test'],
  ['not a domain'],
  ['*.synthetic.test'],
  ['synthetic.test.'],
  ['127.0.0.1'],
  ['localhost'],
  ['duplicate.test', 'duplicate.test'],
  ['shared.test'],
  ['child.shared.test'],
  ['other.test', 'bounce.other.test'],
])(
  'rejects invalid or overlapping testbed domains (%s)',
  (...sesTestbedDomains) => {
    expect(
      inventory.safeParse({
        ...before,
        staging: { ...staging, sesTestbedDomains },
        production: { ...production, sesTestbedDomains: ['shared.test'] },
      }).success,
    ).toBe(false);
  },
);

test.each([
  { accountId: '111111111111' },
  { region: 'us-west-2' },
  { secret: 'canary' },
])('rejects foreign or unexpected AWS settings', (settings) => {
  expect(
    inventory.safeParse({ ...before, aws: { ...before.aws, ...settings } })
      .success,
  ).toBe(false);
});

type Root = 'staging' | 'production' | 'cloudflare';
function rehearsal(root: Root) {
  const project = root === 'staging' ? 'staging' : 'production';
  const environment = after[project];
  const main = 'c'.repeat(40);
  const saved = {
    root,
    commit: main,
    run: '123',
    attempt: '1',
    plan: '31',
    report: '32',
    receipt: '33',
  };
  const base = { main, saved, includesInherited: true, r2Admin: false };
  const job = {
    root,
    run: '123',
    attempt: '1',
    repositoryId: after.github.repositoryId,
    ownerId: after.github.ownerId,
    ref: 'refs/heads/main',
    workflowRef:
      'tactus-project/tactus/.github/workflows/infra-apply.yml@refs/heads/main',
    event: 'push',
    provider: environment.wifProvider,
  };
  const stem = root + '-' + main + '-123-1';
  const get = (extension: string, generation: string) => ({
    action: 'get',
    bucket: environment.projectId + '-tfplans',
    object: stem + extension,
    ifGenerationMatch: generation,
  });
  const report = get('.txt', '32');
  const receipt = get('.receipt', '33');
  const plan = get('.tfplan', '31');
  const reads = [plan, report, receipt];
  const create = reads.map((read) => ({
    ...read,
    action: 'create',
    ifGenerationMatch: '0',
  }));
  return {
    planner: {
      ...base,
      actor: {
        ...job,
        kind: 'plan',
        environment: 'infra-plan-' + project,
        account: environment.tofuPlanServiceAccount,
      },
      operations: [...create, ...reads],
    },
    reviewer: {
      ...base,
      actor: {
        kind: 'review',
        authenticated: true,
        via: 'browser',
        authorized: saved,
      },
      operations: [receipt, report],
    },
    apply: {
      ...base,
      actor: {
        ...job,
        kind: 'apply',
        environment: 'infra-' + project,
        account: environment.tofuServiceAccount,
        approved: saved,
        review: 'operator',
      },
      operations: reads,
    },
    report,
    plan,
  };
}

test.each(['staging', 'production', 'cloudflare'] as const)(
  '%s: only Plan creates saved objects, inspection excludes the plan and Apply is read only',
  (root) => {
    const { planner, reviewer, apply, plan, report } = rehearsal(root);
    const other = rehearsal(root === 'staging' ? 'production' : 'staging');
    for (const role of [planner, reviewer, apply]) {
      expect(matchesPlanScope(after, role)).toBe(true);
      expect(matchesPlanScope(before, role)).toBe(false);
      for (const patch of [
        { main: 'd'.repeat(40) },
        { includesInherited: false },
        { r2Admin: true },
        { saved: { ...role.saved, root: 'bootstrap-' + root } },
        { saved: { ...role.saved, attempt: '2' } },
        { saved: { ...role.saved, run: '124' } },
        { operations: role.operations.slice(1) },
        { operations: [...role.operations, plan] },
      ])
        expect(matchesPlanScope(after, { ...role, ...patch })).toBe(false);
      for (const replacement of [
        other.report,
        { ...report, object: 'cloudflare/' + report.object },
        { ...report, object: report.object + '.bak' },
        { ...report, object: report.object.replace(root, 'bootstrap') },
        { ...report, ifGenerationMatch: '99' },
        { ...report, action: 'create', ifGenerationMatch: '0' },
        ...['delete', 'list', 'restore', 'update'].map((action) => ({
          ...report,
          action,
        })),
        ...[
          'env/default.tfstate',
          'cloudflare/default.tfstate',
          'bootstrap/default.tflock',
        ].map((object) => ({
          ...report,
          object,
          bucket: report.bucket.replace('-tfplans', '-tfstate'),
        })),
      ]) {
        const operations = role.operations.map((op) =>
          op === report ? replacement : op,
        );
        expect(matchesPlanScope(after, { ...role, operations })).toBe(false);
      }
    }
    const actor = (patch: object) =>
      matchesPlanScope(after, {
        ...reviewer,
        actor: { ...reviewer.actor, ...patch },
      });
    expect(actor({ via: 'cli' })).toBe(true);
    expect(actor({ authenticated: false })).toBe(false);
    expect(actor({ authorized: other.apply.saved })).toBe(false);
    const overwrite = planner.operations.map((op) =>
      op.action === 'create' ? { ...op, ifGenerationMatch: '31' } : op,
    );
    expect(matchesPlanScope(after, { ...planner, operations: overwrite })).toBe(
      false,
    );
  },
);

test.each(['staging', 'production', 'cloudflare'] as const)(
  '%s: bind job, service account and exact approval before comparing operation scope',
  (root) => {
    const { planner, apply } = rehearsal(root);
    const other = rehearsal(root === 'staging' ? 'production' : 'staging');
    for (const role of [planner, apply]) {
      for (const patch of [
        { ref: 'refs/heads/pr' },
        { workflowRef: 'another-workflow' },
        { event: 'pull_request_target' },
        { run: '124' },
        { attempt: '2' },
        { root: root === 'production' ? 'cloudflare' : 'production' },
        { environment: undefined },
        { environment: 'preview' },
        { repositoryId: '111' },
        { ownerId: '111' },
        { provider: other.planner.actor.provider },
        { account: other.planner.actor.account },
        {
          account:
            role === planner ? apply.actor.account : planner.actor.account,
        },
      ])
        expect(
          matchesPlanScope(after, {
            ...role,
            actor: { ...role.actor, ...patch },
          }),
        ).toBe(false);
    }
    const actor = (patch: object) =>
      matchesPlanScope(after, {
        ...apply,
        actor: { ...apply.actor, ...patch },
      });
    expect(actor({ event: 'workflow_dispatch' })).toBe(true);
    expect(actor({ approved: undefined })).toBe(false);
    expect(actor({ review: 'unknown' })).toBe(false);
    expect(actor({ review: 'empty' })).toBe(root === 'staging');
    for (const key of ['plan', 'receipt', 'report', 'run', 'attempt']) {
      expect(actor({ approved: { ...apply.saved, [key]: '999' } })).toBe(false);
    }
  },
);

test('the inactive infrastructure template has no R2 credential path', () => {
  for (const path of ['infra/infra-apply.yml', 'infra/deploy.sh']) {
    const source = readFileSync(path, 'utf8');
    expect(/cloudflare_r2|\br2[_-]|workers_r2/i.test(source)).toBe(false);
  }
});
