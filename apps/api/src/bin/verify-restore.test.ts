import { FixedClock } from '@tactus/clock';
import { schema } from '@tactus/db';
import { POLICY_KINDS } from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  ORG_B_PEOPLE,
  PERSON_UNLINKED,
  seedOrgs,
  seedSyntheticRows,
  syntheticSchema,
  SYNTHETIC_NOW,
  withNow,
} from '@tactus/test-db/fixtures';
import { escapeIdentifier, type Client } from 'pg';
import { expect } from 'vitest';
import { runVerifyRestore } from './verify-restore.ts';

const clock = new FixedClock(SYNTHETIC_NOW);
const secret = canary('private-note');
const tableCount =
  Object.keys(schema).length + Object.keys(syntheticSchema).length;

async function seed(client: Client) {
  await seedOrgs(client);
  await createSyntheticTables(client);
  await seedSyntheticRows(client);
  await asTenant(client, ORG_B, () =>
    client.query(
      'update synthetic_child set private_note = $1 where org_id = $2',
      [secret, ORG_B],
    ),
  );
}

// Keep the source clone immutable after seeding. Each verifier gets a new
// connection to it and a disposable second clone for the damaged restore.
const restoreTest = dbTest
  .extend('baseline', { scope: 'file' }, async ({ fileDb }) => {
    await seed(await fileDb.migrator());
    return fileDb;
  })
  .extend('pair', async ({ baseline, freshDb }) => {
    const restored = await freshDb.migrator();
    await seed(restored);
    return { source: await baseline.migrator(), restored };
  });

