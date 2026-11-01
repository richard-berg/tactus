// Row-level security (#21, ADR-021, invariant 38): with a tenant set, tactus_app can't read or write
// another org's rows, even with a query that omits org_id.
import {
  checkRlsCoverage,
  encodeInstant,
  ROLES,
  SESSION_SETTINGS,
} from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { escapeIdentifier, type Client } from 'pg';
import { describe, expect } from 'vitest';
import { connect } from './config.ts';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  seedSyntheticRows,
  SYNTHETIC_NOW,
  syntheticParent,
  syntheticRows,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const INSUFFICIENT_PRIVILEGE = '42501';
// A missing grant also raises 42501, so check the message names RLS.
const POLICY_VIOLATION = {
  code: INSUFFICIENT_PRIVILEGE,
  message: expect.stringMatching(
    /violates row-level security policy/,
  ) as unknown,
};

const TABLES = {
  synthetic_parent: syntheticRows.parents,
  synthetic_child: syntheticRows.children,
} as const;
type TenantTableName = keyof typeof TABLES;
const tableNames = Object.keys(TABLES) as TenantTableName[];

const keysOf = (table: TenantTableName, orgId: string) =>
  TABLES[table]
    .filter((row) => row.orgId === orgId)
    .map((row) => ({ org_id: row.orgId, id: row.id }));

const [parentA1, parentA2, parentB1, parentB2] = syntheticRows.parents;
const [childA1, , childB1] = syntheticRows.children;
if (!parentA1 || !parentA2 || !parentB1 || !parentB2 || !childA1 || !childB1) {
  throw new Error('the synthetic rows changed shape');
}

/** The synthetic tables, created as the migrations would and seeded for both orgs. */
async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await createSyntheticTables(migrator);
  await seedSyntheticRows(migrator);
  return { migrator, app: await freshDb.app() };
}

const select = async (
  client: Client,
  sql: string,
  params: unknown[] = [],
): Promise<unknown[]> =>
  (await client.query<Record<string, unknown>>(sql, params)).rows;

const insertParent = (client: Client, orgId: string, id: string) =>
  client.query(
    `insert into synthetic_parent (org_id, id, person_id, label) values ($1, $2, $3, 'new')`,
    [orgId, id, parentA1.personId],
  );

const NEW_ID = '01920000-0000-7000-8000-0000000003a1';

describe('with org A as the tenant, tactus_app', () => {
  dbTest('reads only org A rows with no where clause', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      for (const table of tableNames) {
        expect(
          await select(app, `select org_id, id from ${table} order by id`),
        ).toEqual(keysOf(table, ORG_A));
      }
      const viaDrizzle = await drizzle({ client: app })
        .select({ id: syntheticParent.id })
        .from(syntheticParent);
      expect(viaDrizzle.map((row) => row.id).sort()).toEqual([
        parentA1.id,
        parentA2.id,
      ]);
    });
  });

  dbTest('sees nothing where org_id is org B', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      for (const table of tableNames) {
        expect(
          await select(app, `select id from ${table} where org_id = $1`, [
            ORG_B,
          ]),
        ).toEqual([]);
      }
    });
  });

  dbTest("can't look up an org B row by its id", async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      for (const [table, id] of [
        ['synthetic_parent', parentB1.id],
        ['synthetic_child', childB1.id],
      ] as const) {
        expect(
          await select(app, `select id from ${table} where id = $1`, [id]),
        ).toEqual([]);
      }
    });
  });

  dbTest('joins parents to children within org A only', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      // The join leaves out org_id on purpose.
      expect(
        await select(
          app,
          `select p.label, c.id as child from synthetic_parent p
           join synthetic_child c on c.parent_id = p.id order by c.id`,
        ),
      ).toEqual([
        { label: 'parent A1', child: childA1.id },
        { label: 'parent A2', child: syntheticRows.children[1]?.id },
      ]);
    });
  });

  dbTest(
    'updates and deletes exactly org A rows with no where clause',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        const updated = await app.query(
          `update synthetic_parent set label = 'renamed'`,
        );
        expect(updated.rowCount).toBe(2);
        const deleted = await app.query('delete from synthetic_child');
        expect(deleted.rowCount).toBe(2);
      });
      await asTenant(app, ORG_B, async () => {
        expect(
          await select(
            app,
            'select id, label from synthetic_parent order by id',
          ),
        ).toEqual([
          { id: parentB1.id, label: parentB1.label },
          { id: parentB2.id, label: parentB2.label },
        ]);
        expect(
          await select(
            app,
            'select org_id, id from synthetic_child order by id',
          ),
        ).toEqual(keysOf('synthetic_child', ORG_B));
      });
      await asTenant(app, ORG_A, async () => {
        expect(await select(app, 'select label from synthetic_parent')).toEqual(
          [{ label: 'renamed' }, { label: 'renamed' }],
        );
        expect(await select(app, 'select id from synthetic_child')).toEqual([]);
      });
    },
  );

  dbTest("can't insert a row with org B's org_id", async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await expect(
      asTenant(app, ORG_A, () => insertParent(app, ORG_B, NEW_ID)),
    ).rejects.toMatchObject(POLICY_VIOLATION);
    await expect(
      asTenant(app, ORG_A, () =>
        app.query(
          `insert into synthetic_child (org_id, id, parent_id) values ($1, $2, $3)`,
          [ORG_B, NEW_ID, parentB1.id],
        ),
      ),
    ).rejects.toMatchObject(POLICY_VIOLATION);
    // The control: the same insert with its own org_id works.
    await asTenant(app, ORG_A, () => insertParent(app, ORG_A, NEW_ID));
  });

  dbTest("can't move a row to org B", async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    for (const [table, id] of [
      ['synthetic_parent', parentA1.id],
      ['synthetic_child', childA1.id],
    ] as const) {
      await expect(
        asTenant(app, ORG_A, () =>
          app.query(`update ${table} set org_id = $1 where id = $2`, [
            ORG_B,
            id,
          ]),
        ),
      ).rejects.toMatchObject(POLICY_VIOLATION);
    }
    // The control: updating the same rows within org A works.
    await asTenant(app, ORG_A, () =>
      app.query(`update synthetic_child set phone = null where id = $1`, [
        childA1.id,
      ]),
    );
  });
});

