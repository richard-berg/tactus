import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ROLES } from '@tactus/db';
import { escapeIdentifier, Pool, type Client } from 'pg';
import { inject, test } from 'vitest';
import {
  connect,
  SHARED_DATABASE,
  TEMPLATE_DATABASE,
  type TestDbConfig,
} from './config.ts';

export type { TestDbConfig } from './config.ts';

/** How long freshDb's cleanup waits for its connections to close before failing the test. */
const CLEANUP_TIMEOUT_MS = 5_000;

/** Whether `work` settles within `ms`. It doesn't cancel `work`. */
async function settledWithin(work: Promise<unknown>, ms: number) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      work.then(() => true),
      delay(ms, false, { signal: timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

export interface FreshDb {
  name: string;
  /** A new connection logged in as the app role. */
  app(): Promise<Client>;
  /** A new connection logged in as the migrator role, which owns the schema. */
  migrator(): Promise<Client>;
  /** A new connection logged in as the queue's role, `tactus_worker` (#156). */
  worker(): Promise<Client>;
  /** A new pool of app-role connections (`max` defaults to 10), ended after the test. */
  appPool(options?: { max?: number }): Pool;
  /** A new pool of `tactus_worker` connections, for graphile-worker, ended after the test. */
  workerPool(options?: { max?: number }): Pool;
  /** A connection string to this database, for code that reads one from its environment. */
  url(role: 'app' | 'worker'): string;
}

export const dbTest = test
  .extend('tactusTestDb', { scope: 'worker' }, (): TestDbConfig =>
    inject('tactusTestDb'),
  )
  /** The app role in the shared database, inside a transaction that's rolled back after the test. */
  .extend('db', async ({ tactusTestDb: config }, { onCleanup }) => {
    const client = await connect(config, config.app, SHARED_DATABASE);
    onCleanup(async () => {
      try {
        await client.query('rollback');
      } finally {
        await client.end();
      }
    });
    await client.query('begin');
    return client;
  })
  /** A database of its own, cloned from the migrated template and dropped after the test. */
  .extend('freshDb', freshDatabase)
  /** A separate clone for shared, read-only fixtures. Dropped after the file. */
  .extend('fileDb', { scope: 'file' }, freshDatabase);

async function freshDatabase(
  { tactusTestDb: config }: { tactusTestDb: TestDbConfig },
  { onCleanup }: { onCleanup: (cleanup: () => Promise<void>) => void },
): Promise<FreshDb> {
  const name = `test_${randomBytes(8).toString('hex')}`;
  const clients: Client[] = [];
  const pools: Pool[] = [];
  const admin = await connect(
    config,
    config.superuser,
    config.superuser.database,
  );
  onCleanup(async () => {
    try {
      // pg-pool's end() resolves before its idle clients finish disconnecting, so the forced drop
      // below can terminate one mid-goodbye (57P01), which the pool re-emits as an 'error' event.
      for (const pool of pools) pool.on('error', () => undefined);
      // A pool's end() waits for every checked-out client, so a test that leaves one checked out
      // (say, a held transaction whose release an earlier failed assertion skipped) would hang the
      // whole run here. Give up after a while, drop the database anyway, and fail the test.
      const ended = await settledWithin(
        Promise.allSettled([
          ...clients.map((client) => client.end()),
          ...pools.map((pool) => pool.end()),
        ]),
        CLEANUP_TIMEOUT_MS,
      );
      await admin.query(
        `drop database if exists ${escapeIdentifier(name)} with (force)`,
      );
      if (!ended)
        throw new Error(
          'freshDb: a connection was still checked out after the test. Release held transactions in a finally block.',
        );
    } finally {
      await admin.end();
    }
  });
  // Copying the template's files is over twice as fast as the default `wal_log` when many tests
  // clone at once.
  await admin.query(
    `create database ${escapeIdentifier(name)} template ${escapeIdentifier(TEMPLATE_DATABASE)} owner ${escapeIdentifier(ROLES.migrator)} strategy file_copy`,
  );
  const poolOf = (role: 'app' | 'worker', max: number) => {
    const pool = new Pool({
      host: config.host,
      port: config.port,
      user: config[role].user,
      password: config[role].password,
      database: name,
      max,
    });
    pools.push(pool);
    return pool;
  };
  const open = async (role: 'app' | 'migrator' | 'worker') => {
    const client = await connect(config, config[role], name);
    clients.push(client);
    return client;
  };
  const freshDb: FreshDb = {
    name,
    app: () => open('app'),
    migrator: () => open('migrator'),
    worker: () => open('worker'),
    appPool: ({ max = 10 } = {}) => poolOf('app', max),
    workerPool: ({ max = 10 } = {}) => poolOf('worker', max),
    url: (role) => {
      const { user, password } = config[role];
      return `postgresql://${user}:${encodeURIComponent(password)}@${config.host}:${String(config.port)}/${name}`;
    },
  };
  return freshDb;
}

export { describeNoOverlap } from './no-overlap.ts';
export type { NoOverlapOptions } from './no-overlap.ts';
