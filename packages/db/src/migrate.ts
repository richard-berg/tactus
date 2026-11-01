import { fileURLToPath } from 'node:url';
import type { Clock } from '@tactus/clock';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as runMigrations } from 'drizzle-orm/node-postgres/migrator';
import type { Client, Pool, PoolClient } from 'pg';
import { SESSION_SETTINGS } from './session.ts';
import { encodeInstant } from './temporal.ts';

/** The committed SQL migrations that Drizzle Kit generates from `src/schema` (see README). */
export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../migrations', import.meta.url),
);

/** graphile-worker's schema (ADR-005, #114). Pinned, so `GRAPHILE_WORKER_SCHEMA` can't move it. */
export const WORKER_SCHEMA = 'graphile_worker';

/**
 * A pool of exactly `client`, for graphile-worker's `runMigrations()`, which takes a pool. Its
 * `release()` does nothing, so the caller's client stays checked out and open. The listeners stop
 * graphile-worker from installing its own handlers, which log through `console`.
 */
function singleClientPool(client: Client | PoolClient): Pool {
  const ignore = () => undefined;
  const pool = {
    options: { max: 1 },
    connect: () =>
      Promise.resolve({
        query: client.query.bind(client),
        release: ignore,
      }),
    listeners: () => [ignore],
    on: () => pool,
    removeListener: () => pool,
  };
  return pool as unknown as Pool;
}

/**
 * Brings graphile-worker's schema up to date as `client`'s login, then takes away what Postgres
 * gives `PUBLIC` by default (`EXECUTE` on its functions), so `tactus_app` holds nothing in it.
 * graphile-worker runs each of its migrations in a transaction of its own; it and the `REVOKE` are
 * idempotent. Imported lazily, so only the migrator loads graphile-worker.
 */
async function migrateWorkerSchema(client: Client | PoolClient) {
  const { Logger, runMigrations: runWorkerMigrations } =
    await import('graphile-worker');
  await runWorkerMigrations({
    pgPool: singleClientPool(client),
    schema: WORKER_SCHEMA,
    // Errors reject; the rest is debug chatter. @tactus/db has no logger of its own.
    logger: new Logger(() => () => undefined),
  });
  await client.query(
    `revoke all on all routines in schema ${WORKER_SCHEMA} from public`,
  );
}

/**
 * Applies pending migrations as whoever `client` is logged in as; that should be the migrator role
 * (ADR-021). First it brings graphile-worker's schema up to date (#114), so a migration can refer
 * to it; then it applies the committed migrations, all in one transaction. Rejects if any fails.
 *
 * For the run, it sets `tactus.now` for the session to `clock.now()`, so every row a migration
 * writes is audited at that one instant (#27). It clears it again afterward. `migrationsFolder`
 * is for tests; it defaults to the committed migrations.
 */
export async function migrate(
  client: Client | PoolClient,
  clock: Clock,
  { migrationsFolder = MIGRATIONS_FOLDER }: { migrationsFolder?: string } = {},
): Promise<void> {
  const setNow = (value: string) =>
    client.query('select set_config($1, $2, false)', [
      SESSION_SETTINGS.now,
      value,
    ]);
  await setNow(encodeInstant(clock.now()));
  try {
    await migrateWorkerSchema(client);
    await runMigrations(drizzle({ client }), { migrationsFolder });
  } catch (error) {
    // Keep the migration's error, even if the connection is too broken to clear the setting.
    await setNow('').catch(() => undefined);
    throw error;
  }
  await setNow('');
}
