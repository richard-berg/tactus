import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate, MIGRATIONS_FOLDER, ROLES } from '@tactus/db';
import { escapeIdentifier, type Client } from 'pg';
import { expect } from 'vitest';
import { connect, type TestDbConfig } from './config.ts';
import { dbTest } from './index.ts';

const journal = JSON.parse(
  readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
) as { entries: unknown[] };

const INSUFFICIENT_PRIVILEGE = '42501';

async function applied(client: Client) {
  const { rows } = await client.query<{ hash: string; created_at: string }>(
    'select hash, created_at from drizzle.__drizzle_migrations order by id',
  );
  return rows;
}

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
  return async (role: 'app' | 'migrator') => {
    const client = await connect(config, config[role], name);
    clients.push(client);
    return client;
  };
}

dbTest(
  'migrate() applies every committed migration to an empty database, then does nothing',
  async ({ tactusTestDb, onTestFinished }) => {
    const open = await emptyDatabase(tactusTestDb, onTestFinished);
    const migrator = await open('migrator');
    await migrate(migrator);
    const first = await applied(migrator);
    expect(first).toHaveLength(journal.entries.length);

    await migrate(migrator);
    expect(await applied(migrator)).toEqual(first);
  },
);

dbTest('the harness template is fully migrated', async ({ freshDb }) => {
  const migrator = await freshDb.migrator();
  expect(await applied(migrator)).toHaveLength(journal.entries.length);
  await migrate(migrator);
  expect(await applied(migrator)).toHaveLength(journal.entries.length);
});

dbTest(
  'migrate() rejects when migrating fails',
  async ({ tactusTestDb, onTestFinished }) => {
    const open = await emptyDatabase(tactusTestDb, onTestFinished);
    // The app role can't create the migrations schema. Drizzle wraps the pg error as `cause`.
    await expect(migrate(await open('app'))).rejects.toMatchObject({
      cause: { code: INSUFFICIENT_PRIVILEGE },
    });
  },
);
