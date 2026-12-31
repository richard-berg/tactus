import { gzipSync, gunzipSync } from 'node:zlib';
import type { ObjectStore } from '@tactus/object-store';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { expect, expectTypeOf, test, vi } from 'vitest';
import { z } from 'zod';
import type { RecordSchemas } from './connector.ts';
import { ImportError } from './import-error.ts';
import { createSnapshotStore } from './snapshot.ts';

const RUN = '01920000-0000-7000-8000-000000007f01';
const OTHER_RUN = '01920000-0000-7000-8000-000000007f02';
const SOURCE = '01920000-0000-7000-8000-000000007f03';
const OTHER_SOURCE = '01920000-0000-7000-8000-000000007f04';

const PREFIX = `orgs/${ORG_A}/imports/${RUN}/`;
const PERSON_KEY = `${PREFIX}${SOURCE}/fake.person.ndjson.gz`;
const THING_KEY = `${PREFIX}${SOURCE}/fake.thing.ndjson.gz`;

const schemas = {
  'fake.person': z.strictObject({
    id: z.int().nonnegative(),
    name: z.string().min(1),
  }),
  'fake.thing': z.strictObject({
    id: z.string(),
  }),
} satisfies RecordSchemas;

const person = { id: 1, name: 'Ada Example' };

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];

  for await (const item of items) result.push(item);

  return result;
}

async function bytes(store: ObjectStore, key: string): Promise<Buffer> {
  return Buffer.concat(await collect(await store.get(key)));
}

async function rejection(operation: Promise<unknown>): Promise<ImportError> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw error;
  }

  throw new Error('Expected an import failure');
}

function fixture() {
  const store = createMemoryObjectStore();
  const snapshots = createSnapshotStore(store, ORG_A, RUN);

  return { store, snapshots };
}

test('invalid records fail without exposing source values', async () => {
  const marker = canary('invalid-record');
  const { store, snapshots } = fixture();
  const writer = snapshots.writer(SOURCE, schemas);

  const error = await rejection(
    writer.write('fake.person', {
      id: -1,
      name: marker,
    }),
  );

  expect(error.code).toBe('unexpected_response');
  expect(error.retryable).toBe(false);
  expect(error.cause).toBeUndefined();
  expectNoCanaries(error, [marker]);
  expectNoCanaries(error.stack, [marker]);

  await expect(writer.close()).rejects.toMatchObject({
    code: 'unexpected_response',
  });

  expect(store.keys()).toEqual([]);
});

test('a throwing schema cannot expose its exception', async () => {
  const marker = canary('throwing-schema');
  const { store, snapshots } = fixture();

  const throwing = {
    'fake.person': z.string().transform(() => {
      throw new Error(marker);
    }),
  };

  const writer = snapshots.writer(SOURCE, throwing);
  const error = await rejection(writer.write('fake.person', marker));

  expect(error.code).toBe('unexpected_response');
  expectNoCanaries(error, [marker]);

  await expect(writer.close()).rejects.toMatchObject({
    code: 'unexpected_response',
  });

  expect(store.keys()).toEqual([]);
});

