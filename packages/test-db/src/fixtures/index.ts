import { setSessionContext, tableKind } from '@tactus/db';
import { getTableName, is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgTable } from 'drizzle-orm/pg-core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import {
  escapeIdentifier,
  type Client,
  type ClientBase,
  type PoolClient,
} from 'pg';
import { syntheticRows } from './synthetic-rows.ts';
import * as syntheticSchema from './synthetic-schema.ts';

export * from './synthetic-rows.ts';
export * from './synthetic-schema.ts';
export { syntheticSchema };

/** The synthetic actor `asTenant()` sets alongside the tenant. */
export const SYNTHETIC_ACTOR = '01920000-0000-7000-8000-0000000000e1';

/**
 * Runs `fn` in a transaction with `orgId` as the tenant (`setSessionContext()`), then commits. If
 * `fn` rejects, it rolls back and rejects with the same error.
 */
export async function asTenant<T>(
  client: ClientBase,
  orgId: string,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query('begin');
  try {
    await setSessionContext(client, {
      orgId,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
    });
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

/**
 * Creates a schema's tables the way the migrations do: the DDL Drizzle Kit generates (which
 * enables RLS and creates each tenant table's policy), then `FORCE ROW LEVEL SECURITY` on every
 * tenant table. Run it as the migrator. RLS then applies to the migrator too, so set a tenant
 * before reading or writing tenant rows.
 */
export async function createTables(
  migrator: ClientBase,
  schema: Record<string, unknown>,
): Promise<void> {
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(schema),
  );
  for (const statement of statements) await migrator.query(statement);
  for (const table of Object.values(schema)) {
    if (is(table, PgTable) && tableKind(table) === 'tenant') {
      await migrator.query(
        `alter table ${escapeIdentifier(getTableName(table))} force row level security`,
      );
    }
  }
}

/** Creates the synthetic tables. Run it as the migrator. */
export async function createSyntheticTables(
  migrator: ClientBase,
): Promise<void> {
  await createTables(migrator, syntheticSchema);
}

/** Inserts `syntheticRows`, setting each org as the tenant for its own rows. Run it as the migrator. */
export async function seedSyntheticRows(
  migrator: Client | PoolClient,
): Promise<void> {
  const db = drizzle({ client: migrator });
  await db.insert(syntheticSchema.syntheticPerson).values(syntheticRows.people);
  const orgs = new Set(syntheticRows.parents.map((row) => row.orgId));
  for (const orgId of orgs) {
    await asTenant(migrator, orgId, async () => {
      const own = <T extends { orgId: string }>(rows: T[]) =>
        rows.filter((row) => row.orgId === orgId);
      await db
        .insert(syntheticSchema.syntheticParent)
        .values(own(syntheticRows.parents));
      await db
        .insert(syntheticSchema.syntheticChild)
        .values(own(syntheticRows.children));
    });
  }
}
