import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { z } from 'zod';

const decimal = z.string().regex(/^[1-9][0-9]*$/);
const cloudflareId = z
  .string()
  .regex(/^[a-f0-9]{32}$/)
  .refine((id) => id !== '01010101010101010101010101010101');

// The operator can record a project number before bootstrap. Once the
// outputs arrive, review the complete set against that project's identity.
function project(projectId: string) {
  const base = z.strictObject({
    projectId: z.literal(projectId),
    region: z.literal('us-east1'),
  });
  const projectNumber = decimal.refine((number) => number !== '123456789012');
  return z.union([
    base.extend({ projectNumber: projectNumber.optional() }),
    base
      .extend({
        projectNumber,
        wifProvider: z.string(),
        tofuServiceAccount: z.literal(
          'tactus-tofu@' + projectId + '.iam.gserviceaccount.com',
        ),
        tofuPlanServiceAccount: z.literal(
          'tactus-tofu-plan@' + projectId + '.iam.gserviceaccount.com',
        ),
      })
      .refine(
        (p) =>
          p.wifProvider ===
          'projects/' +
            p.projectNumber +
            '/locations/global/workloadIdentityPools/github-actions/providers/github',
      ),
  ]);
}

const zone = z.strictObject({ zone: z.literal('jointactus.com') });
const inventory = z
  .strictObject({
    github: z.strictObject({
      repository: z.literal('tactus-project/tactus'),
      repositoryId: decimal.pipe(z.literal('1413816771')),
      ownerId: decimal.pipe(z.literal('374112408')),
    }),
    cloudflare: z.union([
      zone,
      zone
        .extend({
          accountId: cloudflareId,
          zoneId: cloudflareId,
        })
        .refine((c) => c.accountId !== c.zoneId),
    ]),
    staging: project('tactus-staging-518404'),
    production: project('tactus-518404'),
  })
  .refine(
    (i) =>
      i.staging.projectNumber === undefined ||
      i.staging.projectNumber !== i.production.projectNumber,
  );

test('the checked-in non-secret inventory matches the approved projects, region, zone and GitHub IDs', () => {
  const contents: unknown = JSON.parse(
    readFileSync('infra/environments.json', 'utf8'),
  );
  // Never echo unexpected inventory values in CI.
  expect(inventory.safeParse(contents).success).toBe(true);
});

// Synthetic test inputs only. No environment IDs are inferred from these.
const staging = {
  projectId: 'tactus-staging-518404',
  region: 'us-east1',
};
const production = {
  projectId: 'tactus-518404',
  region: 'us-east1',
};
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
  ['wrong region', { staging: { ...staging, region: 'us-east2' } }],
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
