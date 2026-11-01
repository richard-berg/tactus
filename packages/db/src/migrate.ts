import { fileURLToPath } from 'node:url';
import type { Clock } from '@tactus/clock';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as runMigrations } from 'drizzle-orm/node-postgres/migrator';
import type { Client, PoolClient } from 'pg';
import { SESSION_SETTINGS } from './session.ts';
import { encodeInstant } from './temporal.ts';

/** The committed SQL migrations that Drizzle Kit generates from `src/schema` (see README). */
export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../migrations', import.meta.url),
);

/**
 * Applies pending migrations, all in one transaction, as whoever `client` is logged in as; that
 * should be the migrator role (ADR-021). Rejects if any migration fails.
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
    await runMigrations(drizzle({ client }), { migrationsFolder });
  } catch (error) {
    // Keep the migration's error, even if the connection is too broken to clear the setting.
    await setNow('').catch(() => undefined);
    throw error;
  }
  await setNow('');
}
