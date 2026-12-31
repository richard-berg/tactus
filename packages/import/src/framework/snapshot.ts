import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { isProxy, isUint8Array } from 'node:util/types';
import { createGunzip, createGzip, type Gzip } from 'node:zlib';
import type { ImportErrorCode } from '@tactus/domain';
import {
  type ObjectStore,
  ObjectStoreError,
  validateKey,
  validatePrefix,
} from '@tactus/object-store';
import { z } from 'zod';
import type { RecordSchemas } from './connector.ts';
import { ImportError } from './import-error.ts';

export interface SnapshotWriter<R extends RecordSchemas> {
  write<K extends keyof R & string>(
    kind: K,
    record: z.input<R[K]>,
  ): Promise<void>;
}

export interface SnapshotReader {
  read<R extends RecordSchemas, K extends keyof R & string>(
    sourceId: string,
    schemas: R,
    kind: K,
  ): AsyncIterable<z.output<R[K]>>;
}

export interface SnapshotStore {
  writer<R extends RecordSchemas>(
    sourceId: string,
    schemas: R,
  ): SnapshotWriter<R> & {
    abort(): Promise<void>;
    close(): Promise<{ counts: Record<string, number> }>;
  };

  reader: SnapshotReader;

  deleteAll(): Promise<void>;
}

interface Entry {
  key: string;
  schema: z.ZodType;
}

interface Channel {
  gzip: Gzip;
  count: number;
}

type Bytes = AsyncIterable<Uint8Array>;

// Per-record limit, excluding the NDJSON newline.
// The object store independently limits compressed object size.
const MAX_RECORD_BYTES = 1024 * 1024;
const INPUT_CHUNK_BYTES = 64 * 1024;

const identifier = z.uuid();
const recordKind = /^([a-z][a-z0-9_]*)\.[a-z][a-z0-9_-]*$/;

function invalid(): ImportError {
  return new ImportError('unexpected_response');
}

function storageCode(error: unknown): ImportErrorCode {
  return error instanceof ObjectStoreError && error.code === 'too_large'
    ? 'too_large'
    : 'internal';
}

function checkedId(value: string): string {
  if (!identifier.safeParse(value).success || value !== value.toLowerCase()) {
    throw invalid();
  }

  return value;
}

function runPrefix(orgId: string, runId: string): string {
  try {
    const prefix = `orgs/${checkedId(orgId)}/imports/${checkedId(runId)}/`;
    validatePrefix(prefix);
    return prefix;
  } catch {
    throw invalid();
  }
}

function entriesFor(
  prefix: string,
  sourceId: string,
  schemas: RecordSchemas,
  uploadId?: string,
): Map<string, Entry> {
  try {
    const sourcePrefix =
      prefix +
      checkedId(sourceId) +
      '/' +
      (uploadId === undefined ? '' : checkedId(uploadId) + '/');
    validatePrefix(sourcePrefix);

    const entries = new Map<string, Entry>();
    let namespace: string | undefined;

    // The store receives no Connector instance. Enforce a single namespace
    // here. Connector registration must also compare it with Connector.kind.
    for (const kind of Reflect.ownKeys(schemas)) {
      if (typeof kind !== 'string') throw invalid();

      const descriptor = Object.getOwnPropertyDescriptor(schemas, kind);

      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
      ) {
        throw invalid();
      }

      const match = recordKind.exec(kind);
      const current = match?.[1];

      if (current === undefined) throw invalid();

      if (namespace !== undefined && namespace !== current) {
        throw invalid();
      }

      namespace = current;

      const schema: unknown = descriptor.value;

      if (!(schema instanceof z.ZodType)) throw invalid();

      const key = `${sourcePrefix}${kind}.ndjson.gz`;
      validateKey(key);

      if (!key.startsWith(sourcePrefix)) throw invalid();

      entries.set(kind, { key, schema });
    }

    if (entries.size === 0) throw invalid();

    return entries;
  } catch {
    throw invalid();
  }
}

function entryFor(entries: Map<string, Entry>, kind: string): Entry {
  const entry = entries.get(kind);

  if (entry === undefined) throw invalid();

  return entry;
}

