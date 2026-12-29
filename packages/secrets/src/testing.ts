import {
  newSecretId,
  secretId,
  type SecretReader,
  SecretStoreError,
  type SecretWriter,
} from './store.ts';

/** Isolated per call. Uses file refs so the same parser runs in unit tests. */
export function createMemorySecrets(): {
  writer: SecretWriter;
  reader: SecretReader;
  size(): number;
} {
  const values = new Map<string, string>();
  return {
    writer: {
      async put({ name, value }) {
        const id = newSecretId(name);
        if (values.has(id)) throw new SecretStoreError('backend');
        values.set(id, value);
        return Promise.resolve(`file:${id}`);
      },
      async destroy(ref) {
        values.delete(secretId(ref, 'file'));
        return Promise.resolve();
      },
    },
    reader: {
      async get(ref) {
        const value = values.get(secretId(ref, 'file'));
        if (value === undefined) throw new SecretStoreError('not_found');
        return Promise.resolve(value);
      },
    },
    size: () => values.size,
  };
}
