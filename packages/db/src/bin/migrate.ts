// Applies committed migrations to DATABASE_URL: `pnpm --filter @tactus/db db:migrate`.
import { SystemClock } from '@tactus/clock';
import { Client } from 'pg';
import { migrate } from '../migrate.ts';

const connectionString = process.env['DATABASE_URL'];
if (!connectionString) {
  throw new Error(
    'Set DATABASE_URL to a connection string for the migrator role.',
  );
}

const client = new Client({ connectionString });
await client.connect();
try {
  await migrate(client, new SystemClock());
} finally {
  await client.end();
}
