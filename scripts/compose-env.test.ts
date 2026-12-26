import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { composeEnvTemplate } from './compose-env.ts';

const script = fileURLToPath(new URL('./compose-env.ts', import.meta.url));

test('the template covers each Compose interpolation once, plus the reserved adapter settings', () => {
  const expected = new Set([
    'TACTUS_SECRET_STORE',
    'TACTUS_SECRETS_DIR',
    'TACTUS_SECRETS_KEY',
    'TACTUS_S3_ENDPOINT',
    'TACTUS_S3_REGION',
    'TACTUS_S3_MEDIA_BUCKET',
    'TACTUS_S3_IMPORTS_BUCKET',
  ]);
  for (const file of ['compose.yaml', 'compose.dev.yaml']) {
    const source = readFileSync(
      new URL(`../deploy/compose/${file}`, import.meta.url),
      'utf8',
    );
    for (const match of source.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) {
      const name = match[1];
      if (name === undefined) throw new Error('Missing interpolation name');
      expected.add(name);
    }
  }
  const lines = composeEnvTemplate().trimEnd().split('\n');
  expect(lines.toSorted()).toEqual(
    [...expected].map((name) => `${name}=`).sort(),
  );
});

test('the admin, all three database roles, auth and Garage have separate empty slots', () => {
  expect(composeEnvTemplate().split('\n')).toEqual(
    expect.arrayContaining([
      'TACTUS_PG_ADMIN_PASSWORD=',
      'TACTUS_APP_DB_PASSWORD=',
      'TACTUS_MIGRATOR_DB_PASSWORD=',
      'TACTUS_WORKER_DB_PASSWORD=',
      'TACTUS_AUTH_SECRET=',
      'TACTUS_GARAGE_RPC_SECRET=',
      'TACTUS_GARAGE_ADMIN_TOKEN=',
      'TACTUS_S3_ACCESS_KEY_ID=',
      'TACTUS_S3_SECRET_ACCESS_KEY=',
    ]),
  );
});

test('the CLI emits only empty assignments even when the caller supplies values', () => {
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: {
      TACTUS_AUTH_SECRET: 'synthetic-canary',
      TACTUS_SMTP_PASSWORD: 'synthetic-canary',
    },
  });
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout).toEqual(composeEnvTemplate());
  expect(result.stdout).toMatch(/^(?:TACTUS_[A-Z0-9_]+=\n)+$/);
});

test('the template CLI rejects overwrite flags without echoing arguments', () => {
  const result = spawnSync(
    process.execPath,
    [script, '--force', 'synthetic-canary'],
    {
      encoding: 'utf8',
      env: {},
    },
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('Usage: node scripts/compose-env.ts\n');
});