describe('fails closed', () => {
  for (const [label, prepare] of [
    ['with no tenant set', () => Promise.resolve()],
    [
      "with tactus.org_id set to ''",
      (client: Client) =>
        client.query(`select set_config('tactus.org_id', '', true)`),
    ],
  ] as const) {
    dbTest(
      `${label}: reads return no rows and inserts fail`,
      async ({ freshDb }) => {
        const { app } = await seeded(freshDb);
        await app.query('begin');
        await prepare(app);
        for (const table of tableNames) {
          expect(await select(app, `select id from ${table}`)).toEqual([]);
        }
        await app.query('savepoint before_insert');
        await expect(insertParent(app, ORG_A, NEW_ID)).rejects.toMatchObject(
          POLICY_VIOLATION,
        );
        await app.query('rollback to savepoint before_insert');
        // Nothing errored apart from the policy check, so the transaction is still usable.
        expect(await select(app, 'select 1 as ok')).toEqual([{ ok: 1 }]);
        await app.query('rollback');
      },
    );
  }

  dbTest(
    'on a pooled connection, after a transaction that set org A commits',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asTenant(app, ORG_A, async () => {
        expect(
          await select(app, 'select id from synthetic_parent'),
        ).toHaveLength(2);
      });
      await app.query('begin');
      expect(await select(app, 'select id from synthetic_parent')).toEqual([]);
      expect(await select(app, 'select id from synthetic_child')).toEqual([]);
      await app.query('commit');
    },
  );
});

describe("tactus_app can't escape RLS", () => {
  for (const statement of [
    'alter table synthetic_parent disable row level security',
    'alter table synthetic_parent no force row level security',
    'drop policy tenant_isolation on synthetic_parent',
    'create policy everyone on synthetic_parent using (true)',
    'truncate synthetic_parent cascade',
    'truncate synthetic_child',
    'create table escape_hatch (id uuid)',
    `set role ${ROLES.migrator}`,
    'select * from drizzle.__drizzle_migrations',
  ]) {
    dbTest(statement, async ({ freshDb }) => {
      const { app, migrator } = await seeded(freshDb);
      await expect(app.query(statement)).rejects.toMatchObject({
        code: INSUFFICIENT_PRIVILEGE,
      });
      expect(await checkRlsCoverage(migrator)).toEqual([]);
    });
  }
});

