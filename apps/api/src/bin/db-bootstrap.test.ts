import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { FixedClock, Temporal } from '@tactus/clock';
import {
  bootstrapDatabase,
  checkAuditCoverage,
  checkRlsCoverage,
  checkRolePosture,
  migrate,
  ROLES,
} from '@tactus/db';
import { createLogger, REDACTED, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type TestDbConfig } from '@tactus/test-db';
import { Client, escapeIdentifier } from 'pg';
import { describe, expect, test, vi } from 'vitest';
import { runDbBootstrap } from './db-bootstrap.ts';

const clock = () =>
  new FixedClock(Temporal.Instant.from('2026-11-01T00:00:00Z'));

function connectAs(
  config: TestDbConfig,
  role: 'superuser' | keyof typeof ROLES,
  database: string,
) {
  return new Client({
    host: config.host,
    port: config.port,
    ...config[role],
    database,
  }).connect();
}

// The DB package has no test-db dependency. Exercise its public export here on the
// harness cluster, using exactly the passwords other suites are logging in with.
const bootstrapTest = dbTest.extend(
  'target',
  async ({ tactusTestDb: config }, { onCleanup }) => {
    const database = `bootstrap_${randomBytes(8).toString('hex')}`;
    const admin = await connectAs(
      config,
      'superuser',
      config.superuser.database,
    );
    onCleanup(async () => {
      try {
        await admin.query(
          `DROP DATABASE IF EXISTS ${escapeIdentifier(database)} WITH (FORCE)`,
        );
      } finally {
        await admin.end();
      }
    });
    const passwords = {
      app: config.app.password,
      migrator: config.migrator.password,
      worker: config.worker.password,
    };
    async function ownership() {
      const { rows } = await admin.query<{ oid: number; owner: string }>(
        'select oid, datdba::regrole::text as owner from pg_database where datname = $1',
        [database],
      );
      return rows[0];
    }
    return { database, passwords, admin, ownership };
  },
);

const restrictedTest = bootstrapTest.extend(
  'restricted',
  async (
    { target: { admin, database }, tactusTestDb: config },
    { onCleanup },
  ) => {
    const name = escapeIdentifier(`${database}.Admin`);
    const client = await connectAs(
      config,
      'superuser',
      config.superuser.database,
    );
    onCleanup(async () => {
      try {
        await client.end();
      } finally {
        await admin.query(`DROP ROLE IF EXISTS ${name}`);
      }
    });
    await admin.query(
      `CREATE ROLE ${name} LOGIN CREATEROLE CREATEDB NOSUPERUSER`,
    );
    for (const role of Object.values(ROLES)) {
      await admin.query(
        `GRANT ${escapeIdentifier(role)} TO ${name} WITH ADMIN TRUE, SET FALSE, INHERIT FALSE`,
      );
    }
    // Both session_user and current_user are restricted, without sending a password in DDL.
    await client.query(`SET SESSION AUTHORIZATION ${name}`);
    async function grants() {
      const { rows } = await client.query<{
        grantor: number;
        admin_option: boolean;
        set_option: boolean;
        inherit_option: boolean;
      }>(
        `select grantor, admin_option, set_option, inherit_option from pg_auth_members
         where member = (select oid from pg_roles where rolname = current_user)
           and roleid = $1::regrole order by grantor`,
        [ROLES.migrator],
      );
      return rows;
    }
    return { client, name, grants };
  },
);

