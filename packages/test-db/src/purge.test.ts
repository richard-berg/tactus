import { checkAuditCoverage } from '@tactus/db';
import { connect } from './config.ts';
import type { Client } from 'pg';
import { expect } from 'vitest';
import { asTenant, ORG_A, ORG_B, seedOrgs, withNow } from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const missing = '01920000-0000-7000-8000-000000007f03';
const call = 'select * from public.tactus_purge_org_history($1,$2)';
async function setup(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  const app = await freshDb.app();
  await seedOrgs(migrator);
  for (const tenant of [ORG_A, ORG_B]) {
    await asTenant(migrator, tenant, () =>
      migrator.query(
        `insert into domain_event (org_id,id,type,payload,source,command,seq,xact_id,occurred_at)
      values ($1,$2,'synthetic.item','{}','import','synthetic.record',1,pg_current_xact_id()::text::bigint, public.tactus_now())`,
        [tenant, missing],
      ),
    );
  }
  return { migrator, app };
}
function counts(client: Client, org: string) {
  return asTenant(client, org, async () => {
    const {
      rows: [row],
    } = await client.query<{ events: number; history: number }>(
      `select
      (select count(*)::int from public.domain_event where org_id=$1) events,
      (select count(*)::int from public.audit_log where org_id=$1) history`,
      [org],
    );
    if (!row) throw new Error('missing history counts');
    return row;
  });
}

dbTest(
  'the owner function purges tenant history including the audit of event deletion',
  async ({ freshDb }) => {
    const { app, migrator } = await setup(freshDb);
    const a = await counts(migrator, ORG_A);
    const b = await counts(migrator, ORG_B);
    const result = await asTenant(app, ORG_A, () =>
      app.query(call, [ORG_A, []]),
    );
    expect(result.rows).toEqual([
      { events_deleted: '1', audit_deleted: String(a.history + 1) },
    ]);
    expect(await counts(migrator, ORG_A)).toEqual({ events: 0, history: 0 });
    expect(await counts(migrator, ORG_B)).toEqual(b);
  },
);

dbTest(
  'NULL, unset, mismatched and missing tenants cannot purge history',
  async ({ freshDb }) => {
    const { app, migrator } = await setup(freshDb);
    const before = await counts(migrator, ORG_A);
    await expect(
      withNow(app, () => app.query(call, [ORG_A, []])),
    ).rejects.toMatchObject({ code: 'P0001' });
    for (const [tenant, target] of [
      [ORG_A, null],
      [ORG_B, ORG_A],
      [missing, missing],
    ] as const) {
      await expect(
        asTenant(app, tenant, () => app.query(call, [target, []])),
      ).rejects.toMatchObject({ code: 'P0001' });
    }
    expect(await counts(migrator, ORG_A)).toEqual(before);
  },
);

dbTest(
  'a marker never gives the app direct history deletion rights',
  async ({ freshDb }) => {
    const { app } = await setup(freshDb);
    for (const statement of [
      'delete from public.audit_log where org_id=$1',
      'delete from public.domain_event where org_id=$1',
    ]) {
      await expect(
        asTenant(app, ORG_A, async () => {
          await app.query("select set_config('tactus.purge_org',$1,true)", [
            ORG_A,
          ]);
          await app.query(statement, [ORG_A]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }
  },
);

dbTest(
  'kept history survives and the marker clears before returning to the caller',
  async ({ freshDb }) => {
    const { migrator } = await setup(freshDb);
    await expect(
      asTenant(migrator, ORG_A, async () => {
        await migrator.query(call, [ORG_A, ['org_settings']]);
        const rows = await migrator.query(
          'select distinct table_name from audit_log where org_id=$1',
          [ORG_A],
        );
        expect(rows.rows).toEqual([{ table_name: 'org_settings' }]);
        await migrator.query('delete from audit_log where org_id=$1', [ORG_A]);
      }),
    ).rejects.toMatchObject({ code: 'P0001' });
  },
);

dbTest(
  'the migrator marker must match the current tenant and cannot cross RLS',
  async ({ freshDb }) => {
    const { migrator } = await setup(freshDb);
    const before = await counts(migrator, ORG_B);
    const remove = (marker: string) =>
      asTenant(migrator, ORG_A, async () => {
        await migrator.query("select set_config('tactus.purge_org',$1,true)", [
          marker,
        ]);
        return migrator.query('delete from audit_log where org_id=$1', [ORG_A]);
      });
    await expect(remove(ORG_B)).rejects.toMatchObject({ code: 'P0001' });
    expect((await remove(ORG_A)).rowCount).toBeGreaterThan(0);
    expect(await counts(migrator, ORG_B)).toEqual(before);
  },
);

dbTest(
  'coverage detects a changed owner on the history function',
  async ({ freshDb, tactusTestDb }) => {
    const admin = await connect(
      tactusTestDb,
      tactusTestDb.superuser,
      freshDb.name,
    );
    try {
      await admin.query('begin');
      await admin.query(
        'alter function public.tactus_purge_org_history(uuid,text[]) owner to current_user',
      );
      expect(await checkAuditCoverage(admin)).toContain(
        'public.tactus_purge_org_history(uuid,text[]) must be owned by tactus_migrator',
      );
    } finally {
      await admin.query('rollback');
      await admin.end();
    }
  },
);

dbTest(
  'the marker cannot permit audit updates, global deletes or truncation even after re-grants',
  async ({ freshDb }) => {
    const { migrator } = await setup(freshDb);
    await migrator.query(
      'grant update,truncate on audit_log to tactus_migrator',
    );
    await migrator.query(
      'grant delete,truncate on global_audit_log to tactus_migrator',
    );
    for (const statement of [
      "update audit_log set op='delete'",
      'delete from global_audit_log',
      'truncate audit_log',
      'truncate global_audit_log',
    ]) {
      await expect(
        asTenant(migrator, ORG_A, async () => {
          await migrator.query(
            "select set_config('tactus.purge_org',$1,true)",
            [ORG_A],
          );
          await migrator.query(statement);
        }),
      ).rejects.toMatchObject({ code: 'P0001' });
    }
  },
);
