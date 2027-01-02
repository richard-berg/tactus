import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FixedClock, Temporal } from '@tactus/clock';
import {
  migrate,
  MIGRATIONS_FOLDER,
  ROLES,
  SESSION_SETTINGS,
  WORKER_SCHEMA,
} from '@tactus/db';
import { escapeIdentifier, type Client } from 'pg';
import { expect } from 'vitest';
import { connect, type TestDbConfig } from './config.ts';
import {
  asTenant,
  ORG_A,
  ORG_B,
  seedOrgs,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
} from './fixtures/index.ts';
import { dbTest } from './index.ts';

const journal = JSON.parse(
  readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
) as { entries: { tag: string }[] };

const INSUFFICIENT_PRIVILEGE = '42501';
const RAISE_EXCEPTION = 'P0001';

const clock = new FixedClock(Temporal.Instant.from('2026-11-01T09:00:00Z'));

const sessionNow = async (client: Client) =>
  (
    await client.query<{ now: string | null }>(
      'select current_setting($1, true) as now',
      [SESSION_SETTINGS.now],
    )
  ).rows[0]?.now ?? null;

async function applied(client: Client) {
  const { rows } = await client.query<{ hash: string; created_at: string }>(
    'select hash, created_at from drizzle.__drizzle_migrations order by id',
  );
  return rows;
}

const workerSchema = async (client: Client) =>
  (
    await client.query<{ owner: string }>(
      'select nspowner::regrole::text as owner from pg_namespace where nspname = $1',
      [WORKER_SCHEMA],
    )
  ).rows;

/** Everything a second migrate() could touch: graphile-worker's migrations, and ACLs in its schema. */
const workerState = async (client: Client) =>
  (
    await client.query<{ state: string }>(
      `select jsonb_build_object(
         'migrations', (select jsonb_agg(id order by id) from graphile_worker.migrations),
         'acls', (select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text, p.proacl::text)
                                   order by p.oid::regprocedure::text)
                  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1),
         'schema_acl', (select nspacl::text from pg_namespace where nspname = $1))::text as state`,
      [WORKER_SCHEMA],
    )
  ).rows[0]?.state;

/** A database with nothing in it, owned by the migrator like the real ones. */
async function emptyDatabase(
  config: TestDbConfig,
  onCleanup: (fn: () => Promise<void>) => void,
) {
  const name = `empty_${randomBytes(8).toString('hex')}`;
  const clients: Client[] = [];
  const admin = await connect(
    config,
    config.superuser,
    config.superuser.database,
  );
  onCleanup(async () => {
    try {
      await Promise.allSettled(clients.map((client) => client.end()));
      await admin.query(
        `drop database if exists ${escapeIdentifier(name)} with (force)`,
      );
    } finally {
      await admin.end();
    }
  });
  await admin.query(
    `create database ${escapeIdentifier(name)} template template0 owner ${escapeIdentifier(ROLES.migrator)}`,
  );
  return async (role: 'app' | 'migrator' | 'superuser') => {
    const client = await connect(config, config[role], name);
    clients.push(client);
    return client;
  };
}

dbTest(
  'migrate() applies every committed migration to an empty database, then does nothing',
  // graphile-worker's migrations and ours, from scratch: slow on a busy machine.
  { timeout: 30_000 },
  async ({ tactusTestDb, onTestFinished }) => {
    const open = await emptyDatabase(tactusTestDb, onTestFinished);
    const migrator = await open('migrator');
    await migrate(migrator, clock);
    const first = await applied(migrator);
    expect(first).toHaveLength(journal.entries.length);
    expect(await workerSchema(migrator)).toEqual([{ owner: ROLES.migrator }]);
    // migrate() clears the session's tactus.now when it's done.
    expect(await sessionNow(migrator)).toBe('');

    await migrate(migrator, clock);
    expect(await applied(migrator)).toEqual(first);
  },
);

dbTest('the harness template is fully migrated', async ({ freshDb }) => {
  const migrator = await freshDb.migrator();
  expect(await applied(migrator)).toHaveLength(journal.entries.length);
  await migrate(migrator, clock);
  expect(await applied(migrator)).toHaveLength(journal.entries.length);
});

dbTest(
  'migrate() rejects when migrating fails',
  async ({ tactusTestDb, onTestFinished }) => {
    const open = await emptyDatabase(tactusTestDb, onTestFinished);
    // The app role can't create graphile-worker's schema, the first thing migrate() does.
    await expect(migrate(await open('app'), clock)).rejects.toMatchObject({
      code: INSUFFICIENT_PRIVILEGE,
    });
  },
);

