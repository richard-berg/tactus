// Separate entry point: importing Vitest's test() outside a Vitest process would fail.
import { schema } from '@tactus/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { GenericContainer } from 'testcontainers';
import { SHARED_DATABASE, type Credentials } from './config.ts';
import { asTenant, withNow } from './fixtures/index.ts';
import { startCluster } from './global-setup.ts';

// Role posture tests need their own disposable cluster because roles span databases.
export { startCluster };

export async function startTestStack() {
  const { config, stop } = await startCluster();
  const url = ({ user, password }: Credentials) =>
    `postgresql://${user}:${encodeURIComponent(password)}@${config.host}:${String(config.port)}/${SHARED_DATABASE}`;
  return { appUrl: url(config.app), migratorUrl: url(config.migrator), stop };
}

/** Run a non-Vitest harness's synthetic seed in one audited transaction. */
export async function withTestMigrator(
  migratorUrl: string,
  seed: (db: NodePgDatabase, tables: typeof schema) => Promise<void>,
  orgId?: string,
) {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const run = () => seed(drizzle(client), schema);
    if (orgId === undefined) await withNow(client, run);
    else await asTenant(client, orgId, run);
  } finally {
    await client.end();
  }
}

/** Captures SMTP locally. Nothing is relayed to real mailboxes. */
export async function startMailpit() {
  const image =
    'axllent/mailpit:latest@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721';
  const mail = await new GenericContainer(image)
    .withExposedPorts(1025, 8025)
    .start();
  return {
    host: mail.getHost(),
    smtpPort: mail.getMappedPort(1025),
    apiOrigin: `http://${mail.getHost()}:${String(mail.getMappedPort(8025))}`,
    stop: async () => {
      await mail.stop();
    },
  };
}
