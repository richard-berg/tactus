// Image argument from /app: apps/api/dist/bin/migration-journal.js
import { createHash } from 'node:crypto';
import { SystemClock } from '@tactus/clock';
import { checkRolePosture, schema, sensitiveColumns } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import type { Client } from 'pg';
import { z } from 'zod';
import { databaseConnector, readDatabaseUrl } from './database.ts';

const applicationRow = z.strictObject({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  created_at: z.string().regex(/^[1-9][0-9]*$/),
});
const workerRow = z.strictObject({
  id: z.int().positive(),
  breaking: z.boolean(),
});

function fingerprint(row: unknown) {
  return (
    'sha256:' + createHash('sha256').update(JSON.stringify(row)).digest('hex')
  );
}

/** Read the two ordered histories in the same snapshot without exposing SQL,
 * database identities or timestamps. The controller owns the deployment lock. */
export async function readMigrationJournal(client: Client) {
  await client.query('begin isolation level repeatable read read only');
  try {
    if ((await checkRolePosture(client, 'migrator')).length > 0)
      throw new Error('Unexpected migration journal role.');

    const application = await client.query(
      'select hash, created_at::text from drizzle.__drizzle_migrations order by id',
    );
    // Worker timestamps record wall-clock application time, which differs
    // between rehearsal and the deployment. IDs and compatibility flags are stable.
    const worker = await client.query(
      'select id, breaking from graphile_worker.migrations order by id',
    );
    return {
      application: z
        .array(applicationRow)
        .min(1)
        .parse(application.rows)
        .map(fingerprint),
      worker: z.array(workerRow).min(1).parse(worker.rows).map(fingerprint),
    };
  } finally {
    await client.query('rollback');
  }
}

if (import.meta.main) {
  const logger = createLogger({
    clock: new SystemClock(),
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  try {
    const config = readDatabaseUrl(process.env, 'DATABASE_URL', 'migrator');
    if ('rule' in config)
      throw new Error('Invalid migration journal configuration.');
    const client = await databaseConnector(logger)(config.connectionString);
    try {
      process.stdout.write(
        JSON.stringify(await readMigrationJournal(client)) + '\n',
      );
    } finally {
      await client.end();
    }
  } catch {
    logger.error('migration journal unavailable');
    process.exitCode = 1;
  }
}
