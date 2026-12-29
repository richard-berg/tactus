import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { expect, inject, test, vi } from 'vitest';
import { startGarage } from './fixtures/garage.ts';
import {
  createS3ObjectStore,
  ObjectStoreError,
  objectStoreFromEnv,
} from './index.ts';
import { createAdapter } from './s3.ts';

test('loopback Garage pins SDK defaults and keeps region redirects off', async () => {
  vi.stubEnv('AWS_DEFAULTS_MODE', 'standard');
  const config = inject('garage');
  const local = createAdapter(config);
  const hosted = createAdapter({
    ...config,
    endpoint: 'https://storage.example.test',
  });
  function defaults({ client }: typeof local) {
    const mode = client.config.defaultsMode;
    return typeof mode === 'function' ? mode() : mode;
  }
  try {
    expect(await defaults(local)).toBe('legacy');
    expect(local.client.config.followRegionRedirects).toBe(false);
    expect(await defaults(hosted)).toBe('standard');
  } finally {
    local.client.destroy();
    hosted.client.destroy();
    vi.unstubAllEnvs();
  }
});

test('imports uses its own bucket from the environment', async () => {
  const config = inject('garage');
  const store = objectStoreFromEnv(
    {
      TACTUS_S3_ENDPOINT: config.endpoint,
      TACTUS_S3_REGION: config.region,
      TACTUS_S3_ACCESS_KEY_ID: config.accessKeyId,
      TACTUS_S3_SECRET_ACCESS_KEY: config.secretAccessKey,
      TACTUS_S3_BUCKET_IMPORTS: config.bucket,
      TACTUS_S3_IMPORTS_BUCKET: 'unprovisioned',
      TACTUS_S3_BUCKET_MEDIA: 'unprovisioned-media',
    },
    'imports',
  );
  await store.put('env/imports', Uint8Array.of(1));
  expect(await createS3ObjectStore(config).head('env/imports')).toEqual({
    size: 1,
  });
});

test.each(['imports', 'media'] as const)(
  'uses the Compose %s bucket',
  async (bucket) => {
    const config = inject('garage');
    const store = objectStoreFromEnv(
      {
        TACTUS_S3_ENDPOINT: config.endpoint,
        TACTUS_S3_REGION: config.region,
        TACTUS_S3_ACCESS_KEY_ID: config.accessKeyId,
        TACTUS_S3_SECRET_ACCESS_KEY: config.secretAccessKey,
        TACTUS_S3_IMPORTS_BUCKET:
          bucket === 'imports' ? config.bucket : 'unprovisioned',
        TACTUS_S3_MEDIA_BUCKET:
          bucket === 'media' ? config.bucket : 'unprovisioned',
      },
      bucket,
    );
    const key = `env/compose-${bucket}`;
    await store.put(key, Uint8Array.of(1));
    expect(await createS3ObjectStore(config).head(key)).toEqual({ size: 1 });
  },
);

test('each missing variable names only itself, never a value', () => {
  const env: NodeJS.ProcessEnv = {
    TACTUS_S3_ENDPOINT: canary('endpoint'),
    TACTUS_S3_REGION: canary('region'),
    TACTUS_S3_ACCESS_KEY_ID: canary('key-id'),
    TACTUS_S3_SECRET_ACCESS_KEY: canary('secret'),
    TACTUS_S3_BUCKET_MEDIA: canary('media'),
    TACTUS_S3_BUCKET_IMPORTS: canary('imports'),
  };
  for (const name of Object.keys(env)) {
    const bucket = name === 'TACTUS_S3_BUCKET_MEDIA' ? 'media' : 'imports';
    for (const value of [undefined, '']) {
      const incomplete = { ...env, [name]: value };
      expect(() => objectStoreFromEnv(incomplete, bucket)).toThrow(
        new Error(`Missing ${name}`),
      );
    }
  }
});

