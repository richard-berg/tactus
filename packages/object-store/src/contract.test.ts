import { Readable } from 'node:stream';
import { isUint8Array } from 'node:util/types';
import { runInNewContext } from 'node:vm';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { describe, expect, inject, test, vi } from 'vitest';
import {
  createS3ObjectStore,
  type ObjectStore,
  ObjectStoreError,
  validateKey,
  validatePrefix,
} from './index.ts';
import { createStore } from './store.ts';
import { createMemoryObjectStore } from './testing.ts';

test('ObjectStoreError forwards only Error causes and preserves explicit undefined', () => {
  const cause = new TypeError('backend');
  expect(new ObjectStoreError('backend', { cause }).cause).toBe(cause);
  expect(new ObjectStoreError('backend')).not.toHaveProperty('cause');
  expect(new ObjectStoreError('backend', { cause: undefined })).toHaveProperty(
    'cause',
    undefined,
  );
  expect(
    new ObjectStoreError('backend', { cause: canary('backend') }),
  ).not.toHaveProperty('cause');
});

const MIB = 1024 * 1024;
const bytes = Uint8Array.of(0, 1, 127, 128, 255);

async function* chunks(count: number) {
  const scratch = new Uint8Array(MIB);
  for (let i = 0; i < count; i++) yield Promise.resolve(scratch.fill(i));
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const item of items) result.push(item);
  return result;
}

async function read(store: ObjectStore, key: string) {
  return Buffer.concat(await collect(await store.get(key)));
}

const invalid = [
  '',
  '../x',
  '/x',
  'a//b',
  'a/./b',
  'a/../b',
  'a/.',
  'a/..',
  'A/b',
  'a b',
  'a\\b',
  'a/%2e%2e/x',
  'a\n',
  'a/é',
  'a'.repeat(1025),
];

async function checkValidation(store: ObjectStore) {
  const expected = { code: 'invalid_key' };
  for (const key of invalid) {
    await expect(store.put(key, bytes)).rejects.toMatchObject(expected);
    await expect(store.get(key)).rejects.toMatchObject(expected);
    await expect(store.head(key)).rejects.toMatchObject(expected);
    await expect(store.delete(key)).rejects.toMatchObject(expected);
  }
  for (const prefix of [...invalid, 'a', 'a/b', 'a/../', 'a//', 'A/']) {
    await expect(collect(store.list(prefix))).rejects.toMatchObject(expected);
    await expect(store.deletePrefix(prefix)).rejects.toMatchObject(expected);
  }
}