const indirectTest = restrictedTest.extend(
  'provisioner',
  async (
    { target: { admin, database }, restricted: { name } },
    { onCleanup },
  ) => {
    const provisioner = escapeIdentifier(`${database}_provisioner`);
    await admin.query(`CREATE ROLE ${provisioner}`);
    onCleanup(async () => {
      // A restored fixture grant still depends on its grantor at teardown.
      await admin.query(
        `REVOKE tactus_migrator FROM ${name} GRANTED BY ${provisioner}`,
      );
      await admin.query(`DROP ROLE ${provisioner}`);
    });
    await admin.query(`REVOKE tactus_migrator FROM ${name}`);
    await admin.query(
      `GRANT tactus_migrator TO ${provisioner} WITH ADMIN TRUE, SET FALSE, INHERIT FALSE`,
    );
    await admin.query(`GRANT ${provisioner} TO ${name} WITH INHERIT TRUE`);
    return provisioner;
  },
);

describe('bootstrapDatabase', () => {
  bootstrapTest(
    'creates a database owned by the migrator',
    async ({ target }) => {
      expect(await bootstrapDatabase(target.admin, target)).toEqual({
        createdDatabase: true,
      });
      expect(await target.ownership()).toMatchObject({ owner: ROLES.migrator });
    },
  );

  bootstrapTest(
    'a second call preserves the database and its owner',
    async ({ target }) => {
      await bootstrapDatabase(target.admin, target);
      const before = await target.ownership();
      expect(await bootstrapDatabase(target.admin, target)).toEqual({
        createdDatabase: false,
      });
      expect(await target.ownership()).toEqual(before);
    },
  );

  bootstrapTest(
    'repairs ownership without replacing an existing database',
    async ({ target }) => {
      await target.admin.query(
        `CREATE DATABASE ${escapeIdentifier(target.database)}`,
      );
      const before = await target.ownership();
      expect(before?.owner).not.toBe(ROLES.migrator);
      expect(await bootstrapDatabase(target.admin, target)).toEqual({
        createdDatabase: false,
      });
      expect(await target.ownership()).toEqual({
        oid: before?.oid,
        owner: ROLES.migrator,
      });
    },
  );

  restrictedTest(
    'a restricted admin creates the database and retains only its original ADMIN grant',
    async ({ target, restricted }) => {
      const before = await restricted.grants();
      expect(before).toMatchObject([
        { admin_option: true, set_option: false, inherit_option: false },
      ]);
      expect(await bootstrapDatabase(restricted.client, target)).toEqual({
        createdDatabase: true,
      });
      expect(await target.ownership()).toMatchObject({ owner: ROLES.migrator });
      expect(await restricted.grants()).toEqual(before);
      const { rows } = await target.admin.query(
        'select roleid from pg_auth_members where member = $1::regrole',
        [ROLES.migrator],
      );
      expect(rows).toEqual([]);
    },
  );

  restrictedTest(
    'failed CREATE still removes the temporary SET grant',
    async ({ target, restricted }) => {
      await target.admin.query(`ALTER ROLE ${restricted.name} NOCREATEDB`);
      const before = await restricted.grants();
      const query = vi.spyOn(restricted.client, 'query');
      await expect(
        bootstrapDatabase(restricted.client, target),
      ).rejects.toMatchObject({
        message: 'database bootstrap failed',
        code: '42501',
      });
      expect(query).toHaveBeenCalledWith(
        expect.stringMatching(/^GRANT .* WITH SET TRUE, INHERIT FALSE/),
      );
      expect(query).toHaveBeenCalledWith(
        expect.stringMatching(/^CREATE DATABASE /),
      );
      expect(await restricted.grants()).toEqual(before);
      expect(await target.ownership()).toBeUndefined();
    },
  );

  restrictedTest(
    'failed owner repair keeps the original owner and grants',
    async ({ target, restricted }) => {
      await target.admin.query(
        `CREATE DATABASE ${escapeIdentifier(target.database)}`,
      );
      const owner = await target.ownership();
      const before = await restricted.grants();
      await expect(
        bootstrapDatabase(restricted.client, target),
      ).rejects.toMatchObject({
        message: 'database bootstrap failed',
        code: '42501',
      });
      expect(await restricted.grants()).toEqual(before);
      expect(await target.ownership()).toEqual(owner);
    },
  );

  restrictedTest(
    'preserves existing SET access without making a temporary grant',
    async ({ target, restricted }) => {
      await target.admin.query(
        `GRANT tactus_migrator TO ${restricted.name} WITH SET TRUE`,
      );
      const before = await restricted.grants();
      const query = vi.spyOn(restricted.client, 'query');
      expect(await bootstrapDatabase(restricted.client, target)).toEqual({
        createdDatabase: true,
      });
      expect(query).not.toHaveBeenCalledWith(
        expect.stringMatching(/^(GRANT|REVOKE) /),
      );
      expect(await restricted.grants()).toEqual(before);
    },
  );

  for (const inherit of [true, false]) {
    restrictedTest(
      `restores a prior self-grant with SET FALSE and INHERIT ${String(inherit)}`,
      async ({ target, restricted }) => {
        await restricted.client.query(
          inherit
            ? 'GRANT tactus_migrator TO CURRENT_USER WITH SET FALSE, INHERIT TRUE'
            : 'GRANT tactus_migrator TO CURRENT_USER WITH SET FALSE, INHERIT FALSE',
        );
        const before = await restricted.grants();
        expect(before).toHaveLength(2);
        expect(await bootstrapDatabase(restricted.client, target)).toEqual({
          createdDatabase: true,
        });
        expect(await restricted.grants()).toEqual(before);
      },
    );
  }

  for (const result of [
    'success',
    'failure',
    'failure with a prior grant',
  ] as const) {
    indirectTest(
      `inherited ADMIN preserves every membership and effective SET after CREATE ${result}`,
      async ({ target, restricted, provisioner }) => {
        const { admin } = target;
        const { name, client } = restricted;
        if (result === 'failure with a prior grant') {
          await client.query(
            `GRANT tactus_migrator TO CURRENT_USER WITH SET FALSE, INHERIT TRUE GRANTED BY ${provisioner}`,
          );
        }
        if (result !== 'success')
          await admin.query(`ALTER ROLE ${name} NOCREATEDB`);
        async function snapshot() {
          const memberships = await client.query(
            'select * from pg_auth_members order by oid',
          );
          const access = await client.query<{ can_set: boolean }>(
            `select pg_has_role($1::regrole, 'SET') as can_set`,
            [ROLES.migrator],
          );
          return { rows: memberships.rows, canSet: access.rows[0]?.can_set };
        }
        const before = await snapshot();
        expect(before.canSet).toBe(false);
        const query = vi.spyOn(client, 'query');
        if (result === 'success') {
          expect(await bootstrapDatabase(client, target)).toEqual({
            createdDatabase: true,
          });
          expect(await target.ownership()).toMatchObject({
            owner: ROLES.migrator,
          });
        } else {
          await expect(bootstrapDatabase(client, target)).rejects.toMatchObject(
            {
              message: 'database bootstrap failed',
              code: '42501',
            },
          );
          expect(await target.ownership()).toBeUndefined();
        }
        expect(query).toHaveBeenCalledWith(
          expect.stringContaining(
            `WITH SET TRUE, INHERIT FALSE GRANTED BY ${provisioner}`,
          ),
        );
        expect(query).toHaveBeenCalledWith(
          expect.stringMatching(/^CREATE DATABASE /),
        );
        expect(await snapshot()).toEqual(before);
      },
    );
  }

  bootstrapTest(
    'migrate leaves all roles, RLS and audit coverage in good standing',
    async ({ target, tactusTestDb }) => {
      await bootstrapDatabase(target.admin, target);
      for (const role of ['migrator', 'app', 'worker'] as const) {
        const client = await connectAs(tactusTestDb, role, target.database);
        try {
          if (role === 'migrator') {
            await migrate(client, clock());
            expect(await checkRlsCoverage(client)).toEqual([]);
            expect(await checkAuditCoverage(client)).toEqual([]);
          }
          expect(await checkRolePosture(client, role)).toEqual([]);
        } finally {
          await client.end();
        }
      }
    },
  );
});

