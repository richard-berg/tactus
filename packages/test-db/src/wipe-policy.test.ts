import {
  dataClass,
  schema,
  tenantForeignKey,
  tenantTable,
  WIPE_POLICY,
  wipeStatements,
} from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { uuid } from 'drizzle-orm/pg-core';
import { expect } from 'vitest';
import {
  asTenant,
  createTables,
  ORG_A,
  ORG_B,
  seedOrgs,
  seedSyntheticRows,
  syntheticParent,
  syntheticRows,
  syntheticSchema,
} from './fixtures/index.ts';
import { dbTest } from './index.ts';

const saved = tenantTable('synthetic_saved', {});
const settings = tenantTable(
  'synthetic_settings',
  { parentId: dataClass('directory', uuid('parent_id')) },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.parentId],
      foreignTable: syntheticParent,
    }),
  ],
);
const fixtures = { ...syntheticSchema, saved, settings };

dbTest(
  'wipe plan keeps policy rows and selected IDs while clearing nullable parent links',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedOrgs(migrator);
    await createTables(migrator, fixtures);
    await seedSyntheticRows(migrator);
    const [first, second] = syntheticRows.parents;
    if (!first || !second) throw new Error('synthetic parent fixture missing');
    const app = await freshDb.app();
    const db = drizzle({ client: app });
    await asTenant(app, ORG_A, async () => {
      await db.insert(saved).values({ orgId: ORG_A, id: ORG_A });
      await db
        .insert(settings)
        .values({ orgId: ORG_A, id: ORG_A, parentId: second.id });
      const plan = wipeStatements(
        ORG_A,
        { synthetic_parent: [first.id] },
        { ...schema, ...fixtures },
        {
          ...WIPE_POLICY,
          synthetic_parent: 'purge',
          synthetic_child: 'purge',
          synthetic_membership: 'purge',
          synthetic_saved: 'keep',
          synthetic_settings: { keep: true, clear: ['parent_id'] },
        },
      );
      expect(plan.preflight).toEqual([]);
      for (const query of plan.clear.values()) await db.execute(query);
      for (const query of plan.deletes.values()) await db.execute(query);
      await db.execute(plan.history);
    });
    await asTenant(app, ORG_A, async () => {
      expect(
        (
          await app.query('select id from synthetic_saved where org_id=$1', [
            ORG_A,
          ])
        ).rows,
      ).toEqual([{ id: ORG_A }]);
      expect(
        (
          await app.query(
            'select parent_id from synthetic_settings where org_id=$1',
            [ORG_A],
          )
        ).rows,
      ).toEqual([{ parent_id: null }]);
      expect(
        (
          await app.query('select id from synthetic_parent where org_id=$1', [
            ORG_A,
          ])
        ).rows,
      ).toEqual([{ id: first.id }]);
      expect(
        (
          await app.query('select id from synthetic_child where org_id=$1', [
            ORG_A,
          ])
        ).rows,
      ).toEqual([]);
      expect(
        (
          await app.query(
            "select distinct table_name from audit_log where org_id=$1 and table_name like 'synthetic%' order by table_name",
            [ORG_A],
          )
        ).rows,
      ).toEqual([
        { table_name: 'synthetic_saved' },
        { table_name: 'synthetic_settings' },
      ]);
    });
    await asTenant(app, ORG_B, async () => {
      expect(
        (
          await app.query('select id from synthetic_child where org_id=$1', [
            ORG_B,
          ])
        ).rowCount,
      ).toBe(2);
      expect(
        (
          await app.query('select id from synthetic_parent where org_id=$1', [
            ORG_B,
          ])
        ).rowCount,
      ).toBe(2);
    });
  },
);