async function verify(
  pair: { source: Client; restored: Client },
  status: 0 | 1,
  schemaOnly = false,
) {
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  expect(await runVerifyRestore({ ...pair, logger, clock, schemaOnly })).toBe(
    status,
  );
  expectNoCanaries(logs.text(), [secret, ORG_A, ORG_B]);
  expect(logs.text()).not.toMatch(/postgres(?:ql)?:\/\//i);
  for (const client of [pair.source, pair.restored]) {
    expect(
      (await client.query('select public.tactus_org_id() is null as cleared'))
        .rows,
    ).toEqual([{ cleared: true }]);
  }
  return logs.records();
}

restoreTest(
  'checks every public table in two identical synthetic databases',
  async ({ pair }) => {
    const result = await verify(pair, 0);
    // 16 product rows, two policy sets, ten synthetic rows, an audit of
    // each insert and another two audits for the canary updates.
    const rows = 2 * (16 + 2 * POLICY_KINDS.length + 10) + 2;
    expect(result).toMatchObject([
      { msg: 'restore verified', tables: tableCount, rows, skipped: 0 },
    ]);
  },
);

for (const [change, sql, value, extra] of [
  [
    'an extra migration',
    'insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, 1)',
    secret,
    1,
  ],
  [
    'a changed hash',
    'update drizzle.__drizzle_migrations set hash = $1 where id = (select min(id) from drizzle.__drizzle_migrations)',
    secret,
    0,
  ],
  [
    'a changed timestamp',
    'update drizzle.__drizzle_migrations set created_at = created_at + $1 where id = (select min(id) from drizzle.__drizzle_migrations)',
    1,
    0,
  ],
] as const) {
  restoreTest(
    `checks the entire migration journal for ${change}`,
    async ({ pair }) => {
      const table = 'drizzle.__drizzle_migrations';
      const journal = await pair.restored.query(
        'select 1 from drizzle.__drizzle_migrations',
      );
      const source = journal.rows.length;
      await pair.restored.query(sql, [value]);
      expect(await verify(pair, 1, true)).toMatchObject([
        { msg: 'restore mismatch', table, source, restored: source + extra },
      ]);
    },
  );
}

restoreTest(
  'rejects a journal that hides an extra migration under FORCE on either side, even in schema-only mode',
  async ({ pair }) => {
    const { source, restored } = pair;
    await restored.query(
      'insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, 1)',
      [secret],
    );
    await restored.query(
      'alter table drizzle.__drizzle_migrations enable row level security',
    );
    await restored.query(
      'alter table drizzle.__drizzle_migrations force row level security',
    );
    await restored.query(
      'create policy hide_extra on drizzle.__drizzle_migrations for select using (created_at <> 1)',
    );
    const visible =
      'select hash, created_at from drizzle.__drizzle_migrations order by id';
    expect((await restored.query(visible)).rows).toEqual(
      (await source.query(visible)).rows,
    );
    const msg = 'restore migration journal check failed';
    expect(await verify(pair, 1, true)).toMatchObject([
      { msg, source: 0, restored: 1 },
    ]);
    expect(
      await verify({ source: restored, restored: source }, 1, true),
    ).toMatchObject([{ msg, source: 1, restored: 0 }]);
  },
);

restoreTest(
  'rejects a view that returns the same migration rows',
  async ({ pair }) => {
    await pair.restored.query(
      'alter table drizzle.__drizzle_migrations rename to original',
    );
    await pair.restored.query(
      'create view drizzle.__drizzle_migrations as select * from drizzle.original',
    );
    expect(await verify(pair, 1, true)).toMatchObject([
      { msg: 'restore migration journal check failed', source: 0, restored: 1 },
    ]);
  },
);

restoreTest(
  'rejects a public parent with rows inherited from outside the public inventory',
  async ({ pair }) => {
    await pair.restored.query(
      'create table drizzle.child () inherits (public.synthetic_person)',
    );
    await pair.restored.query(
      'insert into drizzle.child (id, display_name) values ($1, $2)',
      ['01920000-0000-7000-8000-000000007f02', 'Synthetic Three'],
    );
    expect(await verify(pair, 1)).toMatchObject([
      { msg: 'restore table inventory failed' },
    ]);
  },
);

restoreTest(
  'refuses partitioned tables even if their public names and audit coverage match',
  async ({ pair }) => {
    await pair.restored.query(
      'alter table public.synthetic_person set schema drizzle',
    );
    await pair.restored.query(
      'create table public.synthetic_person (like drizzle.synthetic_person) partition by hash (id)',
    );
    await pair.restored.query(
      'create trigger audit after insert or update or delete on public.synthetic_person for each row execute function public.tactus_audit()',
    );
    await pair.restored.query(
      'create trigger audit_no_truncate before truncate on public.synthetic_person execute function public.tactus_audit_immutable()',
    );
    expect(await verify(pair, 1, true)).toMatchObject([
      { msg: 'restore table inventory failed' },
    ]);
  },
);

restoreTest(
  'reports the missing global row before the resulting audit difference',
  async ({ pair }) => {
    await withNow(pair.restored, () =>
      pair.restored.query('delete from person where id = $1', [
        PERSON_UNLINKED,
      ]),
    );
    expect(await verify(pair, 1)).toMatchObject([
      { msg: 'restore mismatch', table: 'person', source: 3, restored: 2 },
    ]);
    expect(await verify(pair, 0, true)).toMatchObject([
      { msg: 'restore verified', tables: 0, rows: 0, skipped: tableCount },
    ]);
  },
);

restoreTest(
  'counts within each org under FORCE and detects a deleted org-B row',
  async ({ pair }) => {
    await asTenant(pair.restored, ORG_B, () =>
      pair.restored.query(
        'delete from org_person where org_id = $1 and id = $2',
        [ORG_B, ORG_B_PEOPLE[1]?.id],
      ),
    );
    expect(await verify(pair, 1)).toMatchObject([
      { msg: 'restore mismatch', table: 'org_person', source: 2, restored: 1 },
    ]);
  },
);

for (const [damage, msg] of [
  [
    'alter table synthetic_parent no force row level security',
    'restore RLS coverage failed',
  ],
  ['drop trigger audit on synthetic_child', 'restore audit coverage failed'],
] as const) {
  restoreTest(
    `rejects damage even in schema-only mode: ${damage}`,
    async ({ pair }) => {
      // Damage is confined to the disposable clone's synthetic tables.
      await pair.restored.query(damage);
      expect(await verify(pair, 1, true)).toMatchObject([
        { msg, source: 0, restored: 1 },
      ]);
    },
  );
}

restoreTest(
  'refuses a restrictive policy that could hide a missing tenant',
  async ({ pair }) => {
    await pair.restored.query(
      'create policy hide_rows on synthetic_parent as restrictive for select using (false)',
    );
    expect(await verify(pair, 1)).toMatchObject([
      { msg: 'restore table inventory failed' },
    ]);
  },
);

restoreTest(
  'compares empty tables and keeps arbitrary catalog names out of logs',
  async ({ pair }) => {
    const name = escapeIdentifier(`postgres://u:${secret}@host.test`);
    await pair.restored.query(
      `alter table synthetic_membership rename to ${name}`,
    );
    expect(await verify(pair, 1)).toMatchObject([
      { msg: 'restore table inventory failed' },
    ]);
  },
);

restoreTest(
  'leaves an existing caller transaction untouched',
  async ({ pair }) => {
    await pair.restored.query('begin');
    try {
      expect(await verify(pair, 1)).toMatchObject([
        { msg: 'restore verification failed' },
      ]);
      expect(pair.restored.getTransactionStatus()).toBe('T');
      expect(pair.source.getTransactionStatus()).toBe('I');
    } finally {
      await pair.restored.query('rollback');
    }
  },
);

restoreTest(
  'refuses the app role and two connections to the same database',
  async ({ pair, freshDb }) => {
    expect(
      await verify({ ...pair, restored: await freshDb.app() }, 1),
    ).toMatchObject([
      { msg: 'restore migrator posture failed', source: 0, restored: 1 },
    ]);
    expect(
      await verify({ ...pair, source: await freshDb.migrator() }, 1),
    ).toMatchObject([{ msg: 'restore verification failed' }]);
  },
);
