import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FixedClock } from '@tactus/clock';
import { schema, tableKind } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  createSyntheticTables,
  seedSyntheticRows,
  syntheticSchema,
  SYNTHETIC_NOW,
  withNow,
} from '@tactus/test-db/fixtures';
import { expect, test, vi } from 'vitest';
import { runVerifyRestoreCli } from './verify-restore.ts';

const clock = new FixedClock(SYNTHETIC_NOW);
const password = canary('password');
const server = `postgresql://tactus_migrator:${password}@127.0.0.1:5432`;
const env = {
  SOURCE_DATABASE_URL: `${server}/source`,
  DATABASE_URL: `${server}/restored`,
  RESTORE_DRILL_TARGET: '127.0.0.1:5432/restored',
};

function setup() {
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  const connect = vi.fn((url: string) => Promise.reject(new Error(url)));
  return { env, clock, logger, logs, connect };
}

test.each([
  ['missing source', { SOURCE_DATABASE_URL: undefined }],
  ['missing destination', { DATABASE_URL: undefined }],
  ['missing target pin', { RESTORE_DRILL_TARGET: undefined }],
  ['different target pin', { RESTORE_DRILL_TARGET: '127.0.0.1:5432/other' }],
  [
    'same database with another password and implicit port',
    {
      SOURCE_DATABASE_URL:
        'postgres://tactus_migrator:other@127.0.0.1/restored',
    },
  ],
  [
    'foreign source',
    {
      SOURCE_DATABASE_URL: env.SOURCE_DATABASE_URL.replace(
        '127.0.0.1',
        'example.test',
      ),
    },
  ],
  [
    'foreign destination even if pinned',
    {
      DATABASE_URL: env.DATABASE_URL.replace('127.0.0.1', 'example.test'),
      RESTORE_DRILL_TARGET: 'example.test:5432/restored',
    },
  ],
  [
    'different server port',
    { SOURCE_DATABASE_URL: env.SOURCE_DATABASE_URL.replace(':5432', ':5433') },
  ],
  ['wrong role', { DATABASE_URL: env.DATABASE_URL.replace('migrator', 'app') }],
  ['ambient socket', { PGHOST: '/var/run/postgresql' }],
  [
    'encoded socket',
    { DATABASE_URL: env.DATABASE_URL.replace('127.0.0.1', '%2Ftmp') },
  ],
  [
    'query socket',
    { SOURCE_DATABASE_URL: env.SOURCE_DATABASE_URL + '?host=%2Ftmp' },
  ],
  [
    'connection override',
    { DATABASE_URL: env.DATABASE_URL + '?options=unsafe' },
  ],
  ['other pg parameter', { DATABASE_URL: env.DATABASE_URL + '?sslkey=key' }],
] as const)('rejects %s before connecting', async (_, changes) => {
  const deps = setup();
  const result = await runVerifyRestoreCli({
    ...deps,
    args: [],
    env: { ...env, ...changes },
  });
  expect(result).toBe(1);
  expect(deps.connect).not.toHaveBeenCalled();
  expect(deps.logs.records()).toMatchObject([
    { msg: 'invalid restore configuration' },
  ]);
  expectNoCanaries(deps.logs.text(), [password]);
});

test('never accepts credentials, sockets or extra arguments on the command line', async () => {
  const deps = setup();
  for (const args of [
    [env.DATABASE_URL],
    ['--host', '/tmp'],
    ['--schema-only', '--schema-only'],
  ]) {
    expect(await runVerifyRestoreCli({ ...deps, args })).toBe(1);
  }
  expect(deps.connect).not.toHaveBeenCalled();
  expectNoCanaries(deps.logs.text(), [password]);
});

test('omits connection errors even when they include a password and URL', async () => {
  const deps = setup();
  expect(await runVerifyRestoreCli({ ...deps, args: [] })).toBe(1);
  expect(deps.connect).toHaveBeenCalledExactlyOnceWith(env.SOURCE_DATABASE_URL);
  expect(deps.logs.records()).toMatchObject([
    { msg: 'restore connection failed' },
  ]);
  expectNoCanaries(deps.logs.text(), [password, ...Object.values(env)]);
});

dbTest(
  'CLI refuses empty org, skips tenants only without org and omits all counts with --schema-only',
  async ({ fileDb, freshDb, tactusTestDb }) => {
    const source = await fileDb.migrator();
    const restored = await freshDb.migrator();
    for (const client of [source, restored]) {
      await createSyntheticTables(client);
      await seedSyntheticRows(client);
    }

    const port = String(tactusTestDb.port);
    const secret = tactusTestDb.migrator.password;
    const endpoint = `127.0.0.1:${port}`;
    const url = `postgres://tactus_migrator:${encodeURIComponent(secret)}@${endpoint}`;
    const run = async (...args: string[]) => {
      const entry =
        process.env['TACTUS_TEST_COMPILED_CLI'] === '1'
          ? ['apps/api/dist/bin/verify-restore.js']
          : [
              '--conditions=@tactus/source',
              'apps/api/src/bin/verify-restore.ts',
            ];
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        [...entry, ...args],
        {
          cwd: new URL('../../../../', import.meta.url),
          env: {
            SOURCE_DATABASE_URL: `${url}/${fileDb.name}`,
            DATABASE_URL: `${url}/${freshDb.name}`,
            RESTORE_DRILL_TARGET: `${endpoint}/${freshDb.name}`,
          },
        },
      );
      expectNoCanaries(stdout + stderr, [url, secret]);
      expect(stderr).toBe('');
      return JSON.parse(stdout) as unknown;
    };

    const all = Object.values({ ...schema, ...syntheticSchema });
    const skipped = all.filter((table) => tableKind(table) === 'tenant').length;
    // These tenant rows are invisible without a matching global org ID.
    await expect(run()).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining(
        'restore org enumeration failed',
      ) as unknown,
      stderr: '',
    });
    // Exercise the pre-#30 case without touching the committed migrations.
    for (const client of [source, restored])
      await client.query('alter table org rename to legacy_root');
    expect(await run()).toMatchObject({
      msg: 'restore verified',
      tables: all.length - skipped,
      rows: 4,
      skipped,
    });
    await withNow(restored, () =>
      restored.query(
        'insert into synthetic_person (id, display_name) values ($1, $2)',
        ['01920000-0000-7000-8000-000000007f02', 'Synthetic Three'],
      ),
    );
    expect(await run('--schema-only')).toMatchObject({
      msg: 'restore verified',
      tables: 0,
      rows: 0,
      skipped: all.length,
    });
  },
);
