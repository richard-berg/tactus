// Worker-only composition. The API shares only schemas, task definitions and flags.
import { access, constants, lstat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { createGuardedClient } from '@tactus/http-guard';
import { choirGeniusConnector, importMapping } from '@tactus/import';
import {
  createImportWorker,
  type ImportWorkerOptions,
} from '@tactus/import/jobs';
import { mondayConnector } from '@tactus/import-monday';
import { objectStoreFromEnv } from '@tactus/object-store';
import { secretReaderFromEnv, type SecretManagerReader } from '@tactus/secrets';
import { z } from 'zod';
import { hostedSecrets, type ImportTarget } from '../import-storage.ts';
import { readDatabaseUrl } from '../bin/database.ts';

type Mapping = Pick<ImportWorkerOptions, 'stages' | 'writers'>;
type WorkerDeps = Omit<
  ImportWorkerOptions,
  'connectors' | 'flags' | keyof Mapping
>;

export function createWorkerImports(
  options: WorkerDeps & (Mapping | { stages?: never; writers?: never }),
  flags: ImportWorkerOptions['flags'],
) {
  return createImportWorker({
    ...options,
    stages: options.stages ?? importMapping.stages,
    writers: options.writers ?? importMapping.writers,
    connectors: [choirGeniusConnector, mondayConnector],
    flags,
  });
}

// Match the local Garage layout. A literal origin and bucket also exclude
// alternate authorities, access point ARNs and S3 Express session endpoints.
const GarageBucket = z.literal('tactus-imports').optional();
const LocalImports = z.object({
  TACTUS_ENV: z.literal('local'),
  NODE_ENV: z.enum(['development', 'test']).optional(),
  K_SERVICE: z.never().optional(),
  CLOUD_RUN_JOB: z.never().optional(),
  TACTUS_SECRET_STORE: z.literal('file'),
  TACTUS_SECRETS_DIR: z.string().refine(isAbsolute),
  TACTUS_SECRETS_KEY: z.string(),
  TACTUS_S3_ENDPOINT: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
    .refine((value) => URL.canParse(value)),
  TACTUS_S3_REGION: z.literal('garage'),
  TACTUS_S3_BUCKET_IMPORTS: GarageBucket,
  TACTUS_S3_IMPORTS_BUCKET: GarageBucket,
  TACTUS_S3_ACCESS_KEY_ID: z.string().regex(/^GK[0-9a-f]{24}$/),
  TACTUS_S3_SECRET_ACCESS_KEY: z.string().regex(/^[0-9a-f]{64}$/),
});

/** Validate both stores and the queue target before opening either pool. */
export async function prepareLocalImports(
  env: NodeJS.ProcessEnv,
  flags: ImportWorkerOptions['flags'],
) {
  const config = LocalImports.parse(env);
  const app = readDatabaseUrl(env, 'DATABASE_URL', 'app');
  const queue = readDatabaseUrl(env, 'DATABASE_URL_WORKER', 'worker');
  if (
    Object.keys(env).some(
      (key) => key.startsWith('PG') || key.startsWith('AWS_'),
    ) ||
    'rule' in app ||
    'rule' in queue ||
    app.host !== '127.0.0.1' ||
    queue.host !== app.host ||
    queue.port !== app.port ||
    queue.database !== app.database ||
    app.connectionString.includes('?') ||
    queue.connectionString.includes('?')
  ) {
    throw new Error('Local imports require direct loopback connections');
  }

  const secrets = secretReaderFromEnv(config);
  const dir = resolve(config.TACTUS_SECRETS_DIR);
  const directory = await lstat(dir);
  if (!directory.isDirectory() || (directory.mode & 0o077) !== 0)
    throw new Error('Local imports require a private secrets directory');
  await access(dir, constants.R_OK | constants.X_OK);
  const objects = objectStoreFromEnv(config, 'imports');
  return (deps: Pick<WorkerDeps, 'pool' | 'clock' | 'logger'>) =>
    createWorkerImports(
      { ...deps, secrets, objects, http: createGuardedClient },
      flags,
    );
}

// #47. Only the worker receives the imports bucket. Reject alternate endpoint
// authorities and SDK configuration before handing any settings to a client.
export function hostedImportStorage(
  env: NodeJS.ProcessEnv,
  target: ImportTarget & { accountId: string },
  client: SecretManagerReader,
  openStore = objectStoreFromEnv,
): Pick<WorkerDeps, 'objects' | 'secrets'> {
  const secretConfig = hostedSecrets(env, target);
  const storage = z
    .object({
      TACTUS_S3_ENDPOINT: z.literal(
        'https://' + target.accountId + '.r2.cloudflarestorage.com',
      ),
      TACTUS_S3_REGION: z.literal('auto'),
      TACTUS_S3_BUCKET_IMPORTS: z.literal(
        'tactus-' + target.environment + '-imports',
      ),
      TACTUS_S3_ACCESS_KEY_ID: z.string().regex(/^[!-~]+$/),
      TACTUS_S3_SECRET_ACCESS_KEY: z.string().regex(/^[!-~]+$/),
    })
    .safeParse(env);
  if (
    !storage.success ||
    'createSecret' in client ||
    'addSecretVersion' in client ||
    'deleteSecret' in client ||
    !z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .safeParse(target.accountId).success ||
    env.TACTUS_S3_IMPORTS_BUCKET !== undefined ||
    Object.keys(env).some((key) => key.startsWith('AWS_'))
  )
    throw new Error('Invalid hosted import object store');
  const secrets = secretReaderFromEnv(secretConfig, client);
  return { secrets, objects: openStore(storage.data, 'imports') };
}
