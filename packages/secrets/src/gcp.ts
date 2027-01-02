import { z } from 'zod';
import {
  newSecretId,
  secretId,
  type SecretReader,
  SecretStoreError,
  type SecretWriter,
} from './store.ts';

/** The request and response fields used by the adapter. */
export interface SecretManagerLike {
  createSecret(request: {
    parent: string;
    secretId: string;
    secret: {
      replication: { userManaged: { replicas: { location: string }[] } };
      labels: Record<string, string>;
    };
  }): Promise<unknown>;
  addSecretVersion(request: {
    parent: string;
    payload: { data: Uint8Array };
  }): Promise<unknown>;
  deleteSecret(request: { name: string }): Promise<unknown>;
  accessSecretVersion(request: {
    name: string;
  }): Promise<
    [{ payload?: { data?: Uint8Array | string | null } | null }, ...unknown[]]
  >;
}

// Composition roots can inject role-specific clients without ever receiving
// the opposite capability. SecretManagerLike remains the full SDK contract.
export type SecretManagerWriter = Pick<
  SecretManagerLike,
  'createSecret' | 'addSecretVersion' | 'deleteSecret'
>;
export type SecretManagerReader = Pick<
  SecretManagerLike,
  'accessSecretVersion'
>;

interface GcpOptions<Client> {
  projectId: string;
  client: Client;
}

const project = z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
const location = z.string().regex(/^[a-z]+(?:-[a-z]+)+[0-9]+$/);

export function validProject(id: string | undefined): string {
  const parsed = project.safeParse(id);
  if (!parsed.success) throw new Error('Invalid GOOGLE_CLOUD_PROJECT');
  return parsed.data;
}

export function validRegion(region: string | undefined): string {
  const parsed = location.safeParse(region);
  if (!parsed.success) throw new Error('Invalid TACTUS_SECRET_REGION');
  return parsed.data;
}

// Like the S3 adapter, retain an ordinary SDK exception as the cause after
// removing its text, stack and metadata. All can echo credentials or refs.
function grpcError(error: unknown) {
  const status =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
  const code = status === 5 ? 'not_found' : 'backend';
  let cause: Error;
  if (
    error instanceof Error &&
    Object.getPrototypeOf(error) === Error.prototype &&
    Object.isExtensible(error) &&
    Reflect.ownKeys(error).every(
      (key) => Object.getOwnPropertyDescriptor(error, key)?.configurable,
    )
  ) {
    for (const key of Reflect.ownKeys(error))
      Reflect.deleteProperty(error, key);
    cause = error;
    cause.message = 'Secret Manager request failed';
  } else {
    cause = new Error('Secret Manager request failed');
  }
  if (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 0 &&
    status <= 16
  ) {
    Object.assign(cause, { code: status });
  }
  return new SecretStoreError(code, { cause });
}

async function remove(client: SecretManagerWriter, name: string) {
  try {
    await client.deleteSecret({ name });
  } catch (error) {
    const mapped = grpcError(error);
    if (mapped.code !== 'not_found') throw mapped;
  }
}

export function createGcpSecretWriter({
  projectId,
  region,
  client,
}: GcpOptions<SecretManagerWriter> & { region: string }): SecretWriter {
  const parent = `projects/${validProject(projectId)}`;
  validRegion(region);
  return {
    async put({ orgId, name, value }) {
      const id = newSecretId(name);
      const resource = `${parent}/secrets/${id}`;
      try {
        await client.createSecret({
          parent,
          secretId: id,
          secret: {
            replication: { userManaged: { replicas: [{ location: region }] } },
            labels: {
              'tactus-org': orgId,
              'tactus-purpose': 'import-credential',
            },
          },
        });
      } catch (error) {
        throw grpcError(error);
      }
      try {
        await client.addSecretVersion({
          parent: resource,
          payload: { data: Buffer.from(value) },
        });
      } catch (error) {
        const original = grpcError(error);
        try {
          await remove(client, resource);
        } catch {
          // A failed cleanup must not mask the original request failure.
        }
        throw original;
      }
      return `gsm:${id}`;
    },
    async destroy(ref) {
      await remove(client, `${parent}/secrets/${secretId(ref, 'gsm')}`);
    },
  };
}

export function createGcpSecretReader({
  projectId,
  client,
}: GcpOptions<SecretManagerReader>): SecretReader {
  const parent = `projects/${validProject(projectId)}`;
  return {
    async get(ref) {
      const name = `${parent}/secrets/${secretId(ref, 'gsm')}/versions/latest`;
      try {
        const [version] = await client.accessSecretVersion({ name });
        const data = version.payload?.data;
        if (data != null) {
          return typeof data === 'string'
            ? Buffer.from(data, 'base64').toString('utf8')
            : Buffer.from(data).toString('utf8');
        }
      } catch (error) {
        throw grpcError(error);
      }
      throw new SecretStoreError('backend');
    },
  };
}
