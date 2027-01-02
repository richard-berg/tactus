import { createHash } from 'node:crypto';
import { checkRolePosture } from '@tactus/db';
import type { Client } from 'pg';
import { z } from 'zod';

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