describe('strict FORCE', () => {
  dbTest(
    'the migrator, which owns the tables, sees only the tenant it set',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await asTenant(migrator, ORG_A, async () => {
        for (const table of tableNames) {
          expect(
            await select(
              migrator,
              `select org_id, id from ${table} order by id`,
            ),
          ).toEqual(keysOf(table, ORG_A));
        }
      });
      for (const table of tableNames) {
        expect(await select(migrator, `select id from ${table}`)).toEqual([]);
      }
    },
  );

  dbTest(
    "a SECURITY DEFINER function owned by the migrator stays in the caller's tenant",
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      await migrator.query(`
        create function synthetic_parent_labels() returns setof text
          language sql stable security definer set search_path = public
          as $$ select label from synthetic_parent order by label $$`);
      const labels = () =>
        select(app, 'select synthetic_parent_labels() as label');
      expect(await asTenant(app, ORG_A, labels)).toEqual([
        { label: 'parent A1' },
        { label: 'parent A2' },
      ]);
      expect(await labels()).toEqual([]);
    },
  );

  const backfill = async (migrator: Client, restoreForce: boolean) => {
    // The trigger's audit inserts are forced too (#27), so the hatch lifts FORCE on audit_log as well.
    const tables = ['synthetic_parent', 'audit_log'];
    await migrator.query('begin');
    await migrator.query('select set_config($1, $2, true)', [
      SESSION_SETTINGS.now,
      encodeInstant(SYNTHETIC_NOW),
    ]);
    for (const table of tables) {
      await migrator.query(`alter table ${table} no force row level security`);
    }
    const { rowCount } = await migrator.query(
      `update synthetic_parent set label = label || ' (backfilled)'`,
    );
    if (restoreForce) {
      for (const table of tables) {
        await migrator.query(`alter table ${table} force row level security`);
      }
    }
    await migrator.query('commit');
    return rowCount;
  };

  dbTest(
    'a backfill may lift FORCE across orgs inside its own transaction',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      expect(await backfill(migrator, true)).toBe(4);
      expect(await checkRlsCoverage(migrator)).toEqual([]);
      expect(await checkRlsCoverage(app)).toEqual([]);
      expect(
        await asTenant(app, ORG_B, () =>
          select(app, 'select label from synthetic_parent order by label'),
        ),
      ).toEqual([
        { label: 'parent B1 (backfilled)' },
        { label: 'parent B2 (backfilled)' },
      ]);
    },
  );

  dbTest(
    'a backfill that commits without restoring FORCE is reported',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      expect(await backfill(migrator, false)).toBe(4);
      expect(await checkRlsCoverage(migrator)).toEqual([
        'audit_log: row-level security is not forced; add a migration with ALTER TABLE audit_log FORCE ROW LEVEL SECURITY',
        'synthetic_parent: row-level security is not forced; add a migration with ALTER TABLE synthetic_parent FORCE ROW LEVEL SECURITY',
      ]);
    },
  );
});

