import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { FixedClock, Temporal } from '../packages/clock/src/index.ts';
import { checkRelease } from './deploy-release.ts';
import { inventory } from './infra-inventory.ts';

const file: unknown = JSON.parse(
  readFileSync('infra/environments.json', 'utf8'),
);
const checked = inventory.safeParse(file);
if (!checked.success) throw new Error('Invalid inventory.');
const { github, staging, production } = checked.data;

function bootstrap(project: typeof staging, projectNumber: string) {
  const suffix = '@' + project.projectId + '.iam.gserviceaccount.com';
  return {
    ...project,
    projectNumber,
    wifProvider:
      'projects/' +
      projectNumber +
      '/locations/global/workloadIdentityPools/github-actions/providers/github',
    tofuServiceAccount: 'tactus-tofu' + suffix,
    tofuPlanServiceAccount: 'tactus-tofu-plan' + suffix,
  };
}
const complete = {
  ...checked.data,
  cloudflare: {
    zone: 'jointactus.com',
    accountId: 'a'.repeat(32),
    zoneId: 'b'.repeat(32),
  },
  staging: bootstrap(staging, '111111111111'),
  production: bootstrap(production, '222222222222'),
};
const release = 'a'.repeat(40);
const workflow = 'c'.repeat(40);
const apiUrl = 'https://synthetic-staging.run.app';
const requestMs = 0x019200000000;
const clock = new FixedClock(
  Temporal.Instant.fromEpochMilliseconds(requestMs + 1000),
);

function hash(bytes: Buffer | string) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

function fixture(change = '') {
  const dir = mkdtempSync(join(tmpdir(), 'tactus-image-'));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const blobs = join(dir, 'blobs/sha256');
  mkdirSync(blobs, { recursive: true });
  function blob(kind: string, contents: unknown) {
    const text = JSON.stringify(contents);
    const digest = hash(text);
    writeFileSync(
      join(blobs, digest.slice(7)),
      change === kind ? text.toUpperCase() : text,
    );
    return {
      mediaType: 'application/vnd.oci.image.' + kind + '.v1+json',
      size: Buffer.byteLength(text),
      digest,
    };
  }
  const config = blob('config', {
    config: {
      Labels: {
        'org.opencontainers.image.revision':
          change === 'revision' ? 'b'.repeat(40) : release,
        'org.opencontainers.image.source':
          'https://github.com/' +
          (change === 'source' ? 'other/repo' : github.repository),
      },
    },
  });
  const manifest = blob('manifest', {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config,
    layers: [blob('layer', 'synthetic')],
  });
  writeFileSync(
    join(dir, 'index.json'),
    JSON.stringify({
      schemaVersion: 2,
      manifests: change === 'duplicate' ? [manifest, manifest] : [manifest],
    }),
  );
  execFileSync('tar', ['-cf', 'app.oci.tar', 'index.json', 'blobs'], {
    cwd: dir,
    env: { PATH: process.env.PATH },
  });
  const { digest } = manifest;
  const sbom = JSON.stringify({
    SPDXID: 'SPDXRef-DOCUMENT',
    spdxVersion: 'SPDX-2.3',
  });
  writeFileSync(join(dir, 'digest.txt'), digest + '\n');
  writeFileSync(join(dir, 'sbom.spdx.json'), sbom);
  const selection = {
    workflow,
    tag: 'refs/tags/v1.0.0',
    kind: 'stable',
    authority: 'operator',
    reusedFrom: null,
  };
  const evidence = {
    workflow,
    tag: selection.tag,
    kind: selection.kind,
    authority: selection.authority,
    protectedAgainstChanges: true,
    release,
    verifiedMainAncestor: true,
    requiredChecks: release,
    scale: release,
    digest,
    currentScan: digest,
    prior: null,
    productionApproval: {
      authority: 'operator',
      tag: selection.tag,
      release,
      digest,
      runId: '123',
      attempt: '1',
    },
  };
  const build = {
    runId: '123',
    attempt: '1',
    release,
    selection,
    digest,
    archive: hash(readFileSync(join(dir, 'app.oci.tar'))),
    sbom: hash(sbom),
  };
  const record = JSON.stringify(build);
  const previousStable = { release: 'b'.repeat(40), digest: hash('stable') };
  const target = { release, digest };
  const before = { worker: [hash('worker')], application: [hash('migration')] };
  const compatibility = {
    environment: 'staging',
    runId: build.runId,
    attempt: build.attempt,
    target,
    before,
    after: before,
    previousStable,
    supported: [previousStable],
    retirements: [],
    verified: [previousStable, target],
    rehearsal: {
      from: before,
      to: before,
      migrator: target,
      passed: [previousStable, target],
    },
  };
  const env = {
    OBSERVED_SCHEMA: JSON.stringify(before),
    GITHUB_REPOSITORY: github.repository,
    GITHUB_REPOSITORY_ID: github.repositoryId,
    GITHUB_REPOSITORY_OWNER_ID: github.ownerId,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF:
      github.repository + '/.github/workflows/deploy.yml@refs/heads/main',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    RELEASE_EVIDENCE: JSON.stringify(evidence),
    GITHUB_JOB: 'staging',
    GITHUB_RUN_ID: build.runId,
    GITHUB_RUN_ATTEMPT: build.attempt,
    GITHUB_SHA: workflow,
    MAIN_SHA: workflow,
    CHECKOUT_SHA: workflow,
    TACTUS_STAGING_ENABLED: 'true',
    TACTUS_PRODUCTION_ENABLED: 'true',
    IMAGE_DIGEST: digest,
    BUILD_RECORD: record,
    ATTEST_RESULT: 'success',
    ATTEST_RECORD: record,
    STAGING_RESULT: 'success',
    STAGING_RECORD: record,
    APPROVED_API_URL: apiUrl,
    DEPLOYED_REVISION: 'tactus-api-00002-xyz',
    MIGRATE_EXECUTION: 'tactus-migrate-abc12',
    SMOKE_STARTED_MS: String(requestMs - 1),
  };
  function check(
    gate: string,
    overrides: NodeJS.ProcessEnv = {},
    observed?: unknown,
    data: unknown = complete,
  ) {
    return checkRelease(
      [gate, dir],
      {
        ...env,
        COMPATIBILITY_RECORD: JSON.stringify({
          ...compatibility,
          environment: overrides.GITHUB_JOB ?? env.GITHUB_JOB,
        }),
        ...overrides,
      },
      data,
      clock,
      observed,
    );
  }
  return { check, dir, env, build, evidence };
}

