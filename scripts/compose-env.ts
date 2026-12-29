import { randomBytes } from 'node:crypto';
import { linkSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const variables = [
  'TACTUS_PG_ADMIN_PASSWORD',
  'TACTUS_APP_DB_PASSWORD',
  'TACTUS_MIGRATOR_DB_PASSWORD',
  'TACTUS_WORKER_DB_PASSWORD',
  'TACTUS_AUTH_SECRET',
  'TACTUS_GARAGE_RPC_SECRET',
  'TACTUS_GARAGE_ADMIN_TOKEN',
  'TACTUS_S3_ACCESS_KEY_ID',
  'TACTUS_S3_SECRET_ACCESS_KEY',

  'TACTUS_HTTP_PORT',
  'TACTUS_AUTH_MAIL_FROM',
  'TACTUS_BOOTSTRAP_EMAILS',
  'TACTUS_MAIL_FROM_DOMAINS',
  'TACTUS_NOTIFY_MAIL_DOMAIN',
  'TACTUS_SMTP_HOST',
  'TACTUS_SMTP_PORT',
  'TACTUS_SMTP_SECURITY',
  'TACTUS_SMTP_ALLOW_INSECURE',
  'TACTUS_SMTP_USER',
  'TACTUS_SMTP_PASSWORD',

  // Reserved for #47 and #150. Do not pass these to the app yet.
  'TACTUS_SECRET_STORE',
  'TACTUS_SECRETS_DIR',
  'TACTUS_SECRETS_KEY',
  'TACTUS_S3_ENDPOINT',
  'TACTUS_S3_REGION',
  'TACTUS_S3_MEDIA_BUCKET',
  'TACTUS_S3_IMPORTS_BUCKET',
];

export function composeEnvTemplate(): string {
  return variables.map((name) => `${name}=\n`).join('');
}

function generate(force: boolean) {
  const password = () => randomBytes(32).toString('base64url');
  const values: Record<string, string> = {
    TACTUS_PG_ADMIN_PASSWORD: password(),
    TACTUS_APP_DB_PASSWORD: password(),
    TACTUS_MIGRATOR_DB_PASSWORD: password(),
    TACTUS_WORKER_DB_PASSWORD: password(),
    TACTUS_AUTH_SECRET: randomBytes(48).toString('base64url'),
    TACTUS_GARAGE_RPC_SECRET: randomBytes(32).toString('hex'),
    TACTUS_GARAGE_ADMIN_TOKEN: randomBytes(32).toString('hex'),
    TACTUS_S3_ACCESS_KEY_ID: 'GK' + randomBytes(12).toString('hex'),
    TACTUS_S3_SECRET_ACCESS_KEY: randomBytes(32).toString('hex'),
    TACTUS_SECRETS_KEY: password(),
  };
  // Publish a complete private file. Neither path follows an existing .env symlink.
  const path = 'deploy/compose/.env';
  const tmp = path + '.tmp-' + randomBytes(12).toString('hex');
  const body = variables
    .map((name) => name + '=' + (values[name] ?? '') + '\n')
    .join('');
  writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' });
  try {
    if (force) renameSync(tmp, path);
    else linkSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

if (import.meta.main) {
  const force = process.argv.length === 3 && process.argv[2] === '--force';
  if (process.argv.length !== 2 && !force) {
    process.stderr.write('Usage: node scripts/compose-env.ts [--force]\n');
    process.exitCode = 1;
  } else {
    try {
      generate(force);
      process.stdout.write(composeEnvTemplate());
    } catch (error) {
      process.stderr.write(
        error instanceof Error && 'code' in error && error.code === 'EEXIST'
          ? 'Refusing to overwrite deploy/compose/.env without --force\n'
          : 'Could not write deploy/compose/.env\n',
      );
      process.exitCode = 1;
    }
  }
}
