import { createStore, type ObjectStore, ObjectStoreError } from './store.ts';

async function* copy(bytes: Uint8Array) {
  yield Promise.resolve(new Uint8Array(bytes));
}

export function createMemoryObjectStore(
  options: { maxObjectBytes?: number } = {},
): ObjectStore & { keys(): string[] } {
  const objects = new Map<string, Uint8Array>();
  const keys = () => [...objects.keys()].sort();
  const store = createStore(
    {
      async write(key, chunks) {
        const parts: Uint8Array[] = [];
        for await (const chunk of chunks) parts.push(chunk);
        objects.set(key, Buffer.concat(parts));
      },

      read(key) {
        const bytes = objects.get(key);
        return bytes
          ? Promise.resolve(copy(bytes))
          : Promise.reject(new ObjectStoreError('not_found'));
      },

      head(key) {
        const bytes = objects.get(key);
        return Promise.resolve(bytes ? { size: bytes.byteLength } : null);
      },

      *list(prefix) {
        for (const key of keys()) {
          const bytes = objects.get(key);
          if (bytes && key.startsWith(prefix)) {
            yield { key, size: bytes.byteLength };
          }
        }
      },

      delete(key) {
        objects.delete(key);
        return Promise.resolve();
      },

      deleteMany(batch) {
        for (const key of batch) objects.delete(key);
        return Promise.resolve();
      },
    },
    options.maxObjectBytes,
  );
  return { ...store, keys };
}
