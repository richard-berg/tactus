import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { deploymentInventory, inventory } from './infra-inventory.ts';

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
