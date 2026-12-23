import { randomBytes } from 'node:crypto';
import { bootstrapRoles, checkRolePosture, ROLES } from '@tactus/db';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { escapeIdentifier, escapeLiteral, type Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  connect,
  SHARED_DATABASE,
  type Credentials,
  type TestDbConfig,
} from './config.ts';
import { startPostgres } from './global-setup.ts';
import { dbTest } from './index.ts';

const randomSecret = () => randomBytes(18).toString('hex');
// Synthetic, fixed, and hostile to naive quoting: both quote kinds, a backslash, and dollar quotes.
const AWKWARD_PASSWORD = `it's a "quoted" \\ back$$slash $$ password`;
const INVALID_PASSWORD = '28P01';

interface RoleRow {
  rolname: string;
  rolcanlogin: boolean;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
  member_of: string[];
}

const expectedRole = (rolname: string): RoleRow => ({
  rolname,
  rolcanlogin: true,
  rolsuper: false,
  rolbypassrls: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolreplication: false,
  member_of: [],
});

async function roles(admin: Client): Promise<RoleRow[]> {
  const { rows } = await admin.query<RoleRow>(
    `select r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreatedb,
       r.rolcreaterole, r.rolreplication,
       array(select m.roleid::regrole::text from pg_auth_members m where m.member = r.oid) as member_of
     from pg_roles r where r.rolname = any($1) order by r.rolname`,
    [[ROLES.app, ROLES.migrator, ROLES.worker]],
  );
  return rows;
}

