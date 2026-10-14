import { describe, expect } from 'vitest';
import { dbTest } from './index.ts';

dbTest(
  'db connects as the app role, which is least-privileged and owns nothing',
  async ({ db }) => {
    const { rows } = await db.query(`
      select current_user as role, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole,
        (select count(*)::int from pg_class where relowner = r.oid) as owned,
        has_schema_privilege('public', 'create') as can_create
      from pg_roles r where rolname = current_user`);
    expect(rows).toEqual([
      {
        role: 'tactus_app',
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        owned: 0,
        can_create: false,
      },
    ]);
  },
);

dbTest('freshDb.migrator() owns the schema', async ({ freshDb }) => {
  const migrator = await freshDb.migrator();
  const { rows } = await migrator.query(
    `select current_user as role, has_schema_privilege('public', 'create') as can_create`,
  );
  expect(rows).toEqual([{ role: 'tactus_migrator', can_create: true }]);
});

let previousXid: string | undefined;

dbTest('each db test runs inside a transaction', async ({ db }) => {
  const { rows } = await db.query<{ xid: string }>(
    'select pg_current_xact_id()::text as xid',
  );
  previousXid = rows[0]?.xid;
  expect(previousXid).toMatch(/^\d+$/);
});

dbTest('that transaction is rolled back after the test', async ({ db }) => {
  const { rows } = await db.query('select pg_xact_status($1::xid8) as status', [
    previousXid,
  ]);
  expect(rows).toEqual([{ status: 'aborted' }]);
});

const freshNames: string[] = [];

dbTest(
  'freshDb data committed by one client is visible to another',
  async ({ freshDb }) => {
    freshNames.push(freshDb.name);
    const migrator = await freshDb.migrator();
    await migrator.query('create table note (body text not null)');
    await migrator.query('grant select on note to tactus_app');
    await migrator.query(`insert into note values ('committed')`);

    const app = await freshDb.app();
    const { rows } = await app.query('select body from note');
    expect(rows).toEqual([{ body: 'committed' }]);
  },
);

describe.concurrent('concurrent freshDb tests', () => {
  const live: string[] = [];
  const { promise: bothLive, resolve } = Promise.withResolvers<undefined>();

  for (const label of ['one', 'two']) {
    dbTest(`${label} gets its own database`, async ({ freshDb, expect }) => {
      const app = await freshDb.app();
      const { rows } = await app.query<{ name: string }>(
        'select current_database() as name',
      );
      expect(rows[0]?.name).toBe(freshDb.name);
      freshNames.push(freshDb.name);
      live.push(freshDb.name);
      if (live.length === 2) resolve(undefined);
      await bothLive;
      expect(new Set(live).size).toBe(2);
    });
  }
});

dbTest('freshDb databases are dropped after their tests', async ({ db }) => {
  expect(freshNames).toHaveLength(3);
  const { rows } = await db.query(
    'select datname from pg_database where datname = any($1)',
    [freshNames],
  );
  expect(rows).toEqual([]);
});
