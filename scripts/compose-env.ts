// Template only. Never read the caller's environment or create a credentials file.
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

if (import.meta.main) {
  if (process.argv.length !== 2) {
    process.stderr.write('Usage: node scripts/compose-env.ts\n');
    process.exitCode = 1;
  } else {
    process.stdout.write(composeEnvTemplate());
  }
}
