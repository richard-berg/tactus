import { withTestMigrator } from '@tactus/test-db/stack';

export async function seed(migratorUrl: string) {
  await withTestMigrator(migratorUrl, async (db, { person }) => {
    await db.insert(person).values({
      id: '01920000-0000-7000-8000-000000000143',
      givenName: 'Synthetic',
      familyName: 'Operator',
      loginEmail: 'operator@example.test',
      hideDeclinedEvents: false,
    });
  });
}
