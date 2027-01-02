import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FixedClock } from '@tactus/clock';
import { createLogger, REDACTED, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type TestDbConfig } from '@tactus/test-db';
import {
  createTables,
  syntheticSchema,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { startCluster } from '@tactus/test-db/stack';
import { Client, escapeIdentifier, escapeLiteral } from 'pg';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { runMigrate } from './migrate.ts';
import { readMigrationJournal } from './migration-journal.ts';

const clock = new FixedClock(SYNTHETIC_NOW);

function migratorUrl(config: TestDbConfig, database: string) {
  const { user, password } = config.migrator;
  return `postgresql://${user}:${encodeURIComponent(password)}@${config.host}:${String(config.port)}/${database}`;
}

function expectClean(output: string, url: string) {
  const { password } = new URL(url);
  expect(output).not.toMatch(/postgres(?:ql)?:\/\//i);
  expectNoCanaries(output, [url, password, decodeURIComponent(password)]);
}

function loggedRun() {
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  const ended = vi.fn();
  const connect = vi.fn(async (connectionString: string) => {
    const client = await new Client({ connectionString }).connect();
    client.once('end', ended);
    return client;
  });
  return { clock, logger, connect, logs, ended };
}

async function run(url: string, status: 0 | 1) {
  const deps = loggedRun();
  const result = await runMigrate({ ...deps, env: { DATABASE_URL: url } });
  expectClean(deps.logs.text(), url);
  expect(result).toBe(status);
  expect(deps.connect).toHaveBeenCalledExactlyOnceWith(url);
  expect(deps.ended).toHaveBeenCalledOnce();
  return deps.logs.records();
}

test('requires DATABASE_URL before connecting', async () => {
  const deps = loggedRun();
  expect(await runMigrate({ ...deps, env: {} })).toBe(1);
  expect(deps.connect).not.toHaveBeenCalled();
  expect(deps.logs.records()).toMatchObject([
    { level: 'error', msg: 'DATABASE_URL is required' },
  ]);
});

test('rejects a query parameter overriding the migration target', async () => {
  const deps = loggedRun();
  const url =
    'postgres://tactus_migrator:synthetic@host.test/choir?host=other.test';
  expect(await runMigrate({ ...deps, env: { DATABASE_URL: url } })).toBe(1);
  expect(deps.connect).not.toHaveBeenCalled();
  expectClean(deps.logs.text(), url);
});

test('does not log connection errors that include the URL or password', async () => {
  const deps = loggedRun();
  const password = canary('password');
  const url = `postgresql://tactus_migrator:${password}@host.test/choir`;
  deps.connect.mockRejectedValueOnce(new Error(url));
  expect(await runMigrate({ ...deps, env: { DATABASE_URL: url } })).toBe(1);
  expectClean(deps.logs.text(), url);
  expect(deps.logs.records()).toMatchObject([
    { level: 'error', phase: 'connect', msg: 'database migration failed' },
  ]);
});

// Role changes affect a whole cluster. Never make them on Vitest's shared one.
describe('migrating an empty database', { concurrent: false }, () => {
  let admin: Client;
  let target: Client;
  let url: string;

  beforeAll(async () => {
    const { config, stop } = await startCluster();
    try {
      admin = await new Client({
        host: config.host,
        port: config.port,
        ...config.superuser,
      }).connect();
      url = migratorUrl(config, 'migration_test');
    } catch (error) {
      await stop();
      throw error;
    }
    return async () => {
      try {
        await admin.end();
      } finally {
        await stop();
      }
    };
  }, 120_000);

  beforeEach(async () => {
    await admin.query('create database migration_test owner tactus_migrator');
    target = await new Client({ connectionString: url }).connect();
    return async () => {
      await target.end();
      await admin.query('drop database migration_test with (force)');
    };
  });

  test('applies pending migrations once and logs only newly applied counts', async () => {
    const first = await run(url, 0);
    const journal = () =>
      target.query(
        'select id, hash from drizzle.__drizzle_migrations order by id',
      );
    const { rows } = await journal();
    expect(rows.length).toBeGreaterThan(0);
    const evidence = await readMigrationJournal(target);
    expect(evidence.application).toHaveLength(rows.length);
    expect(evidence.worker.length).toBeGreaterThan(0);
    expect([...evidence.application, ...evidence.worker]).toEqual(
      Array.from(
        { length: rows.length + evidence.worker.length },
        () => expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as unknown,
      ),
    );
    await expect(readMigrationJournal(admin)).rejects.toThrow(
      'Unexpected migration journal role.',
    );
    expect(first).toMatchObject([
      {
        msg: 'migrations applied',
        applied: rows.length,
        durationMs: expect.any(Number) as number,
      },
    ]);
    expect(await run(url, 0)).toMatchObject([
      { msg: 'migrations applied', applied: 0 },
    ]);
    expect((await journal()).rows).toEqual(rows);
    expect(await readMigrationJournal(target)).toEqual(evidence);
  });

  for (const [damage, repair, problem] of [
    [
      'grant pg_read_all_data to tactus_migrator',
      'revoke pg_read_all_data from tactus_migrator',
      'tactus_migrator is a member of pg_read_all_data',
    ],
    [
      'alter role tactus_migrator createdb',
      'alter role tactus_migrator nocreatedb',
      'tactus_migrator has CREATEDB',
    ],
  ] as const) {
    test(`stops before any migration if ${problem}`, async () => {
      await admin.query(damage);
      try {
        expect(await run(url, 1)).toMatchObject([
          { msg: 'migrator posture check failed', problems: [problem] },
        ]);
        const { rows } = await target.query(
          "select nspname from pg_namespace where nspname in ('drizzle', 'graphile_worker')",
        );
        expect(rows).toEqual([]);
      } finally {
        await admin.query(repair);
      }
    });
  }

  test('reports a failed migration without its SQL or driver details', async () => {
    // Make an application migration fail inside its transaction.
    await target.query('create table person ()');
    const records = await run(url, 1);
    expect(JSON.stringify(records)).not.toMatch(
      /person|already exists|failed query/i,
    );
    expect(records).toMatchObject([
      { phase: 'migrate', msg: 'database migration failed' },
    ]);
    expect(
      (await target.query('select * from drizzle.__drizzle_migrations')).rows,
    ).toEqual([]);
  });

  test('a coverage failure stops deployment after pending migrations commit', async () => {
    await target.query('create table synthetic_unaudited ()');
    const records = await run(url, 1);
    expect(records).toMatchObject([
      {
        msg: 'post-migration coverage check failed',
        check: 'audit',
        problems: [
          expect.stringContaining(
            'synthetic_unaudited: trigger audit is missing',
          ) as unknown,
          expect.stringContaining(
            'synthetic_unaudited: trigger audit_no_truncate is missing',
          ) as unknown,
        ],
      },
    ]);
    // A second connection sees the committed journal despite the failure.
    const { rows } = await target.query(
      'select 1 from drizzle.__drizzle_migrations limit 1',
    );
    expect(rows).toHaveLength(1);
  });
});

for (const [check, damage, problem] of [
  [
    'rls',
    'alter table synthetic_parent no force row level security',
    'synthetic_parent: row-level security is not forced',
  ],
  [
    'audit',
    'drop trigger audit on synthetic_parent',
    'synthetic_parent: trigger audit is missing',
  ],
] as const) {
  dbTest(
    `checks ${check} coverage even with no pending migrations`,
    async ({ tactusTestDb, freshDb }) => {
      const client = await freshDb.migrator();
      await createTables(client, syntheticSchema);
      await client.query(damage);
      const records = await run(migratorUrl(tactusTestDb, freshDb.name), 1);
      expect(records).toMatchObject([
        {
          msg: 'post-migration coverage check failed',
          check,
          problems: [expect.stringContaining(problem) as unknown],
        },
      ]);
    },
  );
}

dbTest(
  'omits policy literals, credentials and URLs in catalog diagnostics',
  async ({ freshDb }) => {
    const client = await freshDb.migrator();
    await createTables(client, syntheticSchema);
    const value = canary('policy');
    const secret = canary('url');
    const password = canary('password');
    const encoded = `%74${password.slice(1)}`;
    const url = `postgres://tactus_migrator:${encoded}@host.test/choir`;
    await client.query(
      `alter policy tenant_isolation on synthetic_parent using (label = ${escapeLiteral(value)})`,
    );
    for (const name of [`https://u:${secret}@host.test`, password, encoded]) {
      await client.query(
        `create policy ${escapeIdentifier(name)} on synthetic_parent using (false)`,
      );
    }
    const deps = loggedRun();
    deps.connect.mockResolvedValueOnce(client);
    expect(await runMigrate({ ...deps, env: { DATABASE_URL: url } })).toBe(1);
    expectClean(deps.logs.text(), url);
    const records = deps.logs.records();
    expectNoCanaries(records, [secret, value]);
    expect(records).toMatchObject([
      {
        check: 'rls',
        problems: [
          expect.stringContaining(
            'synthetic_parent: policy tenant_isolation',
          ) as unknown,
          REDACTED,
          REDACTED,
          REDACTED,
        ],
      },
    ]);
  },
);

function executeCli(env: NodeJS.ProcessEnv) {
  const args =
    process.env['TACTUS_TEST_COMPILED_CLI'] === '1'
      ? ['apps/api/dist/bin/migrate.js']
      : ['--conditions=@tactus/source', 'apps/api/src/bin/migrate.ts'];
  return promisify(execFile)(process.execPath, args, {
    cwd: new URL('../../../../', import.meta.url),
    env,
  });
}

test('the CLI exits 1 when DATABASE_URL is missing', async () => {
  await expect(executeCli({})).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining('DATABASE_URL is required') as unknown,
    stderr: '',
  });
});

dbTest(
  'the image entrypoint runs from the workspace root with only DATABASE_URL',
  async ({ tactusTestDb, freshDb }) => {
    const url = migratorUrl(tactusTestDb, freshDb.name);
    const { stdout, stderr } = await executeCli({ DATABASE_URL: url });
    expectClean(stdout + stderr, url);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout) as unknown).toMatchObject({
      msg: 'migrations applied',
      applied: 0,
    });
  },
);