test('an oversized multipart write aborts the upload on Garage', async () => {
  const mib = 1024 * 1024;
  const { store, client } = createAdapter({
    ...inject('garage'),
    maxObjectBytes: 12 * mib,
  });
  const completed: string[] = [];
  client.middlewareStack.add(
    (next, context) => async (args) => {
      const result = await next(args);
      if (context.commandName) completed.push(context.commandName);
      return result;
    },
    { step: 'initialize' },
  );
  async function* oversized() {
    for (let i = 0; i < 12; i++) yield new Uint8Array(mib);
    // Trigger overflow only after a real part is on the server.
    await vi.waitFor(
      () => {
        expect(completed).toContain('UploadPartCommand');
      },
      { timeout: 10_000 },
    );
    yield Uint8Array.of(1);
  }
  const key = 'multipart/overflow';
  try {
    await expect(store.put(key, oversized())).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(completed).toContain('UploadPartCommand');
    expect(completed).toContain('AbortMultipartUploadCommand');
    expect(completed).not.toContain('CompleteMultipartUploadCommand');
    expect(await store.head(key)).toBeNull();
  } finally {
    client.destroy();
  }
});

test('SDK causes retain no response or reflected data', async () => {
  const { client, store } = createAdapter(inject('garage'));
  const marker = canary('reflected');
  const cause = Object.assign(new Error(marker), {
    $response: { body: marker },
    Key: marker,
    cause: new Error(marker),
  });
  client.middlewareStack.add(() => () => Promise.reject(cause), {
    step: 'initialize',
  });
  try {
    const error = await failure(store.get(`private/${marker}`));
    expect(error.cause).toBe(cause);
    expect(cause).not.toHaveProperty('$response');
    expectNoCanaries(error, [marker]);
  } finally {
    client.destroy();
  }
});

async function failure(operation: Promise<unknown>): Promise<ObjectStoreError> {
  try {
    await operation;
  } catch (error) {
    if (!(error instanceof ObjectStoreError)) throw error;
    expect(error.code).toBe('backend');
    return error;
  }
  throw new Error('Expected storage failure');
}

test('Garage outages never log keys, bodies or credentials', async () => {
  // This instance belongs to this test alone. The contract suite keeps its own.
  const { config, container } = await startGarage();
  const store = createS3ObjectStore(config);
  try {
    await store.put('probe', Uint8Array.of(1));
  } finally {
    await container.stop();
  }
  const capture = captureLogs();
  const log = createLogger({
    clock: new FixedClock(Temporal.Instant.from('2026-11-01T00:00:00Z')),
    destination: capture.destination,
    policy: redactionPolicy([]),
  });
  const keyMarker = canary('key');
  const bodyMarker = canary('body');
  const key = `private/${keyMarker}`;
  const prefix = `${key}/`;
  const operations = [
    store.put(key, Buffer.from(bodyMarker)),
    store.get(key),
    store.head(key),
    store.delete(key),
    store.list(prefix)[Symbol.asyncIterator]().next(),
    store.deletePrefix(prefix),
  ];
  const errors = await Promise.all(operations.map(failure));
  for (const err of errors) {
    log.error({ err }, 'Object storage request failed');
  }
  expect(capture.records()).toHaveLength(operations.length);
  expectNoCanaries(capture.text(), [
    keyMarker,
    bodyMarker,
    config.accessKeyId,
    config.secretAccessKey,
  ]);
}, 90_000);

test('a lost reply can report a failure after an overwrite commits', async () => {
  const config = inject('garage');
  const { client, store } = createAdapter(config);
  const reader = createS3ObjectStore(config);
  const key = 'overwrite/lost-reply';
  try {
    await reader.put(key, Uint8Array.of(1));
    client.middlewareStack.add(
      (next) => async (args) => {
        await next(args);
        throw new Error('Lost reply');
      },
      { step: 'initialize' },
    );
    await failure(store.put(key, Uint8Array.of(2, 3)));
    expect(await reader.head(key)).toEqual({ size: 2 });
  } finally {
    client.destroy();
  }
});
