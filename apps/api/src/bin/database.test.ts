import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { Client } from 'pg';
import { expect, test } from 'vitest';
import { parseSettings } from '../run-worker.ts';
import { readDatabaseUrl } from './database.ts';

const marker = canary('synthetic-db-password');
const url = (role: string) =>
  'postgresql://' +
  role +
  ':' +
  encodeURIComponent(marker) +
  '@db.example.test:5432/tactus?sslmode=verify-full';

for (const stage of ['staging', 'production']) {
  const env = {
    TACTUS_ENV: stage,
    DATABASE_URL: url('tactus_app'),
    DATABASE_URL_WORKER: url('tactus_worker'),
  };
  test(
    stage + ' checks both worker roles and database names without logging URLs',
    () => {
      const parse = (changes: NodeJS.ProcessEnv) =>
        parseSettings({ args: [], env: { ...env, ...changes } });
      expect(parse({})).toMatchObject({
        appUrl: env.DATABASE_URL,
        queueUrl: env.DATABASE_URL_WORKER,
      });
      for (const changes of [
        { DATABASE_URL: env.DATABASE_URL_WORKER },
        { DATABASE_URL_WORKER: env.DATABASE_URL },
        { DATABASE_URL: env.DATABASE_URL.replace('/tactus?', '/other?') },
        {
          DATABASE_URL_WORKER: env.DATABASE_URL_WORKER.replace(
            'verify-full',
            'disable',
          ),
        },
        { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
        { TACTUS_ENV: 'unexpected' },
      ]) {
        const result = parse(changes);
        expect(result).toEqual({
          problem: 'invalid hosted worker database configuration',
        });
        expectNoCanaries(JSON.stringify(result), [marker]);
      }
    },
  );

  test(
    stage + ' applies the same transport restrictions to owner and role URLs',
    () => {
      for (const role of [undefined, 'app', 'worker', 'migrator'] as const) {
        const value = url(
          role === undefined ? 'synthetic_owner' : 'tactus_' + role,
        );
        const read = (connectionString: string) =>
          readDatabaseUrl(
            { ...env, DATABASE_URL: connectionString },
            'DATABASE_URL',
            role,
          );
        expect(read(value)).toMatchObject({ connectionString: value });
        // Use the actual driver parser without connecting or loading certificates.
        const client = new Client({ connectionString: value });
        expect(client).toMatchObject({
          host: 'db.example.test',
          database: 'tactus',
        });
        expect(client).toHaveProperty('ssl', {});
        for (const invalid of [
          value.replace('?sslmode=verify-full', ''),
          value.replace('verify-full', 'require'),
          value.replace('verify-full', 'verify-ca'),
          value.replace('db.example.test', '%2Ftmp'),
          value.replace('db.example.test', '192.0.2.1'),
          value.replace('db.example.test', '127.1'),
          value.replace('db.example.test', '0x7f000001'),
          value.replace('db.example.test', '[2001:db8::1]'),
          value.replace(encodeURIComponent(marker), ''),
          value + '&sslmode=disable',
          value + '&sslrootcert=untrusted',
          value + '&host=other.example.test',
          value + '&user=synthetic_owner',
        ]) {
          const error = read(invalid);
          expect(error).toHaveProperty('rule');
          expectNoCanaries(JSON.stringify(error), [marker]);
        }
      }
    },
  );
}