function contract(
  make: (options?: { maxObjectBytes: number }) => ObjectStore,
  count: number,
) {
  test('put, head and get round-trip bytes and empty objects', async () => {
    const store = make();
    for (const body of [bytes, new Uint8Array()]) {
      const size = body.byteLength;
      const key = 'round-trip/data.bin';
      expect(await store.put(key, body)).toEqual({ size });
      expect(await store.head(key)).toEqual({ size });
      expect(await read(store, key)).toEqual(Buffer.from(body));
    }
  });

  test('accepts foreign byte arrays and rejects malformed chunks without overwriting', async () => {
    const store = make();
    const key = 'round-trip/foreign';
    const body: unknown = runInNewContext('Uint8Array.of(1, 2, 3)');
    if (!isUint8Array(body)) throw new Error('expected byte array');
    expect(await store.put(key, body)).toEqual({ size: 3 });
    const malformed = Readable.from([bytes, 'not bytes']);
    await expect(store.put(key, malformed)).rejects.toMatchObject({
      code: 'backend',
    });
    expect(await read(store, key)).toEqual(Buffer.from([1, 2, 3]));
  });

  test('20 MiB in 1 MiB chunks round-trips in order', async () => {
    const store = make();
    const key = 'round-trip/multipart';
    const size = 20 * MIB;
    expect(await store.put(key, chunks(20))).toEqual({ size });
    expect(await store.head(key)).toEqual({ size });
    const result = await read(store, key);
    expect(result.byteLength).toBe(size);
    for (let i = 0; i < 20; i++) {
      const part = result.subarray(i * MIB, (i + 1) * MIB);
      expect(part.equals(Buffer.alloc(MIB, i))).toBe(true);
    }
  });

  test('missing objects give not_found on get and null on head', async () => {
    const store = make();
    await expect(store.get('missing')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(await store.head('missing')).toBeNull();
  });

  test('list is lexical across pages and deletes span batches', async () => {
    const store = make();
    const keys = Array.from({ length: count }, (_, i) => `a/${String(i)}`);
    await store.put('aa/sibling', bytes);
    for (let i = 0; i < count; i += 16) {
      await Promise.all(
        keys.slice(i, i + 16).map((key) => store.put(key, bytes)),
      );
    }
    expect(await collect(store.list('a/'))).toEqual(
      keys.sort().map((key) => ({ key, size: bytes.byteLength })),
    );
    expect(await store.deletePrefix('a/')).toBe(count);
    expect(await collect(store.list('a/'))).toEqual([]);
    expect(await store.head('aa/sibling')).toEqual({ size: bytes.byteLength });
  }, 120_000);

  test('deletes are idempotent and isolate runs and tenants', async () => {
    const store = make();
    const run = `orgs/${ORG_A}/imports/r1/`;
    const otherRun = `orgs/${ORG_A}/imports/r10/data`;
    const otherOrg = `orgs/${ORG_B}/imports/r1/data`;
    const removed = [`${run}data`, `${run}source/part.ndjson.gz`];
    for (const key of [...removed, otherRun, otherOrg]) {
      await store.put(key, bytes);
    }
    expect(await store.deletePrefix(run)).toBe(2);
    for (const key of removed) expect(await store.head(key)).toBeNull();
    expect(await store.deletePrefix(run)).toBe(0);
    for (const key of [otherRun, otherOrg]) {
      expect(await read(store, key)).toEqual(Buffer.from(bytes));
      await store.delete(key);
      await store.delete(key);
      expect(await store.head(key)).toBeNull();
    }
  });

  test('every operation rejects malformed keys and prefixes', async () => {
    await checkValidation(make());
  });

  test('overflow leaves buffers and streams uncommitted', async () => {
    const store = make({ maxObjectBytes: MIB });
    await expect(
      store.put('cap/bytes', new Uint8Array(MIB + 1)),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(await store.head('cap/bytes')).toBeNull();
    await expect(store.put('cap/stream', chunks(2))).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(await store.head('cap/stream')).toBeNull();
    expect(await store.put('cap/stream', chunks(1))).toEqual({ size: MIB });
    await expect(store.put('cap/stream', chunks(2))).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(await store.head('cap/stream')).toEqual({ size: MIB });
  });

  test('source errors leave no object or reflected text', async () => {
    const store = make();
    const marker = canary('source');
    async function* broken() {
      yield Promise.resolve(Buffer.from(marker));
      throw new Error(marker);
    }
    const result = await store
      .put('source/broken', broken())
      .catch((error: unknown) => error);
    expect(result).toBeInstanceOf(ObjectStoreError);
    expect(result).toMatchObject({ code: 'backend' });
    expectNoCanaries(result, [marker]);
    expect(await store.head('source/broken')).toBeNull();
  });
}

describe('memory', () => {
  contract(createMemoryObjectStore, 2500);
});
describe('Garage', () => {
  contract(
    (options) => createS3ObjectStore({ ...inject('garage'), ...options }),
    1001,
  );
});

test('validation makes zero backend calls', async () => {
  const called = vi.fn((): never => {
    throw new Error('Unexpected backend call');
  });
  await checkValidation(
    createStore({
      write: called,
      read: called,
      head: called,
      list: called,
      delete: called,
      deleteMany: called,
    }),
  );
  expect(called).not.toHaveBeenCalled();
});

test('key alphabet and length include the trailing slash in a prefix', () => {
  validateKey('0/._=-/a');
  validateKey('a'.repeat(1024));
  validatePrefix(`${'a'.repeat(1023)}/`);
  expect(() => {
    validatePrefix(`/`);
  }).toThrow(ObjectStoreError);
  for (const key of invalid) {
    expect(() => {
      validateKey(key);
    }).toThrow(ObjectStoreError);
  }
});

test('memory keys and bytes are independent snapshots', async () => {
  const store = createMemoryObjectStore();
  const input = Buffer.from(bytes);
  await store.put('b', input);
  input.fill(0);
  await store.put('a', bytes);
  store.keys().pop();
  expect(store.keys()).toEqual(['a', 'b']);
  for await (const part of await store.get('b')) part.fill(0);
  expect(await read(store, 'b')).toEqual(Buffer.from(bytes));
});
