// Offline gates for #45. No cloud, GitHub or HTTP clients. See infra/README.md.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { type Clock, SystemClock } from '../packages/clock/src/index.ts';
import { checkCompatibility } from './release-compatibility.ts';
import { checkArtifact } from './deploy-artifact.ts';
import {
  deploymentInventory,
  inventory,
  stagingInventory,
} from './infra-inventory.ts';

const positiveId = z.string().regex(/^[1-9][0-9]*$/);
const sha = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .refine((id) => id !== '0'.repeat(40));
const revision = z
  .string()
  .max(63)
  .regex(/^tactus-api-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
const execution = z
  .string()
  .max(63)
  .regex(/^tactus-migrate-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);

// Only the trusted main collector can supply these checks. Never read them
// from the archive, trigger payload, tag message or candidate checkout.
const protectedTag = z
  .string()
  .regex(/^refs\/tags\/[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/)
  .refine(
    (tag) =>
      !tag.includes('..') && !tag.endsWith('.') && !tag.endsWith('.lock'),
  );
const imageDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const verifiedSource = z.strictObject({
  tag: protectedTag,
  kind: z.enum(['stable', 'prerelease']),
  authority: z.enum(['operator', 'authorized_agent']),
  protectedAgainstChanges: z.literal(true),
  workflow: sha,
  release: sha,
  verifiedMainAncestor: z.literal(true),
  requiredChecks: sha,
  scale: sha,
  digest: imageDigest,
  currentScan: imageDigest,
  // An explicit negative lookup is required for a new stable build.
  prior: z.union([
    z.null(),
    z.strictObject({
      tag: protectedTag,
      release: sha,
      digest: imageDigest,
      archive: imageDigest,
      sbom: imageDigest,
      protectedPrerelease: z.literal(true),
      verifiedProvenance: z.literal(true),
      verifiedSbom: z.literal(true),
      verifiedStaging: z.literal(true),
    }),
  ]),
  productionApproval: z.union([
    z.null(),
    z.strictObject({
      authority: z.literal('operator'),
      tag: protectedTag,
      release: sha,
      digest: imageDigest,
      runId: positiveId,
      attempt: positiveId,
    }),
  ]),
});

function selectCandidate(
  env: NodeJS.ProcessEnv,
  workflow: string,
  runId: string,
  attempt: string,
) {
  const proof = verifiedSource.parse(
    JSON.parse(env.RELEASE_EVIDENCE ?? 'null'),
  );
  const {
    release,
    tag,
    kind,
    authority,
    digest,
    prior,
    productionApproval: approval,
  } = proof;
  if (
    proof.workflow !== workflow ||
    proof.requiredChecks !== release ||
    proof.scale !== release ||
    proof.currentScan !== digest ||
    digest !== env.IMAGE_DIGEST ||
    (kind === 'stable' && authority !== 'operator') ||
    (prior &&
      (kind !== 'stable' ||
        prior.release !== release ||
        prior.digest !== digest ||
        prior.tag === tag)) ||
    (env.GITHUB_JOB === 'production' &&
      (kind !== 'stable' ||
        !approval ||
        approval.runId !== runId ||
        approval.attempt !== attempt ||
        approval.tag !== tag ||
        approval.release !== release ||
        approval.digest !== digest))
  )
    throw new Error('Release selection failed.');
  return {
    release,
    prior,
    selection: {
      workflow,
      tag,
      kind,
      authority,
      reusedFrom: prior?.tag ?? null,
    },
  };
}

function target(
  env: NodeJS.ProcessEnv,
  data: unknown,
  record: string,
  release: string,
  digest: string,
) {
  const environment = z.enum(['staging', 'production']).parse(env.GITHUB_JOB);
  if (
    env.TACTUS_STAGING_ENABLED !== 'true' ||
    env.ATTEST_RESULT !== 'success' ||
    env.ATTEST_RECORD !== record ||
    (environment === 'production' &&
      (env.TACTUS_PRODUCTION_ENABLED !== 'true' ||
        env.STAGING_RESULT !== 'success' ||
        env.STAGING_RECORD !== record))
  )
    throw new Error('Deployment prerequisites failed.');

  const project = (
    environment === 'staging' ? stagingInventory : deploymentInventory
  ).parse(data)[environment];
  if (!('wifProvider' in project)) throw new Error('Incomplete project.');
  const tag = 'sha-' + release.slice(0, 7);
  // The operator verifies this environment's runtime.apiUrl before enabling
  // releases. Never take a destination from a tag, probe or artifact.
  const apiUrl = z
    .string()
    .regex(/^https:\/\/[a-z0-9.-]+\.run\.app$/)
    .parse(env.APPROVED_API_URL);
  const host = z.hostname().parse(apiUrl.slice('https://'.length));
  const taggedHost = z.hostname().parse(tag + '---' + host);
  return {
    environment,
    projectId: project.projectId,
    region: project.region,
    wifProvider: project.wifProvider,
    deployerServiceAccount: project.deployerServiceAccount,
    image: project.artifactRepository + '/app@' + digest,
    release,
    tag,
    apiUrl,
    healthUrl: 'https://' + taggedHost + '/api/v1/health',
  };
}

// Compare the IDs from execute/deploy with the actual execution and the
// service read back AFTER the probe. A seven-character tag can be reused.
function promotion(
  plan: ReturnType<typeof target>,
  env: NodeJS.ProcessEnv,
  observed: unknown,
  clock: Clock,
) {
  const candidate = revision.parse(env.DEPLOYED_REVISION);
  const migrate = execution.parse(env.MIGRATE_EXECUTION);
  const base = 'projects/' + plan.projectId + '/locations/' + plan.region;
  const image = z.literal(plan.image);
  const { traffic, smoke } = z
    .strictObject({
      registryImage: image,
      migration: z.strictObject({
        name: z.literal(base + '/jobs/tactus-migrate/executions/' + migrate),
        image,
        succeeded: z.literal(true),
      }),
      service: z.literal(base + '/services/tactus-api'),
      apiUrl: z.literal(plan.apiUrl),
      latestCreatedRevision: z.literal(candidate),
      latestReadyRevision: z.literal(candidate),
      revision: z.strictObject({
        name: z.literal(candidate),
        image,
        release: z.literal(plan.release),
        ready: z.literal(true),
      }),
      traffic: z.array(
        z.strictObject({
          revision,
          tag: z.string().optional(),
          percent: z.int().min(0).max(100),
        }),
      ),
      smoke: z.strictObject({
        revision: z.literal(candidate),
        method: z.literal('GET'),
        url: z.literal(plan.healthUrl),
        redirects: z.literal(0),
        attempt: z.int().min(1).max(5),
        status: z.literal(200),
        // Accept JSON whitespace but reject extra or duplicate keys.
        body: z
          .string()
          .regex(
            /^[ \t\n\r]*\{[ \t\n\r]*"status"[ \t\n\r]*:[ \t\n\r]*"ok"[ \t\n\r]*\}[ \t\n\r]*$/,
          ),
        requestId: z.uuidv7().lowercase(),
      }),
    })
    .parse(observed);

  const tagged = traffic.filter((route) => route.tag === plan.tag);
  if (
    tagged.length !== 1 ||
    tagged[0]?.revision !== candidate ||
    traffic.some(
      (route) => route.revision === candidate && route.percent !== 0,
    ) ||
    traffic.reduce((total, route) => total + route.percent, 0) !== 100
  )
    throw new Error('Unexpected service traffic.');

  // apps/api/src/app.ts issues a fresh UUIDv7 per request. Its leading
  // 48 bits are Unix milliseconds (packages/db/src/uuid.ts). Fail closed
  // if clock skew puts the response outside this probe's interval.
  const started = Number(
    z
      .string()
      .regex(/^[1-9][0-9]{12}$/)
      .parse(env.SMOKE_STARTED_MS),
  );
  const received = Number.parseInt(
    smoke.requestId.replaceAll('-', '').slice(0, 12),
    16,
  );
  const now = clock.now().epochMilliseconds;
  if (received < started || received > now)
    throw new Error('Stale probe response.');

  return { tag: plan.tag, revision: candidate, migrateExecution: migrate };
}

export async function checkRelease(
  args: string[],
  env: NodeJS.ProcessEnv,
  data: unknown,
  clock: Clock,
  observed?: unknown,
) {
  const [gate, directory] = z
    .tuple([
      z.enum(['build', 'attest', 'target', 'promote']),
      z.string().min(1),
    ])
    .parse(args);
  const { github } = inventory.parse(data);
  const workflow = sha.parse(env.GITHUB_SHA);
  const main = 'refs/heads/main';
  if (
    env.GITHUB_REPOSITORY !== github.repository ||
    env.GITHUB_REPOSITORY_ID !== github.repositoryId ||
    env.GITHUB_REPOSITORY_OWNER_ID !== github.ownerId ||
    env.GITHUB_REF !== main ||
    env.GITHUB_WORKFLOW_REF !==
      github.repository + '/.github/workflows/deploy.yml@' + main ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.MAIN_SHA !== workflow ||
    env.CHECKOUT_SHA !== workflow
  )
    throw new Error('Unexpected deployment source.');

  const runId = positiveId.parse(env.GITHUB_RUN_ID);
  const attempt = positiveId.parse(env.GITHUB_RUN_ATTEMPT);
  const { release, selection, prior } = selectCandidate(
    env,
    workflow,
    runId,
    attempt,
  );
  const artifact = await checkArtifact(
    directory,
    env.IMAGE_DIGEST ?? '',
    github.repository,
    release,
  );
  if (
    prior &&
    (prior.archive !== artifact.archive || prior.sbom !== artifact.sbom)
  )
    throw new Error('Prerelease files changed.');
  const build = { runId, attempt, release, selection, ...artifact };
  // Compare with trusted outputs of successful jobs, never a record stored
  // in the downloaded artifact. Preserve the exact compact JSON between jobs.
  const record = JSON.stringify(build);
  if (gate !== 'build' && env.BUILD_RECORD !== record)
    throw new Error('Build record mismatch.');
  if (gate === 'build' || gate === 'attest') {
    if (env.GITHUB_JOB !== gate) throw new Error('Unexpected deployment job.');
    return build;
  }

  const plan = target(env, data, record, release, artifact.digest);
  checkCompatibility(
    gate,
    {
      environment: plan.environment,
      runId,
      attempt,
      target: { release, digest: artifact.digest },
    },
    JSON.parse(env.COMPATIBILITY_RECORD ?? 'null'),
    JSON.parse(env.OBSERVED_SCHEMA ?? 'null'),
  );
  if (gate === 'target') return plan;
  return { digest: artifact.digest, ...promotion(plan, env, observed, clock) };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const data: unknown = JSON.parse(
      readFileSync('infra/environments.json', 'utf8'),
    );
    const observed: unknown =
      args[0] === 'promote' ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
    const output = await checkRelease(
      args,
      process.env,
      data,
      new SystemClock(),
      observed,
    );
    console.log(JSON.stringify(output));
  } catch {
    // JSON, provider and validation diagnostics can contain arbitrary inputs.
    console.error('Deployment validation failed.');
    process.exitCode = 1;
  }
}