describe('checkRlsCoverage()', () => {
  dbTest(
    'passes the migrated template database (the product schema)',
    async ({ db, freshDb }) => {
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkRlsCoverage(await freshDb.migrator())).toEqual([]);
    },
  );

  dbTest('passes the synthetic tables', async ({ freshDb }) => {
    const { migrator, app } = await seeded(freshDb);
    expect(await checkRlsCoverage(migrator)).toEqual([]);
    expect(await checkRlsCoverage(app)).toEqual([]);
  });

  const EXPECTED =
    'AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id())';

  for (const { name, ddl, expected } of [
    {
      name: 'RLS not enabled',
      ddl: ['alter table synthetic_child disable row level security'],
      expected: ['synthetic_child: row-level security is not enabled'],
    },
    {
      name: 'enabled but not forced',
      ddl: ['alter table synthetic_child no force row level security'],
      expected: [
        'synthetic_child: row-level security is not forced; add a migration with ALTER TABLE synthetic_child FORCE ROW LEVEL SECURITY',
      ],
    },
    {
      name: 'the policy is missing',
      ddl: ['drop policy tenant_isolation on synthetic_child'],
      expected: ['synthetic_child: policy tenant_isolation is missing'],
    },
    {
      name: 'the policy has the wrong expression',
      ddl: [
        'drop policy tenant_isolation on synthetic_child',
        'create policy tenant_isolation on synthetic_child using (true) with check (org_id = tactus_org_id())',
      ],
      expected: [
        `synthetic_child: policy tenant_isolation must be ${EXPECTED}; got AS PERMISSIVE FOR ALL TO public USING true WITH CHECK (org_id = tactus_org_id())`,
      ],
    },
    {
      name: 'the policy covers the wrong command and role',
      ddl: [
        'drop policy tenant_isolation on synthetic_child',
        `create policy tenant_isolation on synthetic_child for select to ${ROLES.app} using (org_id = tactus_org_id())`,
      ],
      expected: [
        `synthetic_child: policy tenant_isolation must be ${EXPECTED}; got AS PERMISSIVE FOR SELECT TO ${ROLES.app} USING (org_id = tactus_org_id()) WITH CHECK (none)`,
      ],
    },
    {
      name: 'an extra permissive policy',
      ddl: ['create policy everyone on synthetic_child using (true)'],
      expected: [
        'synthetic_child: permissive policy everyone widens tenant_isolation; make it restrictive',
      ],
    },
    {
      name: 'an extra restrictive policy is fine',
      ddl: [
        'create policy narrower on synthetic_child as restrictive using (phone is not null)',
      ],
      expected: [],
    },
    {
      name: 'a new table with org_id and no RLS at all',
      ddl: ['create table forgotten (org_id uuid not null, id uuid not null)'],
      expected: [
        'forgotten: row-level security is not enabled',
        'forgotten: row-level security is not forced; add a migration with ALTER TABLE forgotten FORCE ROW LEVEL SECURITY',
        'forgotten: policy tenant_isolation is missing',
      ],
    },
    {
      name: 'tactus_app has TRUNCATE',
      ddl: [`grant truncate on synthetic_child to ${ROLES.app}`],
      expected: [`synthetic_child: ${ROLES.app} has TRUNCATE`],
    },
    {
      name: 'tactus_app has REFERENCES on a column',
      ddl: [`grant references (phone) on synthetic_child to ${ROLES.app}`],
      expected: [`synthetic_child: ${ROLES.app} has REFERENCES`],
    },
    {
      name: 'tactus_app has TRIGGER',
      ddl: [`grant trigger on synthetic_child to ${ROLES.app}`],
      expected: [`synthetic_child: ${ROLES.app} has TRIGGER`],
    },
    {
      name: 'tactus_app has CREATE on a schema',
      ddl: [`grant create on schema public to ${ROLES.app}`],
      expected: [`${ROLES.app} has CREATE on schema public`],
    },
  ]) {
    dbTest(`reports ${name}`, async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      for (const statement of ddl) await migrator.query(statement);
      expect(await checkRlsCoverage(migrator)).toEqual(expected);
      expect(await checkRlsCoverage(app)).toEqual(expected);
    });
  }

  dbTest('reports CREATE on the database', async ({ freshDb }) => {
    const { migrator } = await seeded(freshDb);
    await migrator.query(
      `grant create on database ${escapeIdentifier(freshDb.name)} to ${ROLES.app}`,
    );
    expect(await checkRlsCoverage(migrator)).toEqual([
      `${ROLES.app} has CREATE on database ${freshDb.name}`,
    ]);
  });

  dbTest(
    'reports a table owned by tactus_app',
    async ({ tactusTestDb, freshDb }) => {
      const { migrator } = await seeded(freshDb);
      const admin = await connect(
        tactusTestDb,
        tactusTestDb.superuser,
        freshDb.name,
      );
      try {
        await admin.query('create table app_owned (id uuid)');
        await admin.query(`alter table app_owned owner to ${ROLES.app}`);
      } finally {
        await admin.end();
      }
      const problems = await checkRlsCoverage(migrator);
      expect(problems).toContain(`${ROLES.app} owns table app_owned`);
      // An owner holds every privilege, so those are reported too.
      expect(problems).toContain(`app_owned: ${ROLES.app} has TRUNCATE`);
    },
  );
});

dbTest(
  'tables the migrator creates grant tactus_app exactly SELECT, INSERT, UPDATE, DELETE',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await migrator.query('create table plain_table (id uuid)');
    const { rows } = await migrator.query<{ privilege: string }>(
      `select p.privilege from unnest($2::text[]) as p(privilege)
       where has_table_privilege($1, 'plain_table', p.privilege)`,
      [
        ROLES.app,
        [
          'SELECT',
          'INSERT',
          'UPDATE',
          'DELETE',
          'TRUNCATE',
          'REFERENCES',
          'TRIGGER',
          'MAINTAIN',
        ],
      ],
    );
    expect(rows.map((row) => row.privilege)).toEqual([
      'SELECT',
      'INSERT',
      'UPDATE',
      'DELETE',
    ]);
  },
);
