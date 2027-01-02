import { z } from 'zod';

const HostedEnvironment = z.enum(['staging', 'production']);

// The reviewed deployment target must be supplied independently of process.env.
export interface ImportTarget {
  environment: z.infer<typeof HostedEnvironment>;
  projectId: string;
  region: string;
}

/** Project and region syntax are validated by @tactus/secrets. */
export function hostedSecrets(env: NodeJS.ProcessEnv, target: ImportTarget) {
  if (
    !HostedEnvironment.safeParse(target.environment).success ||
    env.TACTUS_ENV !== target.environment ||
    env.TACTUS_SECRET_STORE !== 'gcp' ||
    env.GOOGLE_CLOUD_PROJECT !== target.projectId ||
    env.TACTUS_SECRET_REGION !== target.region ||
    env.TACTUS_SECRETS_KEY !== undefined ||
    env.TACTUS_SECRETS_DIR !== undefined ||
    env.TACTUS_S3_MEDIA_BUCKET !== undefined ||
    (env.TACTUS_S3_BUCKET_MEDIA !== undefined &&
      env.TACTUS_S3_BUCKET_MEDIA !== 'tactus-' + target.environment + '-media')
  )
    throw new Error('Invalid hosted import secret store');
  return {
    TACTUS_SECRET_STORE: 'gcp',
    GOOGLE_CLOUD_PROJECT: target.projectId,
    TACTUS_SECRET_REGION: target.region,
  };
}