test('the build and attest jobs check the same single manifest, config labels, archive and SPDX bytes', async () => {
  const { check, build } = fixture();
  for (const job of ['build', 'attest']) {
    await expect(
      check(job, { GITHUB_JOB: job }, undefined, file),
    ).resolves.toEqual(build);
  }
  for (const change of [
    'config',
    'manifest',
    'duplicate',
    'revision',
    'source',
  ]) {
    await expect(
      fixture(change).check('build', { GITHUB_JOB: 'build' }),
    ).rejects.toThrow();
  }
});

test('only the protected, previously checked main ancestor supplies candidate bytes', async () => {
  const { check, evidence, build } = fixture();
  expect(workflow).not.toBe(release);
  expect(await check('build', { GITHUB_JOB: 'build' })).toEqual(build);
  for (const patch of [
    { tag: 'refs/heads/main' },
    { tag: 'refs/tags/..' },
    { authority: 'authorized_agent' },
    { verifiedMainAncestor: false },
    { protectedAgainstChanges: false },
    { workflow: release },
    { scale: workflow },
    { requiredChecks: workflow },
    { currentScan: 'sha256:' + '2'.repeat(64) },
    { release: workflow },
  ]) {
    await expect(
      check('build', {
        GITHUB_JOB: 'build',
        RELEASE_EVIDENCE: JSON.stringify({ ...evidence, ...patch }),
      }),
    ).rejects.toThrow();
  }
  for (const patch of [
    { GITHUB_EVENT_NAME: 'push' },
    { RELEASE_EVIDENCE: '' },
    { CHECKOUT_SHA: release },
  ]) {
    await expect(check('target', patch)).rejects.toThrow();
  }
});

test('an authorized prerelease may reach staging only, even with a successful staging record', async () => {
  const { check, evidence, build } = fixture();
  const selection = {
    ...build.selection,
    kind: 'prerelease',
    tag: 'refs/tags/v1.0.0-rc.1',
    authority: 'authorized_agent',
  };
  const record = JSON.stringify({ ...build, selection });
  const request = {
    RELEASE_EVIDENCE: JSON.stringify({
      ...evidence,
      kind: selection.kind,
      tag: selection.tag,
      authority: selection.authority,
      productionApproval: {
        ...evidence.productionApproval,
        tag: selection.tag,
      },
    }),
    BUILD_RECORD: record,
    ATTEST_RECORD: record,
    STAGING_RECORD: record,
  };
  await expect(check('target', request)).resolves.toMatchObject({
    environment: 'staging',
    release,
  });
  await expect(
    check('target', { ...request, GITHUB_JOB: 'production' }),
  ).rejects.toThrow();
});