test('10,000 records round-trip in order across gzip chunks', async () => {
  const memory = createMemoryObjectStore();
  let compressedChunks = 0;

  async function* observe(
    body: AsyncIterable<Uint8Array>,
  ): AsyncIterable<Uint8Array> {
    for await (const chunk of body) {
      compressedChunks += 1;
      yield chunk;
    }
  }

  const store: ObjectStore = {
    ...memory,

    put(key, body, options) {
      if (body instanceof Uint8Array) {
        throw new Error('Expected streaming upload');
      }

      return memory.put(
        key,
        key === PERSON_KEY ? observe(body) : body,
        options,
      );
    },
  };

  const snapshots = createSnapshotStore(store, ORG_A, RUN);
  const writer = snapshots.writer(SOURCE, schemas);

  for (let id = 0; id < 10_000; id += 1) {
    await writer.write('fake.person', {
      id,
      name: `Synthetic person ${String(id)}`,
    });

    if (id % 1000 === 0) {
      await writer.write('fake.thing', { id: String(id) });
    }
  }

  expect(await writer.close()).toEqual({
    counts: {
      'fake.person': 10_000,
      'fake.thing': 10,
    },
  });

  expect(compressedChunks).toBeGreaterThanOrEqual(2);
  expect(memory.keys()).toEqual([PERSON_KEY, THING_KEY]);

  let index = 0;

  for await (const record of snapshots.reader.read(
    SOURCE,
    schemas,
    'fake.person',
  )) {
    expect(record).toEqual({
      id: index,
      name: `Synthetic person ${String(index)}`,
    });

    index += 1;
  }

  expect(index).toBe(10_000);

  expect(
    await collect(snapshots.reader.read(SOURCE, schemas, 'fake.thing')),
  ).toEqual(
    Array.from({ length: 10 }, (_, i) => ({
      id: String(i * 1000),
    })),
  );
}, 30_000);

test('snapshot keys, metadata and NDJSON bytes follow the contract', async () => {
  const { store, snapshots } = fixture();
  const put = vi.spyOn(store, 'put');
  const writer = snapshots.writer(SOURCE, schemas);

  await writer.write('fake.person', person);
  await writer.close();

  expect(store.keys()).toEqual([PERSON_KEY, THING_KEY]);

  const stream = put.mock.calls.find(([key]) => key === PERSON_KEY)?.[1];
  if (!stream || !(Symbol.asyncIterator in stream))
    throw new Error('expected a stream');
  expect(typeof stream[Symbol.asyncIterator]).toBe('function');
  expect(put).toHaveBeenCalledWith(PERSON_KEY, stream, {
    contentType: 'application/x-ndjson',
    contentEncoding: 'gzip',
  });

  expect(gunzipSync(await bytes(store, PERSON_KEY)).toString('utf8')).toBe(
    `${JSON.stringify(person)}\n`,
  );
});

test('empty declared kinds have zero counts and valid empty gzip objects', async () => {
  const { store, snapshots } = fixture();
  const writer = snapshots.writer(SOURCE, schemas);

  const result = await writer.close();

  expect(result).toEqual({
    counts: {
      'fake.person': 0,
      'fake.thing': 0,
    },
  });

  expect(await writer.close()).toEqual(result);
  expect(store.keys()).toEqual([PERSON_KEY, THING_KEY]);

  for (const key of store.keys()) {
    expect(gunzipSync(await bytes(store, key))).toEqual(Buffer.alloc(0));
  }

  expect(
    await collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
  ).toEqual([]);

  expect(
    await collect(snapshots.reader.read(SOURCE, schemas, 'fake.thing')),
  ).toEqual([]);
});

test('empty objects and empty strings remain records when their schemas permit them', async () => {
  const { snapshots } = fixture();

  const emptySchemas = {
    'fake.object': z.strictObject({}),
    'fake.text': z.string(),
  };

  const writer = snapshots.writer(SOURCE, emptySchemas);

  await writer.write('fake.object', {});
  await writer.write('fake.text', '');

  expect(await writer.close()).toEqual({
    counts: {
      'fake.object': 1,
      'fake.text': 1,
    },
  });

  expect(
    await collect(snapshots.reader.read(SOURCE, emptySchemas, 'fake.object')),
  ).toEqual([{}]);

  expect(
    await collect(snapshots.reader.read(SOURCE, emptySchemas, 'fake.text')),
  ).toEqual(['']);
});

test('a missing object fails closed', async () => {
  const { snapshots } = fixture();

  await expect(
    collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
  ).rejects.toMatchObject({ code: 'internal' });
});

