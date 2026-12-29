import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MIGRATIONS_FOLDER, type DbExecutor } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import { ORG_A, ORG_B, seedOrgs, withNow } from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import {
  checkDatabase,
  SeedRefused,
} from '../../../../packages/synthetic/src/bin/guard.ts';
import { databaseIsSyntheticOnly, previewTargetIsSafe } from './guard.ts';

async function expectAgreement(db: DbExecutor, allowed: boolean) {
  expect(await databaseIsSyntheticOnly(db)).toBe(allowed);
  if (allowed) await expect(checkDatabase(db)).resolves.toBeUndefined();
  else await expect(checkDatabase(db)).rejects.toBeInstanceOf(SeedRefused);
}

for (const [name, slugA, liveB, allowed] of [
  ['empty', null, false, true],
  ['synthetic evaluation orgs', 'synthetic-a', false, true],
  ['one non-synthetic slug', 'org-a', false, false],
  ['one live synthetic org', 'synthetic-a', true, false],
  ['a non-synthetic slug and a live org', 'org-a', true, false],
] as const) {
  dbTest(
    `preview and seed org predicates agree on ${name}`,
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      if (slugA !== null) {
        await seedOrgs(migrator, { live: liveB ? [ORG_B] : [] });
        await withNow(migrator, () =>
          migrator.query(
            'update public.org set slug = case id when $1 then $2 else $3 end',
            [ORG_A, slugA, 'synthetic-b'],
          ),
        );
      }
      await expectAgreement(drizzle(await freshDb.app()), allowed);
      // Preview setup also checks the data with a schema-owning connection.
      expect(await databaseIsSyntheticOnly(drizzle(migrator))).toBe(allowed);
    },
  );
}

dbTest(
  'a platform operator without a login still blocks preview mail on a seedable database',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedOrgs(migrator);
    await withNow(migrator, () =>
      migrator.query("update public.org set slug = 'synthetic-' || slug"),
    );
    const app = drizzle(await freshDb.app());
    await expectAgreement(app, true);
    expect(await previewTargetIsSafe(app)).toBe(false);
    expect(await previewTargetIsSafe(drizzle(migrator))).toBe(false);
  },
);

dbTest(
  'neither guard accepts rows hidden by RLS as an empty database',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedOrgs(migrator);
    await migrator.query('alter table public.org enable row level security');
    const app = await freshDb.app();
    expect((await app.query('select 1 from public.org')).rows).toEqual([]);
    await expectAgreement(drizzle(app), false);
  },
);

dbTest(
  'neither guard permits a future non-live status by default',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedOrgs(migrator);
    await migrator.query(
      'alter table public.org drop constraint org_status_check',
    );
    await withNow(migrator, () =>
      migrator.query(
        `update public.org set slug = 'synthetic-' || slug,
       status = case id when $1 then 'archived' else status end`,
        [ORG_A],
      ),
    );
    await expectAgreement(drizzle(await freshDb.app()), false);
  },
);

dbTest(
  'a migrated database has no preview mail schema',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    const result = await migrator.query(
      "select 1 from pg_catalog.pg_namespace where nspname = 'tactus_dev'",
    );
    expect(result.rows).toEqual([]);
  },
);

test('committed migrations never reference the preview mail schema', async () => {
  const files = await readdir(MIGRATIONS_FOLDER, { recursive: true });
  const migrations = files.filter((file) => file.endsWith('.sql'));
  expect(migrations.length).toBeGreaterThan(0);
  for (const file of migrations) {
    const source = await readFile(join(MIGRATIONS_FOLDER, file), 'utf8');
    expect(source, file).not.toMatch(/tactus_dev/i);
  }
});
