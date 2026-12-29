import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export interface SecretWriter {
  /** Always creates a fresh secret, including when replacing a credential. */
  put(input: { orgId: string; name: string; value: string }): Promise<string>;
  /** Idempotent, including after a previous successful delete. */
  destroy(ref: string): Promise<void>;
}

export interface SecretReader {
  get(ref: string): Promise<string>;
}

export class SecretStoreError extends Error {
  readonly code:
    | 'invalid_ref'
    | 'invalid_name'
    | 'not_found'
    | 'decrypt_failed'
    | 'wrong_backend'
    | 'backend';

  constructor(code: SecretStoreError['code'], options?: ErrorOptions) {
    const cause = options?.cause;
    super(
      'Secret store operation failed',
      options &&
        'cause' in options &&
        (cause instanceof Error || cause === undefined)
        ? { cause }
        : undefined,
    );
    this.name = 'SecretStoreError';
    this.code = code;
  }
}

type Backend = 'gsm' | 'file';
const nameSchema = z.string().regex(/^import-[a-z0-9-]{1,180}$/);
const refPattern = /^(gsm|file):(tactus-(.+)-[0-9a-f]{12})$/;

export function parseSecretRef(raw: string): { backend: Backend; id: string } {
  const match = typeof raw === 'string' ? refPattern.exec(raw) : null;
  const [, backend, id, name] = match ?? [];
  if (
    (backend !== 'gsm' && backend !== 'file') ||
    !id ||
    !nameSchema.safeParse(name).success
  ) {
    throw new SecretStoreError('invalid_ref');
  }
  return { backend, id };
}

export function secretId(ref: string, expected: Backend): string {
  const { backend, id } = parseSecretRef(ref);
  if (backend !== expected) throw new SecretStoreError('wrong_backend');
  return id;
}

export function newSecretId(name: string): string {
  if (!nameSchema.safeParse(name).success) {
    throw new SecretStoreError('invalid_name');
  }
  return `tactus-${name}-${randomBytes(6).toString('hex')}`;
}
