import { Client } from 'pg';
import { expect, test } from 'vitest';
import { startTestStack, withTestMigrator } from './stack.ts';

test('startTestStack connects both roles to the same migrated database', async () => {
  const stack = await startTestStack();
  try {
    await withTestMigrator(stack.migratorUrl, async (db, { person }) => {
      await db.insert(person).values({
        id: '01920000-0000-7000-8000-000000000143',
        givenName: 'Synthetic',
        hideDeclinedEvents: false,
      });
    });
    for (const [role, connectionString] of [
      ['tactus_app', stack.appUrl],
      ['tactus_migrator', stack.migratorUrl],
    ] as const) {
      const client = new Client({ connectionString });
      await client.connect();
      try {
        const result = await client.query(
          'select current_user, given_name from person',
        );
        expect(result.rows).toEqual([
          { current_user: role, given_name: 'Synthetic' },
        ]);
      } finally {
        await client.end();
      }
    }
  } finally {
    await stack.stop();
  }
}, 90_000);
