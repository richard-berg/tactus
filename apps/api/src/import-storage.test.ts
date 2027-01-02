import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { expect, expectTypeOf, test } from 'vitest';
import { hostedFixture } from './fixtures/hosted-imports.ts';
import { hostedImportStorage } from './jobs/imports.ts';
import { createApiImports } from './main.ts';

test('only the worker receives the independently pinned imports bucket and credential reader', () => {
  const { apiEnv, workerEnv, target, client, worker, openStore, secrets } =
    hostedFixture();
  expectTypeOf(secrets.writer).not.toHaveProperty('get');
  expectTypeOf(secrets.reader).not.toHaveProperty('put');
  expectTypeOf(secrets.reader).not.toHaveProperty('destroy');
  expect(Object.keys(secrets.writer).sort()).toEqual(['destroy', 'put']);
  expect(Object.keys(secrets.reader)).toEqual(['get']);
  expect(openStore).toHaveBeenCalledExactlyOnceWith(
    {
      TACTUS_S3_BUCKET_IMPORTS: 'tactus-staging-imports',
      TACTUS_S3_ENDPOINT: workerEnv.TACTUS_S3_ENDPOINT,
      TACTUS_S3_REGION: 'auto',
      TACTUS_S3_ACCESS_KEY_ID: 'synthetic-worker',
      TACTUS_S3_SECRET_ACCESS_KEY: 'synthetic-worker-secret',
    },
    'imports',
  );
  const api = (change: NodeJS.ProcessEnv) =>
    createApiImports({ ...apiEnv, ...change }, { target, client });
  const prepare = (change: NodeJS.ProcessEnv) =>
    hostedImportStorage({ ...workerEnv, ...change }, target, worker, openStore);
  const marker = canary('invalid-hosted-setting');
  const denied = (attempt: () => unknown) => {
    try {
      attempt();
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expectNoCanaries(error, [marker]);
      return;
    }
    throw new Error('Unexpected hosted imports configuration');
  };
  const combined = { ...client, ...worker };
  denied(() => createApiImports(apiEnv, { target, client: combined }));
  denied(() => hostedImportStorage(workerEnv, target, combined, openStore));
  denied(() => createApiImports(apiEnv));
  denied(() => api(workerEnv));
  denied(() => api({ TACTUS_S3_IMPORTS_BUCKET: marker }));
  for (const change of [
    { TACTUS_ENV: 'preview' },
    { TACTUS_ENV: 'production' },
    { TACTUS_ENV: undefined },
    { TACTUS_SECRET_STORE: 'file' },
    { TACTUS_S3_BUCKET_MEDIA: 'tactus-staging-imports' },
    { TACTUS_S3_BUCKET_MEDIA: 'tactus-production-media' },
    { TACTUS_S3_MEDIA_BUCKET: marker },
    { TACTUS_SECRETS_DIR: marker },
    { TACTUS_SECRETS_KEY: marker },
    { TACTUS_SECRET_REGION: 'us-west1' },
    { GOOGLE_CLOUD_PROJECT: 'different-project' },
  ]) {
    denied(() => api(change));
    denied(() => prepare(change));
  }
  for (const change of [
    { TACTUS_S3_ENDPOINT: workerEnv.TACTUS_S3_ENDPOINT + '.example.test' },
    {
      TACTUS_S3_ENDPOINT: workerEnv.TACTUS_S3_ENDPOINT.replace(
        target.accountId,
        'b'.repeat(32),
      ),
    },
    { TACTUS_S3_BUCKET_IMPORTS: 'tactus-production-imports' },
    { TACTUS_S3_BUCKET_IMPORTS: 'tactus-staging-media' },
    { TACTUS_S3_IMPORTS_BUCKET: marker },
    { TACTUS_S3_REGION: 'garage' },
    { TACTUS_S3_ACCESS_KEY_ID: undefined },
    { TACTUS_S3_SECRET_ACCESS_KEY: '' },
    { AWS_ENDPOINT_URL: marker },
  ])
    denied(() => prepare(change));
  expect(openStore).toHaveBeenCalledTimes(1);
  expect(client.createSecret).not.toHaveBeenCalled();
  expect(worker.accessSecretVersion).not.toHaveBeenCalled();
});