test('deleteAll isolates runs and tenants and is idempotent', async () => {
  const { store, snapshots } = fixture();

  const first = snapshots.writer(SOURCE, schemas);
  const second = snapshots.writer(OTHER_SOURCE, schemas);

  await first.write('fake.person', person);
  await second.write('fake.thing', { id: 'synthetic' });

  await first.close();
  await second.close();

  const otherRun = `orgs/${ORG_A}/imports/${OTHER_RUN}/${SOURCE}/fake.person.ndjson.gz`;
  const otherOrg = `orgs/${ORG_B}/imports/${RUN}/${SOURCE}/fake.person.ndjson.gz`;
  const similarPrefix = `orgs/${ORG_A}/imports/${RUN}0/data`;

  const survivors = [otherRun, otherOrg, similarPrefix].sort();

  for (const key of survivors) {
    await store.put(key, Uint8Array.of(1, 2, 3));
  }

  await store.put(`${PREFIX}additional/object`, Uint8Array.of(4));

  await snapshots.deleteAll();
  await snapshots.deleteAll();

  expect(store.keys()).toEqual(survivors);

  for (const key of survivors) {
    expect(await bytes(store, key)).toEqual(Buffer.from([1, 2, 3]));
  }
});

test('writers and readers reject undeclared and inherited kinds', async () => {
  const { store, snapshots } = fixture();

  const dynamic: RecordSchemas = schemas;

  for (const kind of [
    'fake.unknown',
    'monday.item',
    'constructor',
    'toString',
    '__proto__',
    'fake.person/../../other',
  ]) {
    const writer = snapshots.writer(SOURCE, dynamic);

    await expect(writer.write(kind, person)).rejects.toMatchObject({
      code: 'unexpected_response',
    });

    await expect(writer.close()).rejects.toMatchObject({
      code: 'unexpected_response',
    });

    await expect(
      collect(snapshots.reader.read(SOURCE, dynamic, kind)),
    ).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  }

  expect(store.keys()).toEqual([]);
});

