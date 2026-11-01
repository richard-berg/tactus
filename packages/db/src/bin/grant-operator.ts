// Grants platform-operator status (ADR-029, C9) as the migrator:
// `DATABASE_URL=… pnpm --filter @tactus/db db:grant-operator <personId>`. For the deploy pipeline or
// break-glass use, never the app, which can't write `platform_operator`.
import { SystemClock } from '@tactus/clock';
import { Client } from 'pg';
import { grantPlatformOperator } from '../people.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const connectionString = process.env['DATABASE_URL'];
if (!connectionString) {
  throw new Error(
    'Set DATABASE_URL to a connection string for the migrator role.',
  );
}
const personId = process.argv[2];
if (personId === undefined || !UUID.test(personId)) {
  throw new Error('Usage: db:grant-operator <personId>, a person UUID.');
}

const client = new Client({ connectionString });
await client.connect();
try {
  await grantPlatformOperator(client, new SystemClock(), personId);
} finally {
  await client.end();
}