test('stable promotion reuses verified bytes and requires fresh approval of this attempt', async () => {
  const { check, evidence, build } = fixture();
  const prior = {
    tag: 'refs/tags/v1.0.0-rc.1',
    release,
    digest: build.digest,
    archive: build.archive,
    sbom: build.sbom,
    protectedPrerelease: true,
    verifiedProvenance: true,
    verifiedSbom: true,
    verifiedStaging: true,
  };
  const record = JSON.stringify({
    ...build,
    selection: { ...build.selection, reusedFrom: prior.tag },
  });
  const promote = (patch: Record<string, unknown>) =>
    check('target', {
      GITHUB_JOB: 'production',
      BUILD_RECORD: record,
      ATTEST_RECORD: record,
      STAGING_RECORD: record,
      RELEASE_EVIDENCE: JSON.stringify({ ...evidence, prior, ...patch }),
    });
  await expect(promote({})).resolves.toMatchObject({
    environment: 'production',
    release,
  });
  for (const changed of [
    { digest: 'sha256:' + 'a'.repeat(64) },
    { release: workflow },
    { protectedPrerelease: false },
    { verifiedProvenance: false },
    { verifiedSbom: false },
    { verifiedStaging: false },
  ]) {
    await expect(
      promote({ prior: { ...prior, ...changed } }),
    ).rejects.toThrow();
  }
  for (const productionApproval of [
    null,
    { ...evidence.productionApproval, attempt: '2' },
    { ...evidence.productionApproval, authority: 'authorized_agent' },
    { ...evidence.productionApproval, tag: prior.tag },
  ])
    await expect(promote({ productionApproval })).rejects.toThrow();
  await expect(promote({ prior: null })).rejects.toThrow();
});

test('the first promotion gate checks previously verified archive and SBOM bytes', async () => {
  for (const file of ['app.oci.tar', 'sbom.spdx.json']) {
    const { check, evidence, build, dir } = fixture();
    const prior = {
      tag: 'refs/tags/v1.0.0-rc.1',
      release,
      digest: build.digest,
      archive: build.archive,
      sbom: build.sbom,
      protectedPrerelease: true,
      verifiedProvenance: true,
      verifiedSbom: true,
      verifiedStaging: true,
    };
    const promote = () =>
      check('build', {
        GITHUB_JOB: 'build',
        RELEASE_EVIDENCE: JSON.stringify({ ...evidence, prior }),
      });
    await expect(promote()).resolves.toMatchObject({ digest: build.digest });
    appendFileSync(join(dir, file), ' ');
    await expect(promote()).rejects.toThrow('Prerelease files changed.');
  }
});

test('rejects changed files even if the manifest remains unchanged', async () => {
  for (const name of ['digest.txt', 'app.oci.tar', 'sbom.spdx.json']) {
    const { dir, check } = fixture();
    appendFileSync(join(dir, name), ' ');
    await expect(check('attest', { GITHUB_JOB: 'attest' })).rejects.toThrow();
  }
});

test('rejects stale main, wrong identities, invalid digests and artifacts of other runs or attempts', async () => {
  const { check } = fixture();
  for (const patch of [
    { OBSERVED_SCHEMA: undefined },
    {
      OBSERVED_SCHEMA: JSON.stringify({
        worker: [hash('worker')],
        application: [hash('different schema')],
      }),
    },
    { COMPATIBILITY_RECORD: undefined },
    { COMPATIBILITY_RECORD: '{}' },
    { MAIN_SHA: 'b'.repeat(40) },
    { CHECKOUT_SHA: '' },
    { GITHUB_SHA: release.slice(0, 7) },
    { GITHUB_REF: 'refs/tags/main' },
    {
      GITHUB_WORKFLOW_REF:
        github.repository + '/.github/workflows/ci.yml@refs/heads/main',
    },
    { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_REPOSITORY: 'other/repo' },
    { GITHUB_REPOSITORY_ID: '111' },
    { GITHUB_REPOSITORY_OWNER_ID: '222' },
    { GITHUB_JOB: 'preview' },
    { GITHUB_RUN_ID: '124' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_RUN_ID: '0' },
    { GITHUB_RUN_ATTEMPT: '1\n' },
    { IMAGE_DIGEST: 'sha256:' + 'a'.repeat(64) },
    { IMAGE_DIGEST: 'app:latest' },
    { BUILD_RECORD: '' },
    { ATTEST_RECORD: 'stale' },
    { ATTEST_RESULT: 'skipped' },
  ])
    await expect(check('target', patch)).rejects.toThrow();
});

