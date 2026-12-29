import { isUint8Array } from 'node:util/types';

interface PutOptions {
  contentType?: string;
  contentEncoding?: string;
}

interface Size {
  size: number;
}

type Entry = Size & { key: string };
type Stream = AsyncIterable<Uint8Array>;

export interface ObjectStore {
  put(key: string, body: Uint8Array | Stream, opts?: PutOptions): Promise<Size>;
  get(key: string): Promise<Stream>;
  head(key: string): Promise<Size | null>;
  list(prefix: string): AsyncIterable<Entry>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<number>;
}

export class ObjectStoreError extends Error {
  readonly code: 'invalid_key' | 'not_found' | 'too_large' | 'backend';

  constructor(code: ObjectStoreError['code'], options?: ErrorOptions) {
    const cause = options?.cause;
    super(
      code === 'invalid_key'
        ? 'Invalid object key'
        : code === 'not_found'
          ? 'Object not found'
          : code === 'too_large'
            ? 'Object exceeds size limit'
            : 'Object storage request failed',
      options &&
        'cause' in options &&
        (cause instanceof Error || cause === undefined)
        ? { cause }
        : undefined,
    );
    this.name = 'ObjectStoreError';
    this.code = code;
  }
}

export function validateKey(key: string): void {
  // The alphabet is ASCII, so every accepted character is exactly one byte.
  if (
    typeof key !== 'string' ||
    key.length > 1024 ||
    !/^[a-z0-9][a-z0-9/_.=-]*$/.test(key) ||
    key.includes('//') ||
    key.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new ObjectStoreError('invalid_key');
  }
}

export function validatePrefix(prefix: string): void {
  validateKey(prefix);
  if (!prefix.endsWith('/')) throw new ObjectStoreError('invalid_key');
}

interface Backend {
  write(key: string, chunks: Stream, opts: PutOptions): Promise<void>;
  read(key: string): Promise<Stream>;
  head(key: string): Promise<Size | null>;
  list(prefix: string): AsyncIterable<Entry> | Iterable<Entry>;
  delete(key: string): Promise<void>;
  deleteMany(keys: string[]): Promise<void>;
}

/** Both adapters validate before touching the backend or pulling the first chunk. */
export function createStore(
  backend: Backend,
  maxObjectBytes = 512 * 1024 * 1024,
): ObjectStore {
  if (!Number.isSafeInteger(maxObjectBytes) || maxObjectBytes < 0) {
    throw new RangeError('Invalid maxObjectBytes');
  }

  async function* list(prefix: string): AsyncIterable<Entry> {
    validatePrefix(prefix);
    for await (const entry of backend.list(prefix)) {
      // Never feed an out-of-prefix result back to a bulk delete.
      if (!entry.key.startsWith(prefix)) throw new ObjectStoreError('backend');
      validateKey(entry.key);
      yield entry;
    }
  }

  return {
    async put(key, body, opts = {}) {
      validateKey(key);
      if (isUint8Array(body) && body.byteLength > maxObjectBytes) {
        throw new ObjectStoreError('too_large');
      }
      let size = 0;
      function count(chunk: Uint8Array) {
        if (chunk.byteLength > maxObjectBytes - size) {
          throw new ObjectStoreError('too_large');
        }
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > maxObjectBytes) throw new ObjectStoreError('too_large');
        // Producers may reuse their buffers as soon as we pull the next chunk.
        return bytes;
      }
      async function* chunks() {
        if (isUint8Array(body)) {
          yield count(body);
          return;
        }
        try {
          for await (const chunk of body) {
            if (!isUint8Array(chunk)) throw new ObjectStoreError('backend');
            const bytes = count(chunk);
            if (bytes.length) yield bytes;
          }
        } catch (error) {
          // A producer error can quote the data. Never attach it to the error.
          throw new ObjectStoreError(
            error instanceof ObjectStoreError && error.code === 'too_large'
              ? 'too_large'
              : 'backend',
          );
        }
      }
      await backend.write(key, chunks(), opts);
      return { size };
    },

    async get(key) {
      validateKey(key);
      return backend.read(key);
    },

    async head(key) {
      validateKey(key);
      return backend.head(key);
    },

    list,

    async delete(key) {
      validateKey(key);
      await backend.delete(key);
    },

    async deletePrefix(prefix) {
      let batch: string[] = [];
      let deleted = 0;
      for await (const { key } of list(prefix)) {
        batch.push(key);
        if (batch.length === 1000) {
          await backend.deleteMany(batch);
          deleted += batch.length;
          batch = [];
        }
      }
      if (batch.length) {
        await backend.deleteMany(batch);
        deleted += batch.length;
      }
      return deleted;
    },
  };
}
