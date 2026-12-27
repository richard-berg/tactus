import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestGuardedClient } from '@tactus/http-guard/testing';
import { GenericContainer, Wait } from 'testcontainers';
import { z } from 'zod';

// Same pin and single-node configuration as deploy/compose/compose.yaml.
const IMAGE =
  'dxflrs/garage:v2.1.0@sha256:4c9b34c113e61358466e83fd6e7d66e6d18657ede14b776eb78a93ee8da7cf6a';
const CONFIG = fileURLToPath(
  new URL('../../../../deploy/compose/garage.toml', import.meta.url),
);

export interface GarageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

declare module 'vitest' {
  interface ProvidedContext {
    garage: GarageConfig;
  }
}

const id = z.string().regex(/^[0-9a-f]{64}$/);
const cluster = z.object({
  layoutVersion: z.literal(0),
  nodes: z.tuple([z.object({ id })]),
});

async function provision(port: number, token: string, config: GarageConfig) {
  const client = createTestGuardedClient({
    allowHttp: true,
    allowLoopbackPorts: [port],
    maxRedirects: 0,
    timeoutMs: 10_000,
    maxResponseBytes: 1024 * 1024,
    userAgent: 'tactus-object-store-tests',
  });

  async function admin(operation: string, payload?: unknown): Promise<unknown> {
    const response = await client.fetch(
      `http://127.0.0.1:${String(port)}/v2/${operation}`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        redirect: 'error',
        ...(payload === undefined
          ? {}
          : { method: 'POST', body: JSON.stringify(payload) }),
      },
    );
    const text = await response.text();
    if (!response.ok) throw new Error('Garage admin request failed');
    const data: unknown = text === '' ? undefined : JSON.parse(text);
    return data;
  }

  const { nodes } = cluster.parse(await admin('GetClusterStatus'));
  await admin('UpdateClusterLayout', {
    roles: [
      { id: nodes[0].id, zone: 'local', capacity: 10 * 1024 ** 3, tags: [] },
    ],
  });
  await admin('ApplyClusterLayout', { version: 1 });
  await admin('ImportKey', {
    name: 'object-store-tests',
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  const bucket = z
    .object({ id })
    .parse(await admin('CreateBucket', { globalAlias: config.bucket }));
  await admin('AllowBucketKey', {
    bucketId: bucket.id,
    accessKeyId: config.accessKeyId,
    permissions: { read: true, write: true, owner: false },
  });
}

export async function startGarage() {
  const token = randomBytes(32).toString('hex');
  const container = await new GenericContainer(IMAGE)
    .withCopyFilesToContainer([{ source: CONFIG, target: '/etc/garage.toml' }])
    .withEnvironment({
      RUST_LOG: 'warn',
      GARAGE_RPC_SECRET: randomBytes(32).toString('hex'),
      GARAGE_ADMIN_TOKEN: token,
    })
    .withExposedPorts(3900, 3903)
    // The image has no shell for the default listening-ports probe.
    .withHealthCheck({
      test: ['CMD', '/garage', 'status'],
      interval: 1000,
      timeout: 5000,
      retries: 30,
    })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
  try {
    const config: GarageConfig = {
      endpoint: `http://127.0.0.1:${String(container.getMappedPort(3900))}`,
      region: 'garage',
      bucket: 'tactus-imports',
      accessKeyId: `GK${randomBytes(12).toString('hex')}`,
      secretAccessKey: randomBytes(32).toString('hex'),
    };
    await provision(container.getMappedPort(3903), token, config);
    return { config, container };
  } catch (error) {
    await container.stop();
    throw error;
  }
}