test('only exact true enables a runtime and production requires staging with the same artifact', async () => {
  const { check } = fixture();
  for (const stage of ['true', 'false']) {
    for (const prod of ['true', 'false']) {
      for (const job of ['staging', 'production']) {
        const result = check('target', {
          GITHUB_JOB: job,
          TACTUS_STAGING_ENABLED: stage,
          TACTUS_PRODUCTION_ENABLED: prod,
        });
        if (stage === 'true' && (job === 'staging' || prod === 'true'))
          await expect(result).resolves.toMatchObject({ environment: job });
        else await expect(result).rejects.toThrow();
      }
    }
  }
  for (const patch of [
    { TACTUS_STAGING_ENABLED: undefined },
    { TACTUS_STAGING_ENABLED: 'TRUE' },
    { TACTUS_PRODUCTION_ENABLED: 'true ' },
    { STAGING_RECORD: 'stale' },
    { STAGING_RESULT: 'failure' },
  ])
    await expect(
      check('target', { GITHUB_JOB: 'production', ...patch }),
    ).rejects.toThrow();
});

test('each environment uses its approved origin, WIF, account and own registry with the same digest', async () => {
  const { check, build } = fixture();
  for (const job of ['staging', 'production'] as const) {
    const project = complete[job];
    const origin = 'https://synthetic-' + job + '.run.app';
    await expect(
      check('target', {
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_JOB: job,
        APPROVED_API_URL: origin,
      }),
    ).resolves.toEqual({
      environment: job,
      projectId: project.projectId,
      region: project.region,
      deployerServiceAccount: project.deployerServiceAccount,
      wifProvider: project.wifProvider,
      image: project.artifactRepository + '/app@' + build.digest,
      release,
      tag: 'sha-aaaaaaa',
      apiUrl: origin,
      healthUrl:
        'https://sha-aaaaaaa---synthetic-' + job + '.run.app/api/v1/health',
    });
  }
  const withoutCloudflare = {
    ...complete,
    cloudflare: { zone: 'jointactus.com' },
  };
  const stagingOnly = { ...withoutCloudflare, production };
  await expect(
    check('target', {}, undefined, stagingOnly),
  ).resolves.toMatchObject({ environment: 'staging' });
  await expect(
    check('target', { GITHUB_JOB: 'production' }, undefined, stagingOnly),
  ).rejects.toThrow();
  for (const data of [
    { ...complete, production: staging },
    {
      ...complete,
      staging: {
        ...complete.staging,
        artifactRepository: production.artifactRepository,
      },
    },
  ])
    await expect(check('target', {}, undefined, data)).rejects.toThrow();
  for (const origin of [
    undefined,
    'http://synthetic.run.app',
    'https://user@synthetic.run.app',
    apiUrl + '.example.test',
    apiUrl + ':443',
    apiUrl + '/path',
    apiUrl + '?query',
    apiUrl + '#fragment',
  ])
    await expect(
      check('target', { APPROVED_API_URL: origin }),
    ).rejects.toThrow();
});

function promotion() {
  const { check, build, env } = fixture();
  const base = 'projects/' + staging.projectId + '/locations/' + staging.region;
  const image = staging.artifactRepository + '/app@' + build.digest;
  const candidate = env.DEPLOYED_REVISION;
  const tag = 'sha-aaaaaaa';
  const previous = { revision: 'tactus-api-00001-abc', percent: 100 };
  const tagged = { revision: candidate, tag, percent: 0 };
  const observed = {
    registryImage: image,
    migration: {
      name: base + '/jobs/tactus-migrate/executions/' + env.MIGRATE_EXECUTION,
      image,
      succeeded: true,
    },
    service: base + '/services/tactus-api',
    apiUrl,
    latestCreatedRevision: candidate,
    latestReadyRevision: candidate,
    revision: { name: candidate, image, release, ready: true },
    traffic: [previous, tagged],
    smoke: {
      revision: candidate,
      method: 'GET',
      url: 'https://sha-aaaaaaa---synthetic-staging.run.app/api/v1/health',
      redirects: 0,
      attempt: 5,
      status: 200,
      body: '{ "status": "ok" }\n',
      requestId: '01920000-0000-7000-8000-000000007f01',
    },
  };
  return { check, build, env, previous, tagged, observed };
}

