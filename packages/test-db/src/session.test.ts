import { Temporal } from '@tactus/clock';
import {
  type SessionContext,
  SESSION_SETTINGS,
  setSessionContext,
} from '@tactus/db';
import type { ClientBase } from 'pg';
import { expect, expectTypeOf, test } from 'vitest';
import { dbTest } from './index.ts';

const ORG_A = '01920000-0000-7000-8000-00000000000a';
const ORG_B = '01920000-0000-7000-8000-00000000000b';
const PERSON = '01920000-0000-7000-8000-0000000000a1';
const REQUEST = '01920000-0000-7000-8000-0000000000f1';
// Nanoseconds, so the test shows they're truncated to Postgres's microseconds.
const NOW = Temporal.Instant.from('2026-10-31T12:34:56.123456789Z');
const NOW_SETTING = '2026-10-31 12:34:56.123456+00';

const context: SessionContext = {
  orgId: ORG_A,
  actor: { kind: 'person', id: PERSON },
  requestId: REQUEST,
  now: NOW,
};

async function readSettings(client: ClientBase) {
  const { rows } = await client.query(
    `select coalesce(current_setting($1, true), '') as "orgId",
       coalesce(current_setting($2, true), '') as "actorKind",
       coalesce(current_setting($3, true), '') as "actorId",
       coalesce(current_setting($4, true), '') as "requestId",
       coalesce(current_setting($5, true), '') as "now",
       coalesce(current_setting($6, true), '') as "actorPurpose"`,
    [
      SESSION_SETTINGS.orgId,
      SESSION_SETTINGS.actorKind,
      SESSION_SETTINGS.actorId,
      SESSION_SETTINGS.requestId,
      SESSION_SETTINGS.now,
      SESSION_SETTINGS.actorPurpose,
    ],
  );
  return rows[0] as Record<string, string>;
}

const unset = {
  orgId: '',
  actorKind: '',
  actorId: '',
  requestId: '',
  now: '',
  actorPurpose: '',
};

for (const end of ['commit', 'rollback']) {
  dbTest(`setSessionContext lasts until ${end}`, async ({ freshDb }) => {
    const app = await freshDb.app();
    await app.query('begin');
    await setSessionContext(app, context);
    expect(await readSettings(app)).toEqual({
      orgId: ORG_A,
      actorKind: 'person',
      actorId: PERSON,
      requestId: REQUEST,
      now: NOW_SETTING,
      actorPurpose: '',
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
    requestId: hostile,
    now: NOW,
  });
  expect(await readSettings(db)).toEqual({
    orgId: hostile,
    actorKind: 'credential',
    actorId: hostile,
    requestId: hostile,
    now: NOW_SETTING,
    actorPurpose: '',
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

dbTest(
  'setSessionContext sets an anonymous actor with no actor ID',
  async ({ db }) => {
    await setSessionContext(db, {
      orgId: ORG_A,
      actor: { kind: 'anonymous' },
      requestId: REQUEST,
      now: NOW,
    });
    expect(await readSettings(db)).toEqual({
      orgId: ORG_A,
      actorKind: 'anonymous',
      actorId: '',
      requestId: REQUEST,
      now: NOW_SETTING,
      actorPurpose: '',
    });
  },
);

test('SessionContext requires now, and a request ID for an anonymous actor', () => {
  expectTypeOf({
    orgId: ORG_A,
    actor: { kind: 'person' as const, id: PERSON },
  }).not.toExtend<SessionContext>();
  expectTypeOf({
    orgId: ORG_A,
    actor: { kind: 'anonymous' as const },
    now: NOW,
  }).not.toExtend<SessionContext>();
  expectTypeOf({
    orgId: ORG_A,
    actor: { kind: 'anonymous' as const },
    requestId: REQUEST,
    now: NOW,
  }).toExtend<SessionContext>();
  expectTypeOf(context).toExtend<SessionContext>();
});
