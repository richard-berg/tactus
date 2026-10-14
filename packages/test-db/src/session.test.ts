import {
  type SessionContext,
  SESSION_SETTINGS,
  setSessionContext,
} from '@tactus/db';
import type { ClientBase } from 'pg';
import { expect } from 'vitest';
import { dbTest } from './index.ts';

const ORG_A = '01920000-0000-7000-8000-00000000000a';
const ORG_B = '01920000-0000-7000-8000-00000000000b';
const PERSON = '01920000-0000-7000-8000-0000000000a1';

const context: SessionContext = {
  orgId: ORG_A,
  actor: { kind: 'person', id: PERSON },
  requestId: 'req-1',
};

async function readSettings(client: ClientBase) {
  const { rows } = await client.query(
    `select coalesce(current_setting($1, true), '') as "orgId",
       coalesce(current_setting($2, true), '') as "actorKind",
       coalesce(current_setting($3, true), '') as "actorId",
       coalesce(current_setting($4, true), '') as "requestId"`,
    [
      SESSION_SETTINGS.orgId,
      SESSION_SETTINGS.actorKind,
      SESSION_SETTINGS.actorId,
      SESSION_SETTINGS.requestId,
    ],
  );
  return rows[0] as Record<string, string>;
}

const unset = { orgId: '', actorKind: '', actorId: '', requestId: '' };

for (const end of ['commit', 'rollback']) {
  dbTest(`setSessionContext lasts until ${end}`, async ({ freshDb }) => {
    const app = await freshDb.app();
    await app.query('begin');
    await setSessionContext(app, context);
    expect(await readSettings(app)).toEqual({
      orgId: ORG_A,
      actorKind: 'person',
      actorId: PERSON,
      requestId: 'req-1',
    });
    await app.query(end);
    expect(await readSettings(app)).toEqual(unset);
  });
}

dbTest('setSessionContext sends values as bound parameters', async ({ db }) => {
  const hostile = `x', true); drop table pg_class; --"`;
  await setSessionContext(db, {
    orgId: hostile,
    actor: { kind: 'credential', id: hostile },
  });
  expect(await readSettings(db)).toEqual({
    orgId: hostile,
    actorKind: 'credential',
    actorId: hostile,
    requestId: '',
  });
});

dbTest(
  'row-level security keyed on the session tenant applies to the app role',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await migrator.query(`
      create table scratch (org_id uuid not null, note text not null);
      insert into scratch values ('${ORG_A}', 'a'), ('${ORG_B}', 'b');
      alter table scratch enable row level security;
      alter table scratch force row level security;
      create policy tenant on scratch
        using (org_id = current_setting('tactus.org_id')::uuid)
        with check (org_id = current_setting('tactus.org_id')::uuid);
      grant select, insert on scratch to tactus_app;`);

    const app = await freshDb.app();
    await app.query('begin');
    await setSessionContext(app, context);
    const { rows } = await app.query('select org_id, note from scratch');
    expect(rows).toEqual([{ org_id: ORG_A, note: 'a' }]);
    await expect(
      app.query(`insert into scratch values ($1, 'leak')`, [ORG_B]),
    ).rejects.toThrow(/row-level security/);
    await app.query('rollback');
  },
);