test('only the healthy tagged revision with zero traffic can be promoted after a successful migration', async () => {
  const { check, env, build, previous, tagged, observed } = promotion();
  await expect(check('promote', {}, observed)).resolves.toEqual({
    tag: tagged.tag,
    revision: tagged.revision,
    migrateExecution: env.MIGRATE_EXECUTION,
    digest: build.digest,
  });
  const { migration, revision } = observed;
  for (const patch of [
    { registryImage: 'app:latest' },
    { migration: { ...migration, succeeded: false } },
    { migration: { ...migration, name: migration.name + 'b' } },
    { migration: { ...migration, image: 'app:other' } },
    {
      service: observed.service.replace(
        staging.projectId,
        production.projectId,
      ),
    },
    { apiUrl: 'https://other.run.app' },
    { latestCreatedRevision: previous.revision },
    { latestReadyRevision: previous.revision },
    { revision: { ...revision, ready: false } },
    { revision: { ...revision, image: 'app:latest' } },
    { revision: { ...revision, release: 'aaaaaaa' + 'b'.repeat(33) } },
    { traffic: [previous] },
    { traffic: [previous, tagged, tagged] },
    { traffic: [previous, { ...tagged, revision: previous.revision }] },
    {
      traffic: [
        { ...previous, percent: 90 },
        tagged,
        { revision: tagged.revision, percent: 10 },
      ],
    },
  ])
    await expect(
      check('promote', {}, { ...observed, ...patch }),
    ).rejects.toThrow();
  for (const patch of [
    { MIGRATE_EXECUTION: 'tactus-migrate-abc12\ncanary' },
    { DEPLOYED_REVISION: 'tactus-api-../../other' },
    { DEPLOYED_REVISION: previous.revision },
    { GITHUB_JOB: 'production' },
    { OBSERVED_SCHEMA: undefined },
    {
      OBSERVED_SCHEMA: JSON.stringify({
        worker: [hash('worker')],
        application: [hash('different schema')],
      }),
    },
    { COMPATIBILITY_RECORD: undefined },
    { COMPATIBILITY_RECORD: '{}' },
    { MAIN_SHA: 'b'.repeat(40) },
    { SMOKE_STARTED_MS: String(requestMs + 1) },
    { SMOKE_STARTED_MS: '1' },
  ])
    await expect(check('promote', patch, observed)).rejects.toThrow();
});

test('rejects wrong or redirected probes, non-200 statuses, stale or malformed UUIDv7s and ambiguous bodies', async () => {
  const { check, previous, observed } = promotion();
  for (const patch of [
    { revision: previous.revision },
    { method: 'POST' },
    { url: apiUrl + '/api/v1/health' },
    { url: observed.smoke.url + '?query' },
    { redirects: 1 },
    { attempt: 6 },
    { status: 204 },
    { status: '200' },
    { status: 503 },
    { requestId: undefined },
    { requestId: '01920000-0000-4000-8000-000000007f01' },
    { requestId: '01920000-0000-7000-8000-000000007F01' },
    { requestId: '01920000-0000-7000-8000-000000007f01, canary' },
    { requestId: '01920000-ffff-7000-8000-000000007f01' },
    { requestId: '0191ffff-0000-7000-8000-000000007f01' },
    { body: 'ok' },
    { body: '{"status":"error"}' },
    { body: '{"status":"ok","details":"canary"}' },
    { body: '{"status":"bad","status":"ok"}' },
  ]) {
    const smoke = { ...observed.smoke, ...patch };
    await expect(
      check('promote', {}, { ...observed, smoke }),
    ).rejects.toThrow();
  }
});

test('CLI prints one build record and suppresses raw validation and parser diagnostics', () => {
  const { dir, env, build } = fixture();
  function cli(gate: string, patch: NodeJS.ProcessEnv, input = '') {
    return spawnSync(
      process.execPath,
      ['scripts/deploy-release.ts', gate, dir],
      {
        env: { ...env, ...patch },
        input,
        encoding: 'utf8',
      },
    );
  }
  expect(cli('build', { GITHUB_JOB: 'build' })).toMatchObject({
    status: 0,
    stdout: JSON.stringify(build) + '\n',
    stderr: '',
  });
  for (const result of [
    cli('promote', {}, '{"canary":'),
    cli('target', { GITHUB_RUN_ID: 'canary' }),
  ]) {
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('Deployment validation failed.\n');
  }
});
