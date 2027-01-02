import { z } from 'zod';
import { createFileSecretReader, createFileSecretWriter } from './file.ts';
import {
  createGcpSecretReader,
  createGcpSecretWriter,
  type SecretManagerLike,
  type SecretManagerReader,
  type SecretManagerWriter,
  validProject,
  validRegion,
} from './gcp.ts';
import type { SecretReader, SecretWriter } from './store.ts';

export {
  createFileSecretReader,
  createFileSecretWriter,
  createGcpSecretReader,
  createGcpSecretWriter,
  type SecretManagerLike,
  type SecretManagerReader,
  type SecretManagerWriter,
};
export {
  parseSecretRef,
  type SecretReader,
  type SecretWriter,
  SecretStoreError,
} from './store.ts';

function options<Client extends SecretManagerReader | SecretManagerWriter>(
  env: NodeJS.ProcessEnv,
  client?: Client,
) {
  switch (env.TACTUS_SECRET_STORE) {
    case 'file': {
      const dir = env.TACTUS_SECRETS_DIR;
      if (!dir) throw new Error('Missing TACTUS_SECRETS_DIR');
      const result = z
        .union([z.base64().length(44), z.base64url().length(43)])
        .safeParse(env.TACTUS_SECRETS_KEY);
      if (!result.success) throw new Error('Invalid TACTUS_SECRETS_KEY');
      // Node accepts mixed alphabets and noncanonical padding bits. Require an
      // exact round trip, then let the file factory verify the decoded size.
      const encoding = result.data.length === 43 ? 'base64url' : 'base64';
      const key = Buffer.from(result.data, encoding);
      if (key.toString(encoding) !== result.data)
        throw new Error('Invalid TACTUS_SECRETS_KEY');
      return { store: 'file' as const, dir, key };
    }
    case 'gcp': {
      const projectId = validProject(env.GOOGLE_CLOUD_PROJECT);
      const region = validRegion(env.TACTUS_SECRET_REGION);
      if (!client)
        throw new Error('TACTUS_SECRET_STORE requires a Secret Manager client');
      return { store: 'gcp' as const, projectId, region, client };
    }
    default:
      throw new Error('Invalid TACTUS_SECRET_STORE');
  }
}

export function secretWriterFromEnv(
  env: NodeJS.ProcessEnv,
  client?: SecretManagerWriter,
): SecretWriter {
  const config = options(env, client);
  return config.store === 'file'
    ? createFileSecretWriter(config)
    : createGcpSecretWriter(config);
}

export function secretReaderFromEnv(
  env: NodeJS.ProcessEnv,
  client?: SecretManagerReader,
): SecretReader {
  const config = options(env, client);
  return config.store === 'file'
    ? createFileSecretReader(config)
    : createGcpSecretReader(config);
}
