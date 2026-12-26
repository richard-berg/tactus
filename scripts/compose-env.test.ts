import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { composeEnvTemplate } from './compose-env.ts';

const script = fileURLToPath(new URL('./compose-env.ts', import.meta.url));

function source(file: string): string {
  return readFileSync(
    new URL(`../deploy/compose/${file}`, import.meta.url),
    'utf8',
  );
}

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

function fixture(cleanup: (fn: () => void) => void) {
  const cwd = mkdtempSync(join(tmpdir(), 'tactus-compose-'));
  cleanup(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  mkdirSync(join(cwd, 'deploy/compose'), { recursive: true });
  const target = join(cwd, 'deploy/compose/.env');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        TACTUS_AUTH_SECRET: 'synthetic-canary',
        TACTUS_SMTP_PASSWORD: 'synthetic-canary',
      },
    });
  return { run, target, values: () => parseEnv(readFileSync(target, 'utf8')) };
}

test('the CLI emits only empty assignments even when the caller supplies values', ({
  onTestFinished,
}) => {
  const { run, target } = fixture(onTestFinished);
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout).toEqual(composeEnvTemplate());
  expect(result.stdout).toMatch(/^(?:TACTUS_[A-Z0-9_]+=\n)+$/);
  expect(readFileSync(target, 'utf8').includes('synthetic-canary')).toBe(false);
  expect(statSync(target).mode & 0o777).toBe(0o600);
  expect(source('.env.example')).toEqual(composeEnvTemplate());
});

test('the generator refuses overwrites and rotates every credential only on explicit force', ({
  onTestFinished,
}) => {
  const { run, values } = fixture(onTestFinished);
  expect(run().status).toBe(0);
  const first = values();
  expect(run().status).toBe(1);
  expect(JSON.stringify(values()) === JSON.stringify(first)).toBe(true);
  const forced = run('--force');
  expect(forced.status).toBe(0);
  expect(forced.stdout).toEqual(composeEnvTemplate());
  const second = values();
  const formats: Record<string, RegExp> = {
    PG_ADMIN_PASSWORD: /^[\w-]{43}$/,
    APP_DB_PASSWORD: /^[\w-]{43}$/,
    MIGRATOR_DB_PASSWORD: /^[\w-]{43}$/,
    WORKER_DB_PASSWORD: /^[\w-]{43}$/,
    AUTH_SECRET: /^[\w-]{64}$/,
    SECRETS_KEY: /^[\w-]{43}$/,
    GARAGE_ADMIN_TOKEN: /^[0-9a-f]{64}$/,
    GARAGE_RPC_SECRET: /^[0-9a-f]{64}$/,
    S3_ACCESS_KEY_ID: /^GK[0-9a-f]{24}$/,
    S3_SECRET_ACCESS_KEY: /^[0-9a-f]{64}$/,
  };
  const seen = new Set<string>();
  for (const [suffix, pattern] of Object.entries(formats)) {
    for (const env of [first, second]) {
      const value = env['TACTUS_' + suffix] ?? '';
      expect(pattern.test(value), suffix).toBe(true);
      seen.add(value);
    }
  }
  expect(seen.size).toBe(Object.keys(formats).length * 2);
});

test('the CLI rejects extra overwrite arguments without echoing them', () => {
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
  expect(result.stderr).toBe('Usage: node scripts/compose-env.ts [--force]\n');
});