dbTest(
  "migrate() installs graphile-worker's schema as the migrator, and a second run changes nothing",
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    expect(await workerSchema(migrator)).toEqual([{ owner: ROLES.migrator }]);
    const before = await workerState(migrator);
    expect(before).toBeDefined();
    await migrate(migrator, clock);
    expect(await workerState(migrator)).toBe(before);
    expect(await sessionNow(migrator)).toBe('');
  },
);

dbTest(
  "migrate() fails when it can't revoke CREATE on public, as in a database upgraded from before PG15",
  async ({ tactusTestDb, onTestFinished }) => {
    const open = await emptyDatabase(tactusTestDb, onTestFinished);
    const admin = await open('superuser');
    // The pre-PG15 ACL: the bootstrap superuser owns public, and PUBLIC may create in it.
    await admin.query(
      `alter schema public owner to ${escapeIdentifier(tactusTestDb.superuser.user)}`,
    );
    await admin.query('grant create on schema public to public');
    const migrator = await open('migrator');
    await expect(migrate(migrator, clock)).rejects.toMatchObject({
      cause: {
        code: RAISE_EXCEPTION,
        message: expect.stringContaining(
          'tactus_app can still CREATE in schema public',
        ) as unknown,
      },
    });
    // It clears the session's tactus.now on failure too.
    expect(await sessionNow(migrator)).toBe('');
  },
);

// Synthetic stable boundary: 0109 predates the new import_run.wipe default.
// Keep this SQL fixed to the old client contract, including its insert columns.
dbTest(
  'a pre-wipe import client still reads and writes after forward migration',
  { timeout: 30_000 },
  async ({ tactusTestDb, onTestFinished }) => {
    const open = await emptyDatabase(tactusTestDb, onTestFinished);
    const migrator = await open('migrator');
    const folder = await mkdtemp(join(tmpdir(), 'tactus-rehearsal-'));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const entries = journal.entries.slice(0, 110);
    expect(entries.at(-1)?.tag).toBe('0109_import_run_org_snapshot');
    await mkdir(join(folder, 'meta'));
    await writeFile(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify({ ...journal, entries }),
    );
    for (const { tag } of entries) {
      await copyFile(
        join(MIGRATIONS_FOLDER, tag + '.sql'),
        join(folder, tag + '.sql'),
      );
    }
    await migrate(migrator, clock, { migrationsFolder: folder });
    expect(await applied(migrator)).toHaveLength(entries.length);
    await seedOrgs(migrator);
    const profile = '01920000-0000-7000-8000-000000007f01';
    await asTenant(migrator, ORG_A, async () => {
      await migrator.query(
        "insert into import_profile(org_id,id,preset) values ($1,$2,'generic')",
        [ORG_A, profile],
      );
    });
    const app = await open('app');
    const write = (id: string) =>
      asTenant(app, ORG_A, async () => {
        await app.query(
          `insert into import_run
      (org_id,id,profile_id,started_by,status,mode,auto_commit,started_at,progress,counts)
      values ($1,$2,$3,$4,'cancelled','initial',false,$5,'{}','{}')`,
          [ORG_A, id, profile, SYNTHETIC_ACTOR, SYNTHETIC_NOW.toString()],
        );
      });
    const read = (org: string) =>
      asTenant(
        app,
        org,
        async () =>
          (
            await app.query<{ id: string }>(
              'select id from import_run where org_id=$1 and profile_id=$2 order by id',
              [org, profile],
            )
          ).rows,
      );
    const first = '01920000-0000-7000-8000-000000007f02';
    const second = '01920000-0000-7000-8000-000000007f03';
    await write(first);
    expect(await read(ORG_A)).toEqual([{ id: first }]);
    await migrate(migrator, clock);
    expect(await applied(migrator)).toHaveLength(journal.entries.length);
    await write(second);
    expect(await read(ORG_A)).toEqual([{ id: first }, { id: second }]);
    expect(await read(ORG_B)).toEqual([]);
    await asTenant(app, ORG_A, async () => {
      expect(
        (
          await app.query(
            'select wipe,wiped_at from import_run where org_id=$1',
            [ORG_A],
          )
        ).rows,
      ).toEqual([
        { wipe: false, wiped_at: null },
        { wipe: false, wiped_at: null },
      ]);
    });
  },
);
