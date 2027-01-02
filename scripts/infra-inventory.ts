import { readFileSync } from 'node:fs';
import { z } from 'zod';
// This CLI runs directly under Node before any package build.
import { OrgSlug } from '../packages/domain/src/people/org-slug.ts';

const sesOrgs = z
  .array(
    z.strictObject({
      id: z.uuid(),
      // bounce.<mailDomain> already receives the platform's MAIL FROM traffic.
      slug: OrgSlug.refine((slug) => slug !== 'bounce'),
    }),
  )
  .refine(
    (orgs) =>
      new Set(orgs.map(({ id }) => id.toLowerCase())).size === orgs.length &&
      new Set(orgs.map(({ slug }) => slug)).size === orgs.length,
  );

// Leave room for a 32-character Easy DKIM token and "._domainkey.".
const testbedDomain = z
  .hostname()
  .max(209)
  .refine(
    (name) =>
      name === name.toLowerCase() &&
      name.includes('.') &&
      !name.endsWith('.') &&
      !z.ipv4().safeParse(name).success &&
      name !== 'jointactus.com' &&
      !name.endsWith('.jointactus.com'),
  );

const decimal = z.string().regex(/^[1-9][0-9]*$/);
const cloudflareId = z
  .string()
  .regex(/^[a-f0-9]{32}$/)
  .refine((id) => id !== '01010101010101010101010101010101');

// The operator can record a project number before bootstrap. Once the
// outputs arrive, review the complete set against that project's identity.
function project(projectId: string) {
  const account = (purpose: string) =>
    z.literal(
      'tactus-' + purpose + '@' + projectId + '.iam.gserviceaccount.com',
    );
  const base = z.strictObject({
    projectId: z.literal(projectId),
    region: z.literal('us-east1'),
    mailDomain: z.literal(
      projectId === 'tactus-518404'
        ? 'mail.jointactus.com'
        : 'mail.staging.jointactus.com',
    ),
    sesOrgs,
    sesTestbedDomains: z.array(testbedDomain).optional(),
    artifactRepository: z.literal(
      'us-east1-docker.pkg.dev/' + projectId + '/tactus',
    ),
    deployerServiceAccount: account('deployer'),
    apiServiceAccount: account('api'),
    workerServiceAccount: account('worker'),
    migratorServiceAccount: account('migrator'),
    dbAdminServiceAccount: account('db-admin'),
    mediaServiceAccount: account('media'),
  });
  const projectNumber = decimal.refine((number) => number !== '123456789012');
  return z.union([
    base.extend({ projectNumber: projectNumber.optional() }),
    base
      .extend({
        projectNumber,
        wifProvider: z.string(),
        tofuServiceAccount: account('tofu'),
        tofuPlanServiceAccount: account('tofu-plan'),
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
export const inventory = z
  .strictObject({
    github: z.strictObject({
      repository: z.literal('tactus-project/tactus'),
      repositoryId: decimal.pipe(z.literal('1413816771')),
      ownerId: decimal.pipe(z.literal('374112408')),
    }),
    aws: z.strictObject({
      accountId: z.literal('148452406534'),
      region: z.literal('us-east-1'),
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
  .refine(({ staging, production }) => {
    // SES domain identities cover subdomains in the shared account.
    const domains = [
      ...(staging.sesTestbedDomains ?? []),
      ...(production.sesTestbedDomains ?? []),
    ];
    return domains.every((domain, index) =>
      domains.every(
        (parent, other) =>
          index === other ||
          (domain !== parent && !domain.endsWith('.' + parent)),
      ),
    );
  })
  .refine(
    (i) =>
      i.staging.projectNumber === undefined ||
      i.staging.projectNumber !== i.production.projectNumber,
  );

// The staging rehearsal has no production or Cloudflare credential dependency.
export const stagingInventory = inventory.refine(
  (i) => 'wifProvider' in i.staging,
);

// A full rollout still requires both sets of reviewed outputs and both IDs.
export const deploymentInventory = inventory.refine(
  (i) =>
    'accountId' in i.cloudflare &&
    'wifProvider' in i.staging &&
    'wifProvider' in i.production,
);

if (import.meta.main) {
  try {
    const contents: unknown = JSON.parse(
      readFileSync('infra/environments.json', 'utf8'),
    );
    const scope = z.enum(['staging', 'all']).parse(process.argv[2] ?? 'all');
    (scope === 'staging' ? stagingInventory : deploymentInventory).parse(
      contents,
    );
  } catch {
    console.error('Expected complete, valid deployment inventory.');
    process.exitCode = 1;
  }
}
