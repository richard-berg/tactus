import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as runMigrations } from 'drizzle-orm/node-postgres/migrator';
import type { Client, PoolClient } from 'pg';

/** The committed SQL migrations that Drizzle Kit generates from `src/schema` (see README). */
export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../migrations', import.meta.url),
);

/**
 * Applies pending migrations, each in its own transaction, as whoever `client` is logged in as;
 * that should be the migrator role (ADR-021). Rejects if any migration fails.
 */
export async function migrate(client: Client | PoolClient): Promise<void> {
  await runMigrations(drizzle({ client }), {
    migrationsFolder: MIGRATIONS_FOLDER,
  });
}