// Persist object and array records only if the validated JSON is lossless.
// Scalar records may transform (for example a decimal string to a number).
function checkFields(input: unknown, parsed: unknown): void {
  if (
    input !== null &&
    typeof input === 'object' &&
    !isDeepStrictEqual(input, parsed)
  )
    throw invalid();
}

async function cancellable<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const stopped = Promise.withResolvers<never>();
  const cancel = () => {
    stopped.reject(new ImportError('cancelled'));
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    return await Promise.race([work, stopped.promise]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/**
 * Preserve the JSON input representation so a transforming schema receives
 * its input type on every read. Validate the exact bytes being persisted.
 *
 * Connector schemas should use strict objects for wire records so that
 * undeclared source fields cannot enter a snapshot.
 */
async function encodeRecord(
  schema: z.ZodType,
  record: unknown,
): Promise<Buffer> {
  let oversized = false;

  try {
    // Reject lossy JSON conversions and bound serialization work before
    // constructing the UTF-8 buffer.
    let remaining = MAX_RECORD_BYTES;

    const ancestors = new Set<object>();
    // Inspect descriptors before JSON.stringify can invoke getters or toJSON.
    function inspect(value: unknown): void {
      if (typeof value === 'string') remaining -= value.length + 2;
      else if (typeof value === 'number') {
        if (!Number.isFinite(value) || Object.is(value, -0)) throw invalid();
        remaining--;
      } else if (value === null || typeof value === 'boolean') remaining -= 4;
      else if (typeof value === 'object') {
        if (isProxy(value) || ancestors.has(value)) throw invalid();
        const proto: unknown = Object.getPrototypeOf(value);
        const array = Array.isArray(value);
        if (
          array
            ? proto !== Array.prototype
            : proto !== Object.prototype && proto !== null
        )
          throw invalid();
        const keys = Reflect.ownKeys(value);
        if (array && keys.length !== value.length + 1) throw invalid();
        ancestors.add(value);
        remaining -= 2;
        for (const name of keys) {
          if (array && name === 'length') continue;
          const field = Object.getOwnPropertyDescriptor(value, name);
          if (
            typeof name !== 'string' ||
            !field?.enumerable ||
            !Object.hasOwn(field, 'value')
          )
            throw invalid();
          if (
            array &&
            (!/^(0|[1-9][0-9]*)$/.test(name) || Number(name) >= value.length)
          )
            throw invalid();
          if (!array) remaining -= name.length;
          inspect(field.value);
        }
        ancestors.delete(value);
      } else throw invalid();
      if (remaining < 0) {
        oversized = true;
        throw invalid();
      }
    }
    inspect(record);
    const json = JSON.stringify(record);
    if (typeof json !== 'string') throw invalid();

    if (Buffer.byteLength(json, 'utf8') > MAX_RECORD_BYTES) {
      oversized = true;
      throw invalid();
    }

    const wireValue: unknown = JSON.parse(json);
    // Check the original too. A built-in raw JSON wrapper can substitute
    // a scalar during serialization without a user-defined toJSON hook.
    if (
      !isDeepStrictEqual(record, wireValue) ||
      JSON.stringify(wireValue) !== json
    )
      throw invalid();
    const parsed = await schema.parseAsync(wireValue);
    checkFields(JSON.parse(json), parsed);

    return Buffer.from(`${json}\n`, 'utf8');
  } catch {
    throw new ImportError(oversized ? 'too_large' : 'unexpected_response');
  }
}

async function* gzipBytes(gzip: Gzip): Bytes {
  const chunks: AsyncIterable<unknown> = gzip;

  for await (const chunk of chunks) {
    if (!isUint8Array(chunk)) throw invalid();
    yield chunk;
  }

  if (!gzip.readableEnded) {
    throw new ImportError('internal');
  }
}

function createWriter<R extends RecordSchemas>(
  store: ObjectStore,
  entries: Map<string, Entry>,
  isolated: boolean,
): SnapshotWriter<R> & {
  abort(): Promise<void>;
  close(): Promise<{ counts: Record<string, number> }>;
} {
  const channels = new Map<string, Channel>();
  const uploads: Promise<void>[] = [];
  const completed: string[] = [];
  const cancellation = new AbortController();

  let failure: ImportErrorCode | undefined;
  let cleanup: Promise<void>[] = [];
  let pending: Promise<void> | undefined;
  let closing: Promise<{ counts: Record<string, number> }> | undefined;

  // A retry may already have published its own files under this source.
  async function removeAttemptKey(key: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await delay(50 * 2 ** (attempt - 1));
      try {
        await store.delete(key);
        return;
      } catch {
        // Preserve the original failure. Run cleanup can retry the prefix.
      }
    }
  }

  function fail(code: ImportErrorCode): void {
    if (failure !== undefined) return;

    failure = code;
    cancellation.abort();
    // Clean up earlier completions even if a sibling upload is stalled.
    cleanup = completed.map(removeAttemptKey);

    for (const channel of channels.values()) {
      channel.gzip.destroy();
    }
  }

  function checkFailure(): void {
    if (failure !== undefined) throw new ImportError(failure);
  }

  async function upload(key: string, gzip: Gzip): Promise<void> {
    try {
      await store.put(key, gzipBytes(gzip), {
        contentType: 'application/x-ndjson',
        contentEncoding: 'gzip',
      });

      // A successful adapter must have consumed the complete stream.
      if (!gzip.readableEnded) fail('internal');
    } catch (error) {
      // Observe every upload rejection immediately, even if the connector
      // has not called close() yet.
      fail(storageCode(error));
    } finally {
      // An adapter may finish after timeout and even after run cleanup.
      // Its acknowledgement might also be lost, so cover rejected puts too.
      if (isolated) {
        if (cancellation.signal.aborted) await removeAttemptKey(key);
        else completed.push(key);
      }
    }
  }

  function open(kind: string, entry: Entry): Channel {
    checkFailure();

    const existing = channels.get(kind);
    if (existing !== undefined) return existing;

    const gzip = createGzip();
    const channel = { gzip, count: 0 };

    channels.set(kind, channel);

    gzip.on('error', () => {
      fail('internal');
    });

    uploads.push(upload(entry.key, gzip));
    checkFailure();

    return channel;
  }

  async function append(kind: string, record: unknown): Promise<void> {
    checkFailure();

    let entry: Entry;
    let line: Buffer;

    try {
      entry = entryFor(entries, kind);
      line = await cancellable(
        encodeRecord(entry.schema, record),
        cancellation.signal,
      );
    } catch (error) {
      fail(
        error instanceof ImportError && error.code === 'too_large'
          ? 'too_large'
          : 'unexpected_response',
      );

      throw new ImportError(failure ?? 'unexpected_response');
    }

    checkFailure();

    try {
      const channel = open(kind, entry);

      // Never retain a queue of source records. The connector awaits each
      // write, and a slow upload eventually stops the gzip writable side.
      if (!channel.gzip.write(line)) {
        await once(channel.gzip, 'drain', {
          signal: cancellation.signal,
        });
      }

      checkFailure();
      channel.count += 1;
    } catch {
      fail('internal');
      throw new ImportError(failure ?? 'internal');
    }
  }

  async function finish(): Promise<{ counts: Record<string, number> }> {
    if (pending !== undefined) {
      try {
        await pending;
      } catch {
        // append() has already recorded the sanitized failure.
        fail('internal');
      }
    }

    try {
      checkFailure();

      // An empty declared kind gets a valid empty gzip member. A missing
      // object is therefore distinguishable from a successful empty fetch.
      for (const [kind, entry] of entries) {
        open(kind, entry).gzip.end();
      }
    } catch {
      fail('internal');
    }

    await Promise.all(uploads);
    if (cleanup.length) await Promise.all(cleanup);
    checkFailure();
    // After close succeeds, abort may follow a lost publication acknowledgement.
    completed.length = 0;

    const counts: Record<string, number> = {};

    for (const [kind, channel] of channels) {
      counts[kind] = channel.count;
    }

    return { counts };
  }

  return {
    async write(kind, record) {
      checkFailure();

      if (closing !== undefined) {
        throw new ImportError('internal');
      }

      // Reject overlapping writes instead of creating an unbounded queue
      // of promises retaining records supplied by a fast producer.
      if (pending !== undefined) {
        fail('internal');
        throw new ImportError('internal');
      }

      pending = append(kind, record);

      try {
        await pending;
      } finally {
        pending = undefined;
      }
    },

    async abort() {
      // Attempt-scoped uploads also remove their own late completions.
      fail('cancelled');
      // ObjectStore.put has no cancellation option. A stalled consumer
      // must not keep the producer blocked. Destroying the stream prevents
      // completion when the adapter resumes. close() drains its promises.
      await Promise.allSettled([pending]);
    },

    close() {
      closing ??= finish();
      return closing;
    },
  };
}

/**
 * Copy bounded pieces before requesting another adapter chunk. An adapter
 * may reuse its input buffer as soon as the consumer advances.
 */
async function* compressedInput(source: Bytes): Bytes {
  for await (const chunk of source) {
    if (!isUint8Array(chunk)) throw invalid();

    for (
      let offset = 0;
      offset < chunk.byteLength;
      offset += INPUT_CHUNK_BYTES
    ) {
      yield Buffer.from(chunk.subarray(offset, offset + INPUT_CHUNK_BYTES));
    }
  }
}

/**
 * Split on bytes, then decode complete lines. UTF-8 characters can span
 * arbitrary adapter and gunzip chunk boundaries.
 */
async function* lines(source: Bytes): AsyncIterable<string> {
  const input = Readable.from(compressedInput(source), {
    objectMode: false,
    highWaterMark: INPUT_CHUNK_BYTES,
  });

  const gunzip = createGunzip();
  const chunks: AsyncIterable<unknown> = gunzip;

  const completed = pipeline(input, gunzip).then(
    () => true,
    () => false,
  );

  const line = Buffer.alloc(MAX_RECORD_BYTES);
  const decoder = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  });

  let used = 0;
  let oversized = false;

  try {
    for await (const chunk of chunks) {
      if (!isUint8Array(chunk)) throw invalid();

      let start = 0;

      while (start < chunk.byteLength) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.byteLength : newline;
        const length = end - start;

        if (length > MAX_RECORD_BYTES - used) {
          oversized = true;
          throw invalid();
        }

        line.set(chunk.subarray(start, end), used);
        used += length;

        if (newline === -1) break;

        // A blank line is malformed. An empty gzip stream is valid.
        if (used === 0) throw invalid();

        const text = decoder.decode(line.subarray(0, used));
        used = 0;
        start = newline + 1;

        yield text;
      }
    }

    // Require newline-terminated records and a valid gzip trailer.
    if (!(await completed) || used !== 0) throw invalid();
  } catch {
    throw new ImportError(oversized ? 'too_large' : 'unexpected_response');
  } finally {
    // Also release the backend stream when a reader stops early.
    input.destroy();
    gunzip.destroy();
    await completed;
  }
}

