import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import type { ClientBase } from 'pg';
import * as syntheticSchema from './synthetic-schema.ts';

export * from './synthetic-schema.ts';
export { syntheticSchema };

/** Creates a schema's tables with the same DDL generator that writes our migrations. Run it as the migrator. */
export async function createTables(
  migrator: ClientBase,
  schema: Record<string, unknown>,
): Promise<void> {
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(schema),
  );
  for (const statement of statements) await migrator.query(statement);
}

/** Creates the synthetic tables. Run it as the migrator. */
export async function createSyntheticTables(
  migrator: ClientBase,
): Promise<void> {
  await createTables(migrator, syntheticSchema);
}
