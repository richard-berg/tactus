import { schema, setSessionContext } from '@tactus/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DatabaseError, type Client } from 'pg';
import {
  createSyntheticTables,
  seedSyntheticRows,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from './fixtures/index.ts';
import type { FreshDb } from './index.ts';

/** Seed as the migrator before opening the app connection for a suite's assertions. */
export function seededWith(seed: (migrator: Client) => Promise<void>) {
  return async (freshDb: FreshDb) => {
    const migrator = await freshDb.migrator();
    await seed(migrator);
    return { migrator, app: await freshDb.app() };
  };
}

export const seededSyntheticTables = seededWith(async (migrator) => {
  await createSyntheticTables(migrator);
  await seedSyntheticRows(migrator);
});

/** For concurrent writes, the caller controls when to commit or roll back. */
export async function beginAsApp(app: Client, orgId: string) {
  await app.query('begin');
  try {
    await setSessionContext(app, {
      orgId,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    });
  } catch (error) {
    await app.query('rollback');
    throw error;
  }
}

/** Roll back even a successful assertion so the next one sees the same seed. */
export async function asApp<T>(
  app: Client,
  orgId: string,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
): Promise<T> {
  await beginAsApp(app, orgId);
  try {
    return await fn(drizzle({ client: app, schema }));
  } finally {
    await app.query('rollback');
  }
}

export function errorOf(
  app: Client,
  orgId: string,
  text: string,
  params: unknown[] = [],
) {
  return asApp(app, orgId, async () => {
    try {
      await app.query(text, params);
      return undefined;
    } catch (error) {
      if (error instanceof DatabaseError) return error;
      throw error;
    }
  });
}