export function createSnapshotStore(
  store: ObjectStore,
  orgId: string,
  runId: string,
  uploads?: ReadonlyMap<string, string | undefined>,
): SnapshotStore {
  const prefix = runPrefix(orgId, runId);

  const reader: SnapshotReader = {
    async *read<R extends RecordSchemas, K extends keyof R & string>(
      sourceId: string,
      schemas: R,
      kind: K,
    ): AsyncIterable<z.output<R[K]>> {
      const entries = entriesFor(
        prefix,
        sourceId,
        schemas,
        uploads?.get(sourceId),
      );
      const entry = entryFor(entries, kind);

      const schema = schemas[kind];

      if (schema === undefined || schema !== entry.schema) {
        throw invalid();
      }

      let source: Bytes;

      try {
        source = await store.get(entry.key);
      } catch (error) {
        // Missing objects and backend failures cannot represent zero rows.
        throw new ImportError(storageCode(error));
      }

      for await (const line of lines(source)) {
        let parsed: z.output<R[K]>;

        try {
          const value: unknown = JSON.parse(line);
          // Require exactly the JSON emitted by the snapshot writer.
          if (JSON.stringify(value) !== line) throw invalid();
          parsed = await z.parseAsync<R[K]>(schema, value);
          checkFields(JSON.parse(line), parsed);
        } catch {
          throw invalid();
        }

        yield parsed;
      }
    },
  };

  return {
    writer<R extends RecordSchemas>(sourceId: string, schemas: R) {
      const uploadId = uploads?.get(sourceId);
      return createWriter<R>(
        store,
        entriesFor(prefix, sourceId, schemas, uploadId),
        uploadId !== undefined,
      );
    },

    reader,

    async deleteAll() {
      try {
        await store.deletePrefix(prefix);
      } catch (error) {
        throw new ImportError(storageCode(error));
      }
    },
  };
}
