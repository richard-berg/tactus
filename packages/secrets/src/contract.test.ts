import { randomBytes } from 'node:crypto';
import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, REDACTED, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import {
  createFileSecretReader,
  createFileSecretWriter,
  createGcpSecretReader,
  createGcpSecretWriter,
  parseSecretRef,
  secretReaderFromEnv,
  secretWriterFromEnv,
  type SecretManagerLike,
  type SecretReader,
  type SecretWriter,
  SecretStoreError,
} from './index.ts';
import { createMemorySecrets } from './testing.ts';

const name = `import-${canary('name')}`;
const value = canary('credential');
const input = { orgId: ORG_A, name, value };
const projectId = 'synthetic-project';
const region = 'us-east1';
const sampleId = `tactus-${name}-0123456789ab`;
const clock = new FixedClock(Temporal.Instant.from('2026-11-01T00:00Z'));

async function failure(
  operation: Promise<unknown>,
  code: SecretStoreError['code'],
) {
  const error: unknown = await operation.catch((e: unknown) => e);
  expect.assert(error instanceof SecretStoreError);
  expect(error.code).toBe(code);
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  logger.error({ err: error }, 'secret operation failed');
  logger.error(
    { err: new SecretStoreError(error.code) },
    'secret operation failed',
  );
  logger.error({ err: error.cause }, 'secret operation failed');
  expect(logs.records()).toHaveLength(3);
  expectNoCanaries([error, logs.text()], [name, value]);
  return error;
}

test('SecretStoreError forwards only Error causes and preserves explicit undefined', async () => {
  const cause = new TypeError('backend');
  expect(new SecretStoreError('backend', { cause }).cause).toBe(cause);
  expect(new SecretStoreError('backend')).not.toHaveProperty('cause');
  expect(new SecretStoreError('backend', {})).not.toHaveProperty('cause');
  expect(new SecretStoreError('backend', { cause: undefined })).toHaveProperty(
    'cause',
    undefined,
  );
  for (const unsafe of [value, { name: 'Error', message: value }]) {
    const error = new SecretStoreError('backend', { cause: unsafe });
    await failure(Promise.reject(error), 'backend');
    expect(error).not.toHaveProperty('cause');
  }
});

test('credential keys are redacted even without schema columns', () => {
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  logger.info({ password: value, token: value }, 'credentials');
  expect(logs.records()).toMatchObject([
    { password: REDACTED, token: REDACTED },
  ]);
  expectNoCanaries(logs.text(), [value]);
});

function rpcError(code: number) {
  return Object.assign(
    new Error(`${value} gsm:${sampleId}`, { cause: new Error(value) }),
    { code, details: name, metadata: { value } },
  );
}

function fakeGcp() {
  const records = new Map<string, Uint8Array | undefined>();
  const client = {
    createSecret: vi.fn<SecretManagerLike['createSecret']>(
      ({ parent, secretId }) => {
        const resource = `${parent}/secrets/${secretId}`;
        if (records.has(resource)) return Promise.reject(rpcError(6));
        records.set(resource, undefined);
        return Promise.resolve();
      },
    ),
    addSecretVersion: vi.fn<SecretManagerLike['addSecretVersion']>(
      ({ parent, payload }) => {
        if (!records.has(parent)) return Promise.reject(rpcError(5));
        records.set(parent, payload.data);
        return Promise.resolve();
      },
    ),
    accessSecretVersion: vi.fn<SecretManagerLike['accessSecretVersion']>(
      ({ name }) => {
        const data = records.get(name.replace(/\/versions\/latest$/, ''));
        if (!data) return Promise.reject(rpcError(5));
        return Promise.resolve([{ payload: { data } }]);
      },
    ),
    deleteSecret: vi.fn<SecretManagerLike['deleteSecret']>(({ name }) =>
      records.delete(name) ? Promise.resolve() : Promise.reject(rpcError(5)),
    ),
  };
  return {
    client,
    records,
    writer: createGcpSecretWriter({ projectId, region, client }),
    reader: createGcpSecretReader({ projectId, client }),
  };
}

