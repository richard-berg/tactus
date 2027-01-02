import type { objectStoreFromEnv } from '@tactus/object-store';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import type { SecretManagerReader, SecretManagerWriter } from '@tactus/secrets';
import { vi } from 'vitest';
import { hostedImportStorage } from '../jobs/imports.ts';
import { createApiImports } from '../main.ts';

export function hostedFixture() {
  const target = {
    environment: 'staging' as const,
    projectId: 'synthetic-project',
    region: 'us-east1',
    accountId: 'a'.repeat(32),
  };
  const apiEnv = {
    TACTUS_ENV: target.environment,
    GOOGLE_CLOUD_PROJECT: target.projectId,
    TACTUS_SECRET_STORE: 'gcp',
    TACTUS_SECRET_REGION: target.region,
    TACTUS_S3_BUCKET_MEDIA: 'tactus-staging-media',
  };
  const workerEnv = {
    ...apiEnv,
    TACTUS_S3_REGION: 'auto',
    TACTUS_S3_ENDPOINT:
      'https://' + target.accountId + '.r2.cloudflarestorage.com',
    TACTUS_S3_BUCKET_IMPORTS: 'tactus-staging-imports',
    TACTUS_S3_ACCESS_KEY_ID: 'synthetic-worker',
    TACTUS_S3_SECRET_ACCESS_KEY: 'synthetic-worker-secret',
  };

  const versions = new Map<string, Uint8Array | null>();
  const missing = () =>
    Object.assign(new Error('Missing synthetic credential'), { code: 5 });
  const client = {
    createSecret: vi.fn<SecretManagerWriter['createSecret']>(
      ({ parent, secretId }) => {
        const resource = parent + '/secrets/' + secretId;
        if (versions.has(resource))
          return Promise.reject(new Error('Duplicate synthetic secret'));
        versions.set(resource, null);
        return Promise.resolve();
      },
    ),
    addSecretVersion: vi.fn<SecretManagerWriter['addSecretVersion']>(
      ({ parent, payload }) => {
        if (!versions.has(parent))
          return Promise.reject(new Error('Missing synthetic secret'));
        versions.set(parent, payload.data);
        return Promise.resolve();
      },
    ),
    deleteSecret: vi.fn<SecretManagerWriter['deleteSecret']>(({ name }) => {
      if (!versions.delete(name)) return Promise.reject(missing());
      return Promise.resolve();
    }),
  };
  const worker = {
    accessSecretVersion: vi.fn<SecretManagerReader['accessSecretVersion']>(
      ({ name }) => {
        const data = versions.get(name.replace(/\/versions\/latest$/, ''));
        if (!data) return Promise.reject(missing());
        return Promise.resolve([{ payload: { data } }]);
      },
    ),
  };

  const snapshots = createMemoryObjectStore();
  const openStore = vi.fn<typeof objectStoreFromEnv>(() => snapshots);
  const { secretWriter: writer } = createApiImports(apiEnv, { target, client });
  if (!writer) throw new Error('Expected synthetic writer');
  const { secrets: reader, objects } = hostedImportStorage(
    workerEnv,
    target,
    worker,
    openStore,
  );
  return {
    target,
    apiEnv,
    workerEnv,
    client,
    worker,
    snapshots,
    openStore,
    objects,
    secrets: { writer, reader, size: () => versions.size },
  };
}
