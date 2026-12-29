import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isUint8Array } from 'node:util/types';
import { z } from 'zod';
import {
  newSecretId,
  secretId,
  type SecretReader,
  SecretStoreError,
  type SecretWriter,
} from './store.ts';

interface FileOptions {
  dir: string;
  key: Uint8Array;
}

const base64 = z.base64().transform((text) => Buffer.from(text, 'base64'));
const envelope = z.strictObject({
  v: z.literal(1),
  iv: base64.refine((bytes) => bytes.length === 12),
  tag: base64.refine((bytes) => bytes.length === 16),
  ct: base64,
});

function configure({ dir, key }: FileOptions) {
  if (!dir.trim() || dir.includes('\0'))
    throw new Error('Invalid TACTUS_SECRETS_DIR');
  if (!isUint8Array(key) || key.byteLength !== 32)
    throw new Error('Invalid TACTUS_SECRETS_KEY');
  return { dir: resolve(dir), key: Buffer.from(key) };
}

async function pathFor(dir: string, id: string) {
  try {
    const stat = await lstat(dir);
    if (
      stat.isDirectory() &&
      (process.platform === 'win32' || (stat.mode & 0o022) === 0)
    ) {
      return join(dir, `${id}.json`);
    }
  } catch {
    // Filesystem errors include paths, so never attach them as causes.
  }
  throw new SecretStoreError('backend');
}

function aad(id: string) {
  return Buffer.from(`tactus-secret:v1:${id}`);
}

function encrypt(id: string, key: Buffer, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(id));
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  });
}

function decrypt(id: string, key: Buffer, raw: string) {
  try {
    const { iv, tag, ct } = envelope.parse(JSON.parse(raw));
    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: 16,
    });
    decipher.setAAD(aad(id));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new SecretStoreError('decrypt_failed');
  }
}

function missing(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

// A single exclusive staging name per ID serializes even a random ID collision.
// Refuse an existing destination before rename, which could otherwise overwrite it.
async function publish(path: string, data: string) {
  const temp = `${path}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await lstat(path);
      throw new SecretStoreError('backend');
    } catch (error) {
      if (!missing(error)) throw error;
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

export function createFileSecretWriter(options: FileOptions): SecretWriter {
  const { dir, key } = configure(options);
  return {
    async put({ name, value }) {
      const id = newSecretId(name);
      const path = await pathFor(dir, id);
      try {
        await publish(path, encrypt(id, key, value));
      } catch {
        throw new SecretStoreError('backend');
      }
      return `file:${id}`;
    },
    async destroy(ref) {
      const path = await pathFor(dir, secretId(ref, 'file'));
      try {
        await unlink(path);
      } catch (error) {
        if (!missing(error)) throw new SecretStoreError('backend');
      }
    },
  };
}

export function createFileSecretReader(options: FileOptions): SecretReader {
  const { dir, key } = configure(options);
  return {
    async get(ref) {
      const id = secretId(ref, 'file');
      const path = await pathFor(dir, id);
      let raw;
      try {
        await using handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        raw = await handle.readFile('utf8');
      } catch (error) {
        throw new SecretStoreError(missing(error) ? 'not_found' : 'backend');
      }
      return decrypt(id, key, raw);
    },
  };
}