// Its own cluster, so these tests can create and damage the real roles without racing other files.
describe('bootstrapRoles()', () => {
  let container: StartedPostgreSqlContainer;
  let config: TestDbConfig;
  let admin: Client;

  beforeAll(async () => {
    container = await startPostgres();
    config = {
      host: container.getHost(),
      port: container.getPort(),
      superuser: {
        user: container.getUsername(),
        password: container.getPassword(),
        database: container.getDatabase(),
      },
      app: { user: ROLES.app, password: '' },
      migrator: { user: ROLES.migrator, password: '' },
      worker: { user: ROLES.worker, password: '' },
    };
    admin = await connect(config, config.superuser, config.superuser.database);
  }, 120_000);

  afterAll(async () => {
    await admin.end();
    await container.stop();
  });

  /** Logs in with `credentials`, then runs `fn` and disconnects. */
  async function as<T>(
    credentials: Credentials,
    fn: (client: Client) => Promise<T>,
  ): Promise<T> {
    const client = await connect(
      config,
      credentials,
      config.superuser.database,
    );
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  test('creates the three roles with exactly the attributes; a second run changes nothing', async () => {
    expect(await roles(admin)).toEqual([]);
    const passwords = {
      app: AWKWARD_PASSWORD,
      migrator: randomSecret(),
      worker: randomSecret(),
    };
    await bootstrapRoles(admin, passwords);
    const created = await roles(admin);
    expect(created).toEqual([
      expectedRole(ROLES.app),
      expectedRole(ROLES.migrator),
      expectedRole(ROLES.worker),
    ]);
    const { rows: oids } = await admin.query<{ oid: number }>(
      'select oid from pg_roles where rolname = any($1) order by rolname',
      [[ROLES.app, ROLES.migrator, ROLES.worker]],
    );

    await bootstrapRoles(admin, passwords);
    expect(await roles(admin)).toEqual(created);
    expect(
      (
        await admin.query(
          'select oid from pg_roles where rolname = any($1) order by rolname',
          [[ROLES.app, ROLES.migrator, ROLES.worker]],
        )
      ).rows,
    ).toEqual(oids);

    for (const key of ['app', 'migrator', 'worker'] as const) {
      const credentials = { user: ROLES[key], password: passwords[key] };
      expect(
        await as(credentials, (client) => checkRolePosture(client, key)),
      ).toEqual([]);
    }
  });

  test('corrects wrong attributes and resets the passwords', async () => {
    const old = {
      app: randomSecret(),
      migrator: randomSecret(),
      worker: randomSecret(),
    };
    await bootstrapRoles(admin, old);
    for (const role of Object.values(ROLES)) {
      await admin.query(
        `alter role ${escapeIdentifier(role)} createdb bypassrls`,
      );
    }
    expect((await roles(admin)).map((r) => r.rolbypassrls)).toEqual([
      true,
      true,
      true,
    ]);

    const passwords = {
      app: randomSecret(),
      migrator: AWKWARD_PASSWORD,
      worker: randomSecret(),
    };
    await bootstrapRoles(admin, passwords);
    expect(await roles(admin)).toEqual([
      expectedRole(ROLES.app),
      expectedRole(ROLES.migrator),
      expectedRole(ROLES.worker),
    ]);
    for (const key of ['app', 'migrator', 'worker'] as const) {
      const user = ROLES[key];
      expect(
        await as({ user, password: passwords[key] }, async (client) => {
          const { rows } = await client.query<{ user: string }>(
            'select current_user as user',
          );
          return rows[0]?.user;
        }),
      ).toBe(user);
      await expect(
        as({ user, password: old[key] }, () => Promise.resolve()),
      ).rejects.toMatchObject({ code: INVALID_PASSWORD });
    }
  });

  // #156: the queue's role, drifted by hand.
  test('corrects a drifted tactus_worker, and reports each drift', async () => {
    const passwords = {
      app: randomSecret(),
      migrator: randomSecret(),
      worker: randomSecret(),
    };
    await bootstrapRoles(admin, passwords);
    const credentials = { user: ROLES.worker, password: passwords.worker };
    const posture = () =>
      as(credentials, (client) => checkRolePosture(client, 'worker'));
    expect(await posture()).toEqual([]);

    await admin.query(`alter role ${ROLES.worker} createdb`);
    expect(await posture()).toEqual([`${ROLES.worker} has CREATEDB`]);
    await bootstrapRoles(admin, passwords);
    expect(await posture()).toEqual([]);

    await admin.query(`grant pg_read_all_data to ${ROLES.worker}`);
    expect(await posture()).toEqual([
      `${ROLES.worker} is a member of pg_read_all_data`,
    ]);
    await bootstrapRoles(admin, passwords);
    expect(await posture()).toEqual([]);

    await admin.query('create table owned_by_worker (id uuid)');
    await admin.query(`alter table owned_by_worker owner to ${ROLES.worker}`);
    try {
      expect(await posture()).toEqual([
        `${ROLES.worker} owns table owned_by_worker`,
      ]);
    } finally {
      await admin.query('drop table owned_by_worker');
    }
  });

  test('rejects an empty or non-ASCII password without touching the roles or echoing it', async () => {
    await bootstrapRoles(admin, {
      app: randomSecret(),
      migrator: randomSecret(),
      worker: randomSecret(),
    });
    const before = await roles(admin);
    for (const bad of ['', 'pässwörd-synthetic']) {
      const error: unknown = await bootstrapRoles(admin, {
        app: randomSecret(),
        migrator: bad,
        worker: randomSecret(),
      }).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({
        message:
          'bootstrapRoles(): each password must be non-empty printable ASCII',
        role: 'migrator',
      });
    }
    expect(await roles(admin)).toEqual(before);
  });

  test('never sends a cleartext password to Postgres, only its SCRAM verifier', async () => {
    const passwords = {
      app: AWKWARD_PASSWORD,
      migrator: randomSecret(),
      worker: randomSecret(),
    };
    const query = vi.spyOn(admin, 'query');
    try {
      await bootstrapRoles(admin, passwords);
      const calls = query.mock.calls as unknown as [unknown, unknown?][];
      const sent = calls
        .flatMap(([text, params]) => [
          typeof text === 'string' ? text : JSON.stringify(text),
          ...(Array.isArray(params)
            ? (params as unknown[]).flat(Infinity)
            : []
          ).filter((p): p is string => typeof p === 'string'),
        ])
        .join('\n');
      expect(sent).toMatch(/SCRAM-SHA-256\$4096:/);
      for (const password of Object.values(passwords)) {
        expect(sent).not.toContain(password);
        expect(sent).not.toContain(escapeLiteral(password));
      }
    } finally {
      query.mockRestore();
    }
    const { rows } = await admin.query<{ verifier: string }>(
      `select rolpassword as verifier from pg_authid where rolname = any($1)`,
      [[ROLES.app, ROLES.migrator, ROLES.worker]],
    );
    for (const { verifier } of rows) {
      expect(verifier).toMatch(/^SCRAM-SHA-256\$4096:[^$]+\$[^:]+:.+$/);
    }
    // The verifiers work: both roles log in with their passwords.
    for (const key of ['app', 'migrator', 'worker'] as const) {
      await as({ user: ROLES[key], password: passwords[key] }, () =>
        Promise.resolve(),
      );
    }
  });
});

dbTest(
  'checkRolePosture() passes the bootstrapped roles',
  async ({ db, freshDb }) => {
    expect(await checkRolePosture(db, 'app')).toEqual([]);
    expect(
      await checkRolePosture(await freshDb.migrator(), 'migrator'),
    ).toEqual([]);
    expect(await checkRolePosture(await freshDb.worker(), 'worker')).toEqual(
      [],
    );
  },
);

describe('checkRolePosture() reports', () => {
  /**
   * A login role made by the harness superuser with `attributes`, and a connection as it to the
   * shared test database. Both are cleaned up after the test.
   */
  async function throwaway(
    config: TestDbConfig,
    onCleanup: (fn: () => Promise<void>) => void,
    attributes: string,
  ) {
    const name = `throwaway_${randomBytes(6).toString('hex')}`;
    const credentials = { user: name, password: randomSecret() };
    const admin = await connect(config, config.superuser, SHARED_DATABASE);
    const clients: Client[] = [];
    onCleanup(async () => {
      try {
        await Promise.allSettled(clients.map((client) => client.end()));
        await admin.query(`drop role ${escapeIdentifier(name)}`);
      } finally {
        await admin.end();
      }
    });
    await admin.query(
      `create role ${escapeIdentifier(name)} login ${attributes} password ${escapeLiteral(credentials.password)}`,
    );
    const client = await connect(config, credentials, SHARED_DATABASE);
    clients.push(client);
    return { name, credentials, admin, client };
  }

  const wrongUser = (name: string, role: keyof typeof ROLES = 'app') =>
    `connected as ${name}; expected ${ROLES[role]}`;

  dbTest('the wrong current_user', async ({ tactusTestDb, onTestFinished }) => {
    const { name, client } = await throwaway(tactusTestDb, onTestFinished, '');
    expect(await checkRolePosture(client, 'app')).toEqual([wrongUser(name)]);
    expect(await checkRolePosture(client, 'migrator')).toEqual([
      wrongUser(name, 'migrator'),
    ]);
  });

  for (const [attribute, problem] of [
    ['superuser', 'is a superuser'],
    ['bypassrls', 'has BYPASSRLS'],
    ['createrole', 'has CREATEROLE'],
    ['createdb', 'has CREATEDB'],
    ['replication', 'has REPLICATION'],
  ] as const) {
    dbTest(
      attribute.toUpperCase(),
      async ({ tactusTestDb, onTestFinished }) => {
        const { name, client } = await throwaway(
          tactusTestDb,
          onTestFinished,
          attribute,
        );
        for (const role of ['app', 'migrator'] as const) {
          expect(await checkRolePosture(client, role)).toEqual([
            wrongUser(name, role),
            `${name} ${problem}`,
          ]);
        }
      },
    );
  }

  dbTest(
    'membership in another role',
    async ({ tactusTestDb, onTestFinished }) => {
      const { name, admin, client } = await throwaway(
        tactusTestDb,
        onTestFinished,
        '',
      );
      await admin.query(`grant pg_read_all_data to ${escapeIdentifier(name)}`);
      expect(await checkRolePosture(client, 'migrator')).toEqual([
        wrongUser(name, 'migrator'),
        `${name} is a member of pg_read_all_data`,
      ]);
    },
  );

  dbTest(
    'owning an object, for the app role only',
    async ({ tactusTestDb, freshDb, onTestFinished }) => {
      const { name, credentials } = await throwaway(
        tactusTestDb,
        onTestFinished,
        '',
      );
      // freshDb is dropped before onTestFinished runs, so clean up its connections here.
      const admin = await connect(
        tactusTestDb,
        tactusTestDb.superuser,
        freshDb.name,
      );
      const client = await connect(tactusTestDb, credentials, freshDb.name);
      try {
        await admin.query('create table owned_by_throwaway (id uuid)');
        await admin.query(
          `alter table owned_by_throwaway owner to ${escapeIdentifier(name)}`,
        );
        expect(await checkRolePosture(client, 'app')).toEqual([
          wrongUser(name),
          `${name} owns table owned_by_throwaway`,
        ]);
        expect(await checkRolePosture(client, 'migrator')).toEqual([
          wrongUser(name, 'migrator'),
        ]);
      } finally {
        await client.end();
        await admin.query('drop table owned_by_throwaway');
        await admin.end();
      }
    },
  );
});