async function files() {
  const dir = await mkdtemp(join(tmpdir(), 'tactus-secrets-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  return {
    dir,
    key,
    writer: createFileSecretWriter({ dir, key }),
    reader: createFileSecretReader({ dir, key }),
    path: (ref: string) => join(dir, `${parseSecretRef(ref).id}.json`),
  };
}

const invalidNames = [
  'other',
  'import-',
  'import-UPPER',
  'import-../x',
  `${name}\n`,
  `import-${'a'.repeat(181)}`,
];
const invalidRefs = [
  '',
  'gsm:',
  'gsm:other',
  's3:x',
  'file:../x',
  'file:tactus-import-a/../../etc',
  `file:${sampleId}/../../etc`,
  `gsm:${sampleId}\n`,
  `gsm:${sampleId}0`,
  `file:${sampleId.slice(0, -1)}`,
  ...invalidNames.map((item) => `file:tactus-${item}-0123456789ab`),
];

function contract(
  make: () =>
    | { writer: SecretWriter; reader: SecretReader }
    | Promise<{ writer: SecretWriter; reader: SecretReader }>,
  backend: 'file' | 'gsm',
) {
  test('replacing a credential keeps both refs independently readable until destroy', async () => {
    const { reader, writer } = await make();
    expect(writer).not.toHaveProperty('get');
    expect(reader).not.toHaveProperty('put');
    expect(reader).not.toHaveProperty('destroy');
    const first = await writer.put(input);
    const second = await writer.put({ ...input, value: '☀️ ' + value });
    expect(first).not.toBe(second);
    expect(parseSecretRef(first).backend).toBe(backend);
    expect(await reader.get(first)).toBe(value);
    expect(await reader.get(second)).toBe('☀️ ' + value);
    await writer.destroy(first);
    await failure(reader.get(first), 'not_found');
    await writer.destroy(first);
    expect(await reader.get(second)).toBe('☀️ ' + value);
  });

  test('accepts both name length boundaries', async () => {
    const { reader, writer } = await make();
    for (const suffix of ['x', 'x'.repeat(180)]) {
      const ref = await writer.put({ ...input, name: `import-${suffix}` });
      expect(await reader.get(ref)).toBe(value);
    }
  });

  test('rejects invalid names, malformed refs and refs for the other backend', async () => {
    const { reader, writer } = await make();
    for (const name of invalidNames)
      await failure(writer.put({ ...input, name }), 'invalid_name');
    for (const ref of invalidRefs) {
      expect(() => parseSecretRef(ref)).toThrow(
        expect.objectContaining({ code: 'invalid_ref' }),
      );
      await failure(reader.get(ref), 'invalid_ref');
      await failure(writer.destroy(ref), 'invalid_ref');
    }
    const wrong = `${backend === 'file' ? 'gsm' : 'file'}:${sampleId}`;
    await failure(reader.get(wrong), 'wrong_backend');
    await failure(writer.destroy(wrong), 'wrong_backend');
  });
}

describe('memory', () => {
  contract(createMemorySecrets, 'file');
});
describe('file', () => {
  contract(files, 'file');
});
describe('GCP', () => {
  contract(fakeGcp, 'gsm');
});

test('memory fakes isolate state and report live entries', async () => {
  const store = createMemorySecrets();
  const ref = await store.writer.put(input);
  expect(store.size()).toBe(1);
  await failure(createMemorySecrets().reader.get(ref), 'not_found');
  await store.writer.destroy(ref);
  expect(store.size()).toBe(0);
});

test('only encrypted 0600 files are published and each gets a fresh IV', async () => {
  const { dir, writer, path } = await files();
  const a = path(await writer.put(input));
  const b = path(await writer.put(input));
  expect(await readdir(dir)).toHaveLength(2);
  const first = await readFile(a, 'utf8');
  const second = await readFile(b, 'utf8');
  expectNoCanaries([first, second], [value, name]);
  const envelope = JSON.parse(first) as {
    v: number;
    iv: string;
    tag: string;
    ct: string;
  };
  expect(envelope.v).toBe(1);
  expect(Buffer.from(envelope.iv, 'base64')).toHaveLength(12);
  expect(Buffer.from(envelope.tag, 'base64')).toHaveLength(16);
  expect(second).not.toContain(envelope.iv);
  if (process.platform !== 'win32')
    expect((await stat(a)).mode & 0o777).toBe(0o600);
});

test('a wrong key, substitution, modified ciphertext, truncated tag or malformed envelope fails authentication', async () => {
  const { reader, writer, dir, path } = await files();
  const ref = await writer.put(input);
  const other = await writer.put({ ...input, orgId: ORG_B });
  const wrong = createFileSecretReader({ dir, key: randomBytes(32) });
  await failure(wrong.get(ref), 'decrypt_failed');
  await copyFile(path(ref), path(other));
  await failure(reader.get(other), 'decrypt_failed');
  const envelope = JSON.parse(await readFile(path(ref), 'utf8')) as {
    ct: string;
    tag: string;
  };
  const bytes = Buffer.from(envelope.ct, 'base64');
  bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
  for (const raw of [
    JSON.stringify({ ...envelope, ct: bytes.toString('base64') }),
    JSON.stringify({ ...envelope, tag: envelope.tag.slice(0, 16) }),
    value,
  ]) {
    await writeFile(path(ref), raw);
    await failure(reader.get(ref), 'decrypt_failed');
  }
});

test('POSIX permissions are checked again on every operation', async () => {
  if (process.platform === 'win32') return;
  const { dir, writer, reader } = await files();
  const ref = await writer.put(input);
  for (const mode of [0o777, 0o720, 0o702]) {
    await chmod(dir, mode);
    await failure(reader.get(ref), 'backend');
    await failure(writer.put(input), 'backend');
    await failure(writer.destroy(ref), 'backend');
  }
});

test('GCP validates before any request and labels a single regional replica', async () => {
  const { client, writer, reader } = fakeGcp();
  await failure(writer.put({ ...input, name: 'other' }), 'invalid_name');
  await failure(reader.get('gsm:other'), 'invalid_ref');
  await failure(writer.destroy('gsm:other'), 'invalid_ref');
  for (const method of Object.values(client))
    expect(method).not.toHaveBeenCalled();
  const ref = await writer.put(input);
  const { id } = parseSecretRef(ref);
  expect(id).toMatch(new RegExp(`^tactus-${name}-[a-f0-9]{12}$`));
  expect(client.createSecret).toHaveBeenCalledWith({
    parent: `projects/${projectId}`,
    secretId: id,
    secret: {
      replication: { userManaged: { replicas: [{ location: region }] } },
      labels: { 'tactus-org': ORG_A, 'tactus-purpose': 'import-credential' },
    },
  });
  await reader.get(ref);
  expect(client.accessSecretVersion).toHaveBeenCalledWith({
    name: `projects/${projectId}/secrets/${id}/versions/latest`,
  });
});

test('GCP removes only its own unversioned secret and sanitizes the original error', async () => {
  const { client, records, writer } = fakeGcp();
  client.createSecret.mockRejectedValueOnce(rpcError(6));
  await failure(writer.put(input), 'backend');
  expect(client.deleteSecret).not.toHaveBeenCalled();
  expect(client.addSecretVersion).not.toHaveBeenCalled();
  const cause = rpcError(7);
  client.addSecretVersion.mockRejectedValueOnce(cause);
  const error = await failure(writer.put(input), 'backend');
  expect(error.cause).toBe(cause);
  expect(error.cause).toMatchObject({ code: 7 });
  expect(client.deleteSecret).toHaveBeenCalledOnce();
  expect(records.size).toBe(0);
});

test('GCP maps only gRPC 5 to missing and suppresses it only on destroy', async () => {
  const { client, reader, writer } = fakeGcp();
  const ref = `gsm:${sampleId}`;
  client.accessSecretVersion.mockRejectedValueOnce(Object.freeze(rpcError(13)));
  await failure(reader.get(ref), 'backend');
  await failure(reader.get(ref), 'not_found');
  client.deleteSecret.mockRejectedValueOnce(rpcError(7));
  await failure(writer.destroy(ref), 'backend');
  await writer.destroy(ref);
});

const gcpEnv = {
  TACTUS_SECRET_STORE: 'gcp',
  GOOGLE_CLOUD_PROJECT: projectId,
  TACTUS_SECRET_REGION: region,
};

test('env factories select files and injected GCP', async () => {
  const { dir, key } = await files();
  const env = {
    TACTUS_SECRET_STORE: 'file',
    TACTUS_SECRETS_DIR: dir,
    TACTUS_SECRETS_KEY: key.toString('base64'),
  };
  const file = await secretWriterFromEnv(env).put(input);
  expect(parseSecretRef(file).backend).toBe('file');
  expect(await secretReaderFromEnv(env).get(file)).toBe(value);
  const { client } = fakeGcp();
  const cloud = await secretWriterFromEnv(gcpEnv, client).put(input);
  expect(parseSecretRef(cloud).backend).toBe('gsm');
  expect(await secretReaderFromEnv(gcpEnv, client).get(cloud)).toBe(value);
});

test('file env factories interoperate with padded base64 and Compose base64url keys', async () => {
  const { dir } = await files();
  // Force both alphabet-specific characters in each encoding.
  const key = Buffer.alloc(32, Buffer.from([0xfb, 0xff]));
  const env = { TACTUS_SECRET_STORE: 'file', TACTUS_SECRETS_DIR: dir };
  const padded = { ...env, TACTUS_SECRETS_KEY: key.toString('base64') };
  const compose = { ...env, TACTUS_SECRETS_KEY: key.toString('base64url') };
  for (const [from, to] of [
    [padded, compose],
    [compose, padded],
  ] as const) {
    const ref = await secretWriterFromEnv(from).put(input);
    expect(await secretReaderFromEnv(to).get(ref)).toBe(value);
  }
});

test('both file env factories reject noncanonical encodings of 32 bytes', async () => {
  const { dir } = await files();
  const key = Buffer.alloc(32, 0xff);
  const url = key.toString('base64url');
  const standard = key.toString('base64');
  for (const encoded of [
    url + '=',
    standard.slice(0, -1),
    url.replace('_', '/'),
    standard.replace('/', '_'),
    url.slice(0, -1) + '9',
    standard.slice(0, -2) + '9=',
  ]) {
    for (const make of [secretReaderFromEnv, secretWriterFromEnv]) {
      expect(() =>
        make({
          TACTUS_SECRET_STORE: 'file',
          TACTUS_SECRETS_DIR: dir,
          TACTUS_SECRETS_KEY: encoded,
        }),
      ).toThrow('Invalid TACTUS_SECRETS_KEY');
    }
  }
});

test('env factories fail closed, identifying only the invalid setting', async () => {
  const { dir, key } = await files();
  const env = {
    TACTUS_SECRET_STORE: 'file',
    TACTUS_SECRETS_DIR: dir,
    TACTUS_SECRETS_KEY: key.toString('base64'),
  };
  for (const make of [secretReaderFromEnv, secretWriterFromEnv]) {
    expect(() => make(gcpEnv)).toThrow('Secret Manager client');
    for (const config of [env, gcpEnv]) {
      for (const variable of Object.keys(config)) {
        const bad =
          variable === 'TACTUS_SECRETS_DIR' ? value + '\0' : value + '/';
        for (const invalid of [undefined, bad]) {
          expect(() =>
            make({ ...config, [variable]: invalid }, fakeGcp().client),
          ).toThrow(new RegExp(`^(Missing|Invalid) ${variable}$`));
        }
      }
    }
    for (const size of [31, 33]) {
      expect(() =>
        make({
          ...env,
          TACTUS_SECRETS_KEY: randomBytes(size).toString('base64'),
        }),
      ).toThrow('TACTUS_SECRETS_KEY');
    }
  }
});