function loggedRun() {
  const logs = captureLogs();
  const logger = createLogger({
    clock: clock(),
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  return { logs, logger };
}

function syntheticUrls() {
  return {
    DATABASE_URL:
      'postgresql://admin:synthetic-admin@maintenance.test:5555/postgres',
    TACTUS_APP_DATABASE_URL:
      'postgresql://tactus_app:synthetic-app@roles.test/choir',
    TACTUS_MIGRATOR_DATABASE_URL:
      'postgresql://tactus_migrator:synthetic-migrator@roles.test:5432/choir',
    TACTUS_WORKER_DATABASE_URL:
      'postgresql://tactus_worker:synthetic-worker@roles.test/choir',
  };
}

function harnessUrls(config: TestDbConfig, database: string) {
  function url({ user, password }: TestDbConfig['app'], name: string) {
    // Encode even the first hex digit. Resetting to the encoded form would break login.
    const encoded = `%${password.charCodeAt(0).toString(16)}${password.slice(1)}`;
    return `postgresql://${user}:${encoded}@${config.host}:${String(config.port)}/${name}`;
  }
  return {
    DATABASE_URL: url(config.superuser, config.superuser.database),
    TACTUS_APP_DATABASE_URL: url(config.app, database),
    TACTUS_MIGRATOR_DATABASE_URL: url(config.migrator, database),
    TACTUS_WORKER_DATABASE_URL: url(config.worker, database),
  };
}

function expectClean(text: string, env: ReturnType<typeof syntheticUrls>) {
  for (const value of Object.values(env)) {
    const password = new URL(value).password;
    expectNoCanaries(text, [value, password, decodeURIComponent(password)]);
  }
  expect(text).not.toMatch(/postgres(ql)?:\/\//i);
}

describe('runDbBootstrap', () => {
  const mismatch = 'database, host and port must match TACTUS_APP_DATABASE_URL';
  test.each([
    ['DATABASE_URL', undefined, 'required'],
    ['TACTUS_APP_DATABASE_URL', undefined, 'required'],
    ['TACTUS_MIGRATOR_DATABASE_URL', undefined, 'required'],
    ['TACTUS_WORKER_DATABASE_URL', undefined, 'required'],
    [
      'DATABASE_URL',
      'bad-url',
      'must be a PostgreSQL URL with a host and valid port',
    ],
    [
      'TACTUS_APP_DATABASE_URL',
      'postgres://other:synthetic@roles.test/choir',
      'user must match the role',
    ],
    [
      'TACTUS_WORKER_DATABASE_URL',
      'postgres://tactus_worker:synthetic@roles.test/other',
      mismatch,
    ],
    [
      'TACTUS_MIGRATOR_DATABASE_URL',
      'postgres://tactus_migrator:synthetic@another.test/choir',
      mismatch,
    ],
    [
      'TACTUS_WORKER_DATABASE_URL',
      'postgres://tactus_worker:synthetic@roles.test:5555/choir',
      mismatch,
    ],
    [
      'TACTUS_WORKER_DATABASE_URL',
      'postgres://tactus_worker:synthetic@roles.test/choir?host=another.test',
      'connection identity and target must not be set in the query',
    ],
    [
      'TACTUS_APP_DATABASE_URL',
      'postgres://tactus_app@roles.test/choir',
      'password must be non-empty printable ASCII',
    ],
    [
      'TACTUS_APP_DATABASE_URL',
      'postgres://tactus_app:synthetic%00@roles.test/choir',
      'password must be non-empty printable ASCII',
    ],
    [
      'TACTUS_APP_DATABASE_URL',
      'postgres://tactus_app:synthetic%FF@roles.test/choir',
      'invalid URL encoding',
    ],
    [
      'TACTUS_APP_DATABASE_URL',
      'postgres://tactus_app:synthetic@roles.test/Bad-Name',
      'invalid database name',
    ],
  ] as const)(
    'rejects invalid %s before connecting (case %#)',
    async (variable, value, rule) => {
      const env = { ...syntheticUrls(), [variable]: value };
      const { logs, logger } = loggedRun();
      const connect = vi
        .fn<(url: string) => Promise<Client>>()
        .mockRejectedValue(new Error('unexpected connection'));
      expect(await runDbBootstrap({ env, logger, connect })).toBe(1);
      expect(connect).not.toHaveBeenCalled();
      expect(logs.records()).toMatchObject([
        { variable, rule, msg: 'invalid database configuration' },
      ]);
      expect(logs.text()).not.toMatch(
        /synthetic|postgres(ql)?:\/\/|\.test|choir|Bad-Name|bad-url|other/,
      );
    },
  );

  test('accepts a separate maintenance endpoint and default role port, scrubs driver errors', async () => {
    const env = syntheticUrls();
    const { logs, logger } = loggedRun();
    const detail = canary('detail');
    const connect = vi.fn<(url: string) => Promise<Client>>().mockRejectedValue(
      Object.assign(new Error(env.DATABASE_URL), {
        severity: 'ERROR',
        code: '28P01',
        detail,
        hint: env.TACTUS_WORKER_DATABASE_URL,
      }),
    );
    expect(await runDbBootstrap({ env, logger, connect })).toBe(1);
    expect(connect).toHaveBeenCalledExactlyOnceWith(env.DATABASE_URL);
    expect(logs.records()).toMatchObject([
      { code: '28P01', msg: 'database bootstrap failed' },
    ]);
    expectClean(logs.text(), env);
    expectNoCanaries(logs.text(), [detail]);
  });

  bootstrapTest(
    'decodes passwords, checks every role, and closes all four clients before success',
    async ({ tactusTestDb, target }) => {
      const env = harnessUrls(tactusTestDb, target.database);
      const { logs, logger } = loggedRun();
      const closed: string[] = [];
      const connect = async (connectionString: string) => {
        const client = await new Client({ connectionString }).connect();
        client.once('end', () => closed.push(connectionString));
        return client;
      };
      expect(await runDbBootstrap({ env, logger, connect })).toBe(0);
      expect(closed).toEqual(Object.values(env));
      expect(logs.records()).toMatchObject([
        {
          database: target.database,
          createdDatabase: true,
          msg: 'database bootstrapped',
        },
      ]);
      expectClean(logs.text(), env);
    },
  );

  bootstrapTest(
    'success redacts the database name when it is also the admin password',
    async ({ tactusTestDb, target }) => {
      const env = harnessUrls(tactusTestDb, target.database);
      const { logs, logger } = loggedRun();
      const url = new URL(env.DATABASE_URL);
      // Exercise the decoded overlap without changing shared harness credentials.
      url.password = `%62${target.database.slice(1)}`;
      env.DATABASE_URL = url.href;
      expect(decodeURIComponent(url.password)).toBe(target.database);
      const connect = (connectionString: string) =>
        connectionString === env.DATABASE_URL
          ? connectAs(
              tactusTestDb,
              'superuser',
              tactusTestDb.superuser.database,
            )
          : new Client({ connectionString }).connect();
      expect(await runDbBootstrap({ env, logger, connect })).toBe(0);
      expect(logs.records()).toMatchObject([
        {
          database: REDACTED,
          createdDatabase: true,
          msg: 'database bootstrapped',
        },
      ]);
      expectClean(logs.text(), env);
    },
  );

  bootstrapTest(
    'a failed worker posture check names the role and closes its connection',
    async ({ tactusTestDb, target }) => {
      const env = harnessUrls(tactusTestDb, target.database);
      const { logs, logger } = loggedRun();
      const ended = vi.fn();
      const connect = async (connectionString: string) => {
        if (connectionString !== env.TACTUS_WORKER_DATABASE_URL) {
          return new Client({ connectionString }).connect();
        }
        const client = await connectAs(tactusTestDb, 'app', target.database);
        client.once('end', ended);
        return client;
      };
      expect(await runDbBootstrap({ env, logger, connect })).toBe(1);
      expect(ended).toHaveBeenCalledOnce();
      expect(logs.records()).toMatchObject([
        {
          role: 'worker',
          problems: ['connected as tactus_app; expected tactus_worker'],
          msg: 'role posture check failed',
        },
      ]);
      expectClean(logs.text(), env);
    },
  );

  for (const scheme of ['postgres', 'https']) {
    bootstrapTest(
      `redacts a ${scheme} URL and its credential in a catalog name reported by the posture check`,
      async ({ tactusTestDb, target }) => {
        const env = harnessUrls(tactusTestDb, target.database);
        const { logs, logger } = loggedRun();
        const credential = canary('role');
        const url = `${scheme}://u:${credential}@host.test`;
        const name = escapeIdentifier(url);
        await target.admin.query(`CREATE ROLE ${name}`);
        try {
          const connect = async (connectionString: string) => {
            if (connectionString !== env.TACTUS_APP_DATABASE_URL) {
              return new Client({ connectionString }).connect();
            }
            const other = await connectAs(
              tactusTestDb,
              'superuser',
              target.database,
            );
            try {
              await other.query(`SET SESSION AUTHORIZATION ${name}`);
              return other;
            } catch (error) {
              await other.end();
              throw error;
            }
          };
          expect(await runDbBootstrap({ env, logger, connect })).toBe(1);
          expect(logs.records()).toMatchObject([
            {
              role: 'app',
              problems: [REDACTED],
              msg: 'role posture check failed',
            },
          ]);
          expectClean(logs.text(), env);
          expectNoCanaries(logs.text(), [url, credential]);
        } finally {
          await target.admin.query(`DROP ROLE ${name}`);
        }
      },
    );
  }

  bootstrapTest(
    'closes the admin on bootstrap failure and omits even an ordinary error message',
    async ({ tactusTestDb, target }) => {
      const env = harnessUrls(tactusTestDb, target.database);
      const { logs, logger } = loggedRun();
      const ended = vi.fn();
      const connect = async (connectionString: string) => {
        const client = await new Client({ connectionString }).connect();
        client.once('end', ended);
        vi.spyOn(client, 'query').mockImplementationOnce(() => {
          throw new Error(connectionString);
        });
        return client;
      };
      expect(await runDbBootstrap({ env, logger, connect })).toBe(1);
      expect(ended).toHaveBeenCalledOnce();
      expect(logs.records()).toMatchObject([
        { variable: 'DATABASE_URL', msg: 'database bootstrap failed' },
      ]);
      expectClean(logs.text(), env);
    },
  );
});

bootstrapTest(
  'the CLI creates the database once and reports a clean second run',
  async ({ tactusTestDb, target }) => {
    const env = harnessUrls(tactusTestDb, target.database);
    // Source checkouts need no build. Use the actual image argument when verifying the build.
    const args =
      process.env['TACTUS_TEST_COMPILED_CLI'] === '1'
        ? ['apps/api/dist/bin/db-bootstrap.js']
        : ['--conditions=@tactus/source', 'apps/api/src/bin/db-bootstrap.ts'];
    for (const createdDatabase of [true, false]) {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        args,
        {
          cwd: new URL('../../../../', import.meta.url),
          env,
        },
      );
      expectClean(stdout + stderr, env);
      expect(stderr).toBe('');
      const record: unknown = JSON.parse(stdout);
      expect(record).toMatchObject({
        msg: 'database bootstrapped',
        database: target.database,
        createdDatabase,
      });
      expect(await target.ownership()).toMatchObject({ owner: ROLES.migrator });
    }
  },
);