test('schema maps with multiple namespaces are rejected before storage access', async () => {
  const { store, snapshots } = fixture();

  const mixed = {
    'fake.person': schemas['fake.person'],
    'monday.item': schemas['fake.thing'],
  };

  const put = vi.spyOn(store, 'put');
  const get = vi.spyOn(store, 'get');

  expect(() => snapshots.writer(SOURCE, mixed)).toThrow(ImportError);

  await expect(
    collect(snapshots.reader.read(SOURCE, mixed, 'fake.person')),
  ).rejects.toMatchObject({ code: 'unexpected_response' });

  expect(put).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

test('empty schema maps and accessor properties are refused', () => {
  const { snapshots } = fixture();
  const accessor = vi.fn(() => z.string());
  const dynamic: RecordSchemas = {};

  Object.defineProperty(dynamic, 'fake.person', {
    enumerable: true,
    get: accessor,
  });

  expect(() => snapshots.writer(SOURCE, {})).toThrow(ImportError);
  expect(() => snapshots.writer(SOURCE, dynamic)).toThrow(ImportError);
  expect(accessor).not.toHaveBeenCalled();
});

const badSegments = [
  '',
  '.',
  '..',
  '/',
  '../other',
  'nested/source',
  'a//b',
  'a/./b',
  'a/../b',
  'a\\b',
  '%2e%2e',
  '%2f',
  'a\n',
  'a\u0000b',
  'a b',
  'é',
  'a'.repeat(1025),
  `${SOURCE}/other`,
  `${SOURCE}/../../${OTHER_RUN}`,
  SOURCE.toUpperCase(),
];

test('adversarial org, run and source IDs cannot access storage', async () => {
  const { store, snapshots } = fixture();

  const put = vi.spyOn(store, 'put');
  const get = vi.spyOn(store, 'get');
  const remove = vi.spyOn(store, 'deletePrefix');

  for (const segment of badSegments) {
    expect(() => createSnapshotStore(store, segment, RUN)).toThrow(ImportError);

    expect(() => createSnapshotStore(store, ORG_A, segment)).toThrow(
      ImportError,
    );

    expect(() => snapshots.writer(segment, schemas)).toThrow(ImportError);

    await expect(
      collect(snapshots.reader.read(segment, schemas, 'fake.person')),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
  }

  expect(put).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('malformed record kinds cannot introduce path segments or ambiguous namespaces', async () => {
  const { store, snapshots } = fixture();

  const put = vi.spyOn(store, 'put');
  const get = vi.spyOn(store, 'get');

  for (const kind of [
    '',
    'person',
    '.person',
    'fake.',
    'fake..person',
    'fake.person.extra',
    'fake/other.person',
    'fake.person/other',
    'fake.person/../../other',
    'fake.person\\other',
    'fake.%2e%2e',
    'fake.person\n',
    'fake.person\u0000',
    'fake.Person',
    'fake.é',
    'fake.person.ndjson.gz',
    `fake.${'x'.repeat(1024)}`,
  ]) {
    const dynamic: RecordSchemas = { [kind]: z.string() };

    expect(() => snapshots.writer(SOURCE, dynamic)).toThrow(ImportError);

    await expect(
      collect(snapshots.reader.read(SOURCE, dynamic, kind)),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
  }

  expect(put).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

test('a writer captures its schema declarations at construction', async () => {
  const { snapshots } = fixture();
  const dynamic: RecordSchemas = { ...schemas };

  const writer = snapshots.writer(SOURCE, dynamic);

  dynamic['fake.person'] = z.unknown();
  dynamic['other.item'] = z.unknown();

  await expect(
    writer.write('fake.person', { id: -1, name: 'Synthetic' }),
  ).rejects.toMatchObject({ code: 'unexpected_response' });

  await expect(writer.close()).rejects.toMatchObject({
    code: 'unexpected_response',
  });
});

test('transforms preserve input and output types without double transformation', async () => {
  const { snapshots } = fixture();

  const transformed = {
    'fake.number': z
      .string()
      .regex(/^[0-9]+$/)
      .transform((value) => Number(value)),
  };

  const writer = snapshots.writer(SOURCE, transformed);

  await writer.write('fake.number', '42');
  await writer.close();

  const records = snapshots.reader.read(SOURCE, transformed, 'fake.number');

  expectTypeOf(records).toEqualTypeOf<AsyncIterable<number>>();
  expect(await collect(records)).toEqual([42]);
});

test('UTF-8 and embedded newlines survive small compressed chunks', async () => {
  const memory = createMemoryObjectStore();

  async function* split(
    source: AsyncIterable<Uint8Array>,
  ): AsyncIterable<Uint8Array> {
    const scratch = new Uint8Array(1);

    for await (const chunk of source) {
      for (const byte of chunk) {
        scratch[0] = byte;
        yield scratch;
      }
    }
  }

  const store: ObjectStore = {
    ...memory,

    async get(key) {
      return split(await memory.get(key));
    },
  };

  const snapshots = createSnapshotStore(store, ORG_A, RUN);
  const writer = snapshots.writer(SOURCE, schemas);

  const record = {
    id: 1,
    name: 'Synthetic 🎵\nÉchantillon\r\n合唱',
  };

  await writer.write('fake.person', record);
  await writer.close();

  expect(
    await collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
  ).toEqual([record]);
});

test('malformed gzip, JSON, UTF-8 and NDJSON fail without exposing values', async () => {
  const marker = canary('corrupt-snapshot');
  const { store, snapshots } = fixture();

  const complete = gzipSync(`${JSON.stringify(person)}\n`);

  const malformed = [
    Buffer.from(marker),
    Buffer.alloc(0),
    complete.subarray(0, complete.length - 4),
    gzipSync(`{"name":"${marker}"\n`),
    gzipSync(`${JSON.stringify({ id: -1, name: marker })}\n`),
    gzipSync(JSON.stringify(person)),
    gzipSync('\n'),
    gzipSync(`${JSON.stringify(person)}\n\n`),
    gzipSync(Buffer.from([0xff, 0xfe, 0x0a])),
  ];

  for (const body of malformed) {
    await store.put(PERSON_KEY, body);

    const error = await rejection(
      collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
    );

    expect(error.code).toBe('unexpected_response');
    expect(error.cause).toBeUndefined();
    expectNoCanaries(error, [marker]);
    expectNoCanaries(error.stack, [marker]);
  }
});

test('record limits apply before upload and after decompression', async () => {
  const { store, snapshots } = fixture();

  const large = {
    id: 1,
    name: 'x'.repeat(1024 * 1024),
  };

  const writer = snapshots.writer(SOURCE, schemas);

  await expect(writer.write('fake.person', large)).rejects.toMatchObject({
    code: 'too_large',
  });

  await expect(writer.close()).rejects.toMatchObject({
    code: 'too_large',
  });

  expect(store.keys()).toEqual([]);

  await store.put(PERSON_KEY, gzipSync(`${JSON.stringify(large)}\n`));

  await expect(
    collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
  ).rejects.toMatchObject({ code: 'too_large' });
});

test('lossy and unsupported JSON values fail closed', async () => {
  const { store, snapshots } = fixture();
  const dynamic = { 'fake.value': z.unknown() };

  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;

  for (const value of [
    undefined,
    Number.NaN,
    { nested: Object.assign([1], { extra: 'synthetic' }) },
    { nested: { [Symbol('hidden')]: 1 } },
    { nested: Object.defineProperty({}, 'extra', { value: 'synthetic' }) },
    Number.POSITIVE_INFINITY,
    -0,
    1n,
    { value: undefined },
    [undefined],
    cyclic,
    { toJSON: () => 'substitute' },
  ]) {
    const writer = snapshots.writer(SOURCE, dynamic);

    await expect(writer.write('fake.value', value)).rejects.toMatchObject({
      code: 'unexpected_response',
    });

    await expect(writer.close()).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  }

  expect(store.keys()).toEqual([]);
});

test('adapter size failures reject close without publishing an incomplete object', async () => {
  const store = createMemoryObjectStore({ maxObjectBytes: 1 });
  const snapshots = createSnapshotStore(store, ORG_A, RUN);

  const writer = snapshots.writer(SOURCE, {
    'fake.person': schemas['fake.person'],
  });

  await writer.write('fake.person', person);

  await expect(writer.close()).rejects.toMatchObject({
    code: 'too_large',
  });

  expect(store.keys()).toEqual([]);
});

test('a failed attempt removes earlier uploads without disturbing a successful attempt', async () => {
  const { store } = fixture();
  const attempt = (id: string) =>
    createSnapshotStore(store, ORG_A, RUN, new Map([[SOURCE, id]])).writer(
      SOURCE,
      schemas,
    );
  const published = attempt('01920000-0000-7000-8000-000000007f05');
  await published.write('fake.person', person);
  await published.close();
  const kept = store.keys();
  // The publication transaction may have committed but lost its acknowledgement.
  await published.abort();
  expect(store.keys()).toEqual(kept);

  const uploadId = '01920000-0000-7000-8000-000000007f06';
  const writer = attempt(uploadId);
  const gate = Promise.withResolvers<undefined>();
  vi.spyOn(store, 'put').mockImplementationOnce(async () => {
    await gate.promise;
    throw new Error('Synthetic storage failure');
  });
  await writer.write('fake.thing', { id: 'one' });
  await writer.write('fake.person', person);
  const error = rejection(writer.close());
  try {
    await vi.waitFor(() => {
      expect(store.keys()).toContain(
        `${PREFIX}${SOURCE}/${uploadId}/fake.person.ndjson.gz`,
      );
    });
  } finally {
    gate.resolve(undefined);
  }
  expect((await error).code).toBe('internal');
  expect(store.keys()).toEqual(kept);
});

test('a stalled upload applies backpressure and resumes when consumed', async () => {
  const memory = createMemoryObjectStore();

  let resume: () => void = () => {
    throw new Error('Upload gate is unavailable');
  };

  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });

  let started: () => void = () => {
    throw new Error('Upload signal is unavailable');
  };

  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });

  const store: ObjectStore = {
    ...memory,

    async put(key, body, options) {
      started();
      await gate;
      return memory.put(key, body, options);
    },
  };

  const snapshots = createSnapshotStore(store, ORG_A, RUN);
  const writer = snapshots.writer(SOURCE, {
    'fake.text': z.string(),
  });

  const text = Array.from({ length: 100_000 }, (_, i) => String(i)).join(',');

  let settled = false;

  const writing = writer.write('fake.text', text).then(() => {
    settled = true;
  });

  try {
    await entered;

    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(settled).toBe(false);
    expect(memory.keys()).toEqual([]);
  } finally {
    resume();
  }

  await writing;

  expect(await writer.close()).toEqual({
    counts: { 'fake.text': 1 },
  });
});

test('an upload failure releases a blocked writer and sanitizes both failures', async () => {
  const marker = canary('upload-failure');
  const memory = createMemoryObjectStore();

  const store: ObjectStore = {
    ...memory,

    put() {
      return Promise.reject(new Error(marker));
    },
  };

  const snapshots = createSnapshotStore(store, ORG_A, RUN);
  const writer = snapshots.writer(SOURCE, {
    'fake.text': z.string(),
  });

  const error = await rejection(
    writer.write('fake.text', 'x'.repeat(256 * 1024)),
  );

  expect(error.code).toBe('internal');
  expectNoCanaries(error, [marker]);

  const closeError = await rejection(writer.close());

  expect(closeError.code).toBe('internal');
  expectNoCanaries(closeError, [marker]);
  expect(memory.keys()).toEqual([]);
});

test('get and delete failures cannot expose backend error text', async () => {
  const marker = canary('snapshot-backend');
  const memory = createMemoryObjectStore();

  const store: ObjectStore = {
    ...memory,

    get() {
      return Promise.reject(new Error(marker));
    },

    deletePrefix() {
      return Promise.reject(new Error(marker));
    },
  };

  const snapshots = createSnapshotStore(store, ORG_A, RUN);

  const readError = await rejection(
    collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
  );

  const deleteError = await rejection(snapshots.deleteAll());

  for (const error of [readError, deleteError]) {
    expect(error.code).toBe('internal');
    expect(error.cause).toBeUndefined();
    expectNoCanaries(error, [marker]);
  }
});

test('a closed writer refuses further records', async () => {
  const { snapshots } = fixture();
  const writer = snapshots.writer(SOURCE, schemas);

  await writer.write('fake.person', person);
  const result = await writer.close();

  await expect(writer.write('fake.person', person)).rejects.toMatchObject({
    code: 'internal',
  });

  expect(await writer.close()).toEqual(result);

  expect(
    await collect(snapshots.reader.read(SOURCE, schemas, 'fake.person')),
  ).toEqual([person]);
});

// Read-only proposal. Compilation, lint and execution remain unverified.
// Assumptions include Zod 4, the supplied package exports, lowercase UUID
// identifiers, sequential connector writes and a 1 MiB record limit.

test('a failed connector can abandon active uploads without finalizing them', async () => {
  const { store, snapshots } = fixture();
  const writer = snapshots.writer(SOURCE, schemas);
  await writer.write('fake.person', person);
  await writer.write('fake.thing', { id: 'one' });
  await writer.abort();
  await writer.abort();
  await expect(writer.close()).rejects.toMatchObject({ code: 'cancelled' });
  expect(store.keys()).toEqual([]);
});

test('source fields stripped by a nested schema never reach storage', async () => {
  const { store, snapshots } = fixture();
  const marker = canary('discarded');
  const records = {
    'fake.person': z.object({ rows: z.array(z.object({ id: z.int() })) }),
  };
  const good = snapshots.writer(SOURCE, records);
  await good.write('fake.person', { rows: [{ id: 1 }] });
  await good.close();
  const bad = snapshots.writer(SOURCE, records);
  const record = { rows: [{ id: 2, secret: marker }] };
  const error = await rejection(bad.write('fake.person', record));
  expect(error.code).toBe('unexpected_response');
  expectNoCanaries(error, [marker]);
  await bad.abort();
  const content = gunzipSync(await bytes(store, PERSON_KEY)).toString();
  expectNoCanaries(content, [marker]);
  expect(JSON.parse(content)).toEqual({ rows: [{ id: 1 }] });
});

test('abort releases a blocked write even before the storage consumer resumes', async () => {
  const memory = createMemoryObjectStore();
  const gate = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();
  const snapshots = createSnapshotStore(
    {
      ...memory,
      async put(key, body, options) {
        entered.resolve(undefined);
        await gate.promise;
        return memory.put(key, body, options);
      },
    },
    ORG_A,
    RUN,
  );
  const writer = snapshots.writer(SOURCE, { 'fake.text': z.string() });
  const failure = rejection(writer.write('fake.text', 'x'.repeat(300000)));
  try {
    await entered.promise;
    await writer.abort();
    expect((await failure).code).toBe('cancelled');
  } finally {
    gate.resolve(undefined);
  }
  await expect(writer.close()).rejects.toMatchObject({ code: 'cancelled' });
  expect(memory.keys()).toEqual([]);
});

test('an async refinement cannot hold a cancelled producer open', async () => {
  const { store, snapshots } = fixture();
  const gate = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<boolean>();
  const writer = snapshots.writer(SOURCE, {
    'fake.text': z.string().refine(() => {
      entered.resolve(true);
      return gate.promise;
    }),
  });
  const result = rejection(writer.write('fake.text', 'test'));
  try {
    await entered.promise;
    await writer.abort();
    expect((await result).code).toBe('cancelled');
  } finally {
    gate.resolve(true);
  }
  await expect(writer.close()).rejects.toMatchObject({ code: 'cancelled' });
  expect(store.keys()).toEqual([]);
});

test('a transform cannot restore a stripped key and hide a changed value', async () => {
  const { store, snapshots } = fixture();
  const marker = canary('replaced');
  const writer = snapshots.writer(SOURCE, {
    'fake.person': z
      .object({ id: z.int() })
      .transform(({ id }) => ({ id, status: 'validated' })),
  });
  const row = { id: 1, status: marker };
  const error = await rejection(writer.write('fake.person', row));
  expect(error.code).toBe('unexpected_response');
  expectNoCanaries(error, [marker]);
  await writer.abort();
  expect(store.keys()).toEqual([]);
});

test('reader rejects numeric wire values that cannot round trip', async () => {
  const { store, snapshots } = fixture();
  for (const text of ['-0', '1e999', '9007199254740993']) {
    await store.put(PERSON_KEY, gzipSync('{"value":' + text + '}\n'));
    await expect(
      collect(
        snapshots.reader.read(
          SOURCE,
          { 'fake.person': z.unknown() },
          'fake.person',
        ),
      ),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
  }
});

test('validation rejects serialization hooks without invoking them', async () => {
  const { store, snapshots } = fixture();
  const marker = canary('hook');
  const hook = vi.fn(() => ({ id: 1, name: marker }));
  const row = { ...person, toJSON: hook };
  const writer = snapshots.writer(SOURCE, schemas);
  const error = await rejection(writer.write('fake.person', row));
  expectNoCanaries(error, [marker]);
  expect(hook).not.toHaveBeenCalled();
  expect(store.keys()).toEqual([]);
});

test('raw JSON wrappers cannot substitute scalar wire values', async () => {
  function supportsRaw(
    value: object,
  ): value is { rawJSON: (s: string) => unknown } {
    return (
      typeof Object.getOwnPropertyDescriptor(value, 'rawJSON')?.value ===
      'function'
    );
  }
  if (!supportsRaw(JSON)) return;
  const { store, snapshots } = fixture();
  for (const scalar of ['-0', '3']) {
    const writer = snapshots.writer(SOURCE, { 'fake.person': z.unknown() });
    await expect(
      writer.write('fake.person', { nested: [JSON.rawJSON(scalar)] }),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
    await writer.abort();
  }
  expect(store.keys()).toEqual([]);
});
