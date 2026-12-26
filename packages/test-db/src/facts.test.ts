import { FixedClock, Temporal } from '@tactus/clock';
import {
  activeAt,
  checkAuditCoverage,
  checkRlsCoverage,
  checkRolePosture,
  checkTimeRangeCoverage,
  closeFact,
  dataClass,
  instantRange,
  isFactOverlap,
  openFact,
  overlaps,
  replaceFact,
  tenantTable,
  uuidv7,
  VALID_DURING_CHECK,
  type DbExecutor,
} from '@tactus/db';
import { asc, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect, text, uuid } from 'drizzle-orm/pg-core';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  applyFactRecipe,
  asTenant,
  createSyntheticTables,
  createTables,
  ORG_A,
  ORG_B,
  seedSyntheticRows,
  syntheticRows,
  syntheticSchema,
} from './fixtures/index.ts';
import { dbTest } from './index.ts';
import { describeNoOverlap } from './no-overlap.ts';

const { syntheticMembership: membership } = syntheticSchema;
const [PARENT_A1, PARENT_A2, PARENT_B1] = syntheticRows.parents.map(
  (p) => p.id,
) as [string, string, string, string];

const at = (iso: string) => Temporal.Instant.from(iso);
const T1 = at('2026-02-01T10:00:00.000001Z');
const T2 = at('2026-04-01T10:00:00.000002Z');
const T3 = at('2026-06-01T10:00:00.000003Z');
const T4 = at('2026-08-01T10:00:00.000004Z');
const id = (n: number) =>
  `01920000-0000-7000-8000-0000000003${String(n).padStart(2, '0')}`;

async function seeded(freshDb: {
  migrator(): Promise<Client>;
  app(): Promise<Client>;
}) {
  const migrator = await freshDb.migrator();
  await createSyntheticTables(migrator);
  await seedSyntheticRows(migrator);
  const app = await freshDb.app();
  return { migrator, app, db: drizzle({ client: app }) };
}

/** Runs `fn` as the app in ORG_A's tenant, and commits. */
const inOrgA = <T>(app: Client, fn: () => Promise<T>) =>
  asTenant(app, ORG_A, fn);

async function facts(app: Client, db: DbExecutor) {
  const rows = await inOrgA(app, () =>
    db
      .select({
        id: membership.id,
        parentId: membership.parentId,
        label: membership.label,
        validDuring: membership.validDuring,
      })
      .from(membership)
      .orderBy(asc(membership.id)),
  );
  return rows.map((r) => ({
    id: r.id,
    parentId: r.parentId,
    label: r.label,
    from: r.validDuring.from.toString(),
    to: r.validDuring.to?.toString() ?? null,
  }));
}

describeNoOverlap('synthetic_membership', {
  table: 'synthetic_membership',
  async setup(migrator) {
    await createSyntheticTables(migrator);
    await seedSyntheticRows(migrator);
  },
  keys: [{ parent_id: PARENT_A1 }, { parent_id: PARENT_A2 }],
  otherOrgKey: { parent_id: PARENT_B1 },
  async insert(app, row) {
    await drizzle({ client: app })
      .insert(membership)
      .values({
        orgId: row.orgId,
        id: row.id,
        parentId: row.key['parent_id'] as string,
        label: 'member',
        validDuring: row.validDuring,
      });
  },
  otherColumn: { name: 'label', value: 'changed' },
});

describe('the migrated template', () => {
  dbTest(
    'passes checkTimeRangeCoverage(), checkRlsCoverage(), and checkAuditCoverage(), with btree_gist installed by the migrator',
    async ({ db, freshDb }) => {
      const migrator = await freshDb.migrator();
      for (const client of [db, migrator]) {
        expect(await checkTimeRangeCoverage(client)).toEqual([]);
        expect(await checkRlsCoverage(client)).toEqual([]);
        expect(await checkAuditCoverage(client)).toEqual([]);
      }
      expect(await checkRolePosture(migrator, 'migrator')).toEqual([]);
      expect(await checkRolePosture(await freshDb.app(), 'app')).toEqual([]);
      const { rows } = await db.query<{ owner: string }>(
        `select extowner::regrole::text as owner from pg_extension where extname = 'btree_gist'`,
      );
      expect(rows).toEqual([{ owner: 'tactus_migrator' }]);
    },
  );

  dbTest(
    'the synthetic fact table passes the coverage check',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      expect(await checkTimeRangeCoverage(migrator)).toEqual([]);
      const { rows } = await migrator.query<{ definition: string }>(
        `select pg_get_constraintdef(oid) as definition from pg_constraint
       where conname = 'synthetic_membership_valid_during_check'`,
      );
      expect(rows).toEqual([{ definition: VALID_DURING_CHECK }]);
    },
  );
});

describe('activeAt() and overlaps()', () => {
  test('render a bound parameter with a literal cast', () => {
    const dialect = new PgDialect();
    expect(
      dialect.sqlToQuery(activeAt(membership.validDuring, T1)),
    ).toMatchObject({
      sql: '"synthetic_membership"."valid_during" @> $1::timestamptz',
      params: ['2026-02-01 10:00:00.000001+00'],
    });
    expect(
      dialect.sqlToQuery(
        overlaps(membership.validDuring, { from: T1, to: T2 }),
      ),
    ).toMatchObject({
      sql: '"synthetic_membership"."valid_during" && $1::tstzrange',
      params: [
        '["2026-02-01 10:00:00.000001+00","2026-04-01 10:00:00.000002+00")',
      ],
    });
  });

  dbTest(
    'select facts by instant and by range, half-open',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      await inOrgA(app, async () => {
        await openFact(db, membership, {
          orgId: ORG_A,
          id: id(1),
          parentId: PARENT_A1,
          label: 'x',
          validDuring: { from: T1, to: T2 },
        });
        await openFact(db, membership, {
          orgId: ORG_A,
          id: id(2),
          parentId: PARENT_A1,
          label: 'y',
          validDuring: { from: T2, to: null },
        });
        await openFact(db, membership, {
          orgId: ORG_A,
          id: id(3),
          parentId: PARENT_A2,
          label: 'z',
          validDuring: { from: T3, to: T4 },
        });
      });
      const select = (where: ReturnType<typeof activeAt>) =>
        inOrgA(app, () =>
          db
            .select({ id: membership.id })
            .from(membership)
            .where(where)
            .orderBy(asc(membership.id)),
        );
      const between = T1.add({ hours: 1 });
      expect(await select(activeAt(membership.validDuring, between))).toEqual([
        { id: id(1) },
      ]);
      // T2 is fact 1's (excluded) upper bound and fact 2's (included) start.
      expect(await select(activeAt(membership.validDuring, T2))).toEqual([
        { id: id(2) },
      ]);
      expect(
        await select(
          overlaps(membership.validDuring, {
            from: between,
            to: T3.add({ hours: 1 }),
          }),
        ),
      ).toEqual([{ id: id(1) }, { id: id(2) }, { id: id(3) }]);
      expect(
        await select(overlaps(membership.validDuring, { from: T4, to: null })),
      ).toEqual([{ id: id(2) }]);

      // An SQL expression as `at` correlates with an outer query.
      const correlated = await inOrgA(app, () =>
        db.execute<{ id: string }>(
          sql`select o.id from synthetic_membership o where exists (
              select from synthetic_membership i
              where i.parent_id = o.parent_id and i.id <> o.id
                and ${activeAt(sql`i.valid_during`, sql`lower(o.valid_during) - interval '1 microsecond'`)}) order by o.id`,
        ),
      );
      expect(correlated.rows).toEqual([{ id: id(2) }]);
    },
  );
});

describe('openFact(), closeFact(), and replaceFact()', () => {
  dbTest(
    'openFact() inserts the given range and refuses an overlap',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      await inOrgA(app, () =>
        openFact(db, membership, {
          orgId: ORG_A,
          id: id(1),
          parentId: PARENT_A1,
          label: 'x',
          validDuring: { from: T1, to: T3 },
        }),
      );
      const error: unknown = await inOrgA(app, () =>
        openFact(db, membership, {
          orgId: ORG_A,
          id: id(2),
          parentId: PARENT_A1,
          label: 'y',
          validDuring: { from: T2, to: null },
        }),
      ).catch((e: unknown) => e);
      expect(isFactOverlap(error)).toBe(true);
      expect(await facts(app, db)).toEqual([
        {
          id: id(1),
          parentId: PARENT_A1,
          label: 'x',
          from: T1.toString(),
          to: T3.toString(),
        },
      ]);
    },
  );

  dbTest(
    'closeFact() closes, deletes a not-yet-started fact, or does nothing',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      expect(
        await inOrgA(app, () => closeFact(db, membership, { key, at: T2 })),
      ).toEqual({ closedId: null, deletedIds: [] });

      await inOrgA(app, async () => {
        await openFact(db, membership, {
          ...key,
          id: id(1),
          label: 'old',
          validDuring: { from: T1, to: T2 },
        });
        await openFact(db, membership, {
          ...key,
          id: id(2),
          label: 'open',
          validDuring: { from: T2, to: null },
        });
      });
      expect(
        await inOrgA(app, () => closeFact(db, membership, { key, at: T3 })),
      ).toEqual({ closedId: id(2), deletedIds: [] });
      expect(await facts(app, db)).toEqual([
        {
          id: id(1),
          parentId: PARENT_A1,
          label: 'old',
          from: T1.toString(),
          to: T2.toString(),
        },
        {
          id: id(2),
          parentId: PARENT_A1,
          label: 'open',
          from: T2.toString(),
          to: T3.toString(),
        },
      ]);

      await inOrgA(app, () =>
        openFact(db, membership, {
          ...key,
          id: id(3),
          label: 'future',
          validDuring: { from: T4, to: null },
        }),
      );
      expect(
        await inOrgA(app, () => closeFact(db, membership, { key, at: T4 })),
      ).toEqual({ closedId: null, deletedIds: [id(3)] });
      expect((await facts(app, db)).map((f) => f.id)).toEqual([id(1), id(2)]);
    },
  );

  dbTest(
    'replaceFact() closes and opens, skips no-ops, opens from nothing, and splices later facts',
    async ({ freshDb }) => {
      const { migrator, app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      const replace = (at: Temporal.Instant, n: number, label: string) =>
        inOrgA(app, () =>
          replaceFact(db, membership, {
            key,
            at,
            id: id(n),
            values: { label },
          }),
        );

      expect(await replace(T1, 1, 'soprano')).toEqual({
        changed: true,
        closedId: null,
        deletedIds: [],
      });
      expect(await replace(T2, 2, 'alto')).toEqual({
        changed: true,
        closedId: id(1),
        deletedIds: [],
      });

      const audits = async () =>
        (
          await asTenant(migrator, ORG_A, () =>
            migrator.query(
              `select count(*)::int as n from audit_log where table_name = 'synthetic_membership'`,
            ),
          )
        ).rows[0] as { n: number };
      const before = await audits();
      expect(await replace(T3, 3, 'alto')).toEqual({
        changed: false,
        closedId: null,
        deletedIds: [],
      });
      expect(await audits()).toEqual(before);

      // A move scheduled for later, then "from now on" at an earlier instant: the later fact goes.
      await inOrgA(app, () =>
        openFact(db, membership, {
          ...key,
          id: id(9),
          label: 'tenor',
          validDuring: { from: T4, to: null },
        }).catch(() => undefined),
      );
      expect(await replace(T3, 4, 'bass')).toMatchObject({
        changed: true,
        closedId: id(2),
      });
      expect(await facts(app, db)).toEqual([
        {
          id: id(1),
          parentId: PARENT_A1,
          label: 'soprano',
          from: T1.toString(),
          to: T2.toString(),
        },
        {
          id: id(2),
          parentId: PARENT_A1,
          label: 'alto',
          from: T2.toString(),
          to: T3.toString(),
        },
        {
          id: id(4),
          parentId: PARENT_A1,
          label: 'bass',
          from: T3.toString(),
          to: null,
        },
      ]);
    },
  );

  dbTest(
    'replaceFact() deletes later closed and open facts (splice)',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      await inOrgA(app, async () => {
        await openFact(db, membership, {
          ...key,
          id: id(1),
          label: 'now',
          validDuring: { from: T1, to: T2 },
        });
        await openFact(db, membership, {
          ...key,
          id: id(2),
          label: 'scheduled',
          validDuring: { from: T3, to: T4 },
        });
        await openFact(db, membership, {
          ...key,
          id: id(3),
          label: 'later',
          validDuring: { from: T4, to: null },
        });
      });
      const result = await inOrgA(app, () =>
        replaceFact(db, membership, {
          key,
          at: T2,
          id: id(5),
          values: { label: 'override' },
        }),
      );
      expect(result).toEqual({
        changed: true,
        closedId: null,
        deletedIds: [id(3), id(2)],
      });
      expect((await facts(app, db)).map((f) => [f.id, f.from, f.to])).toEqual([
        [id(1), T1.toString(), T2.toString()],
        [id(5), T2.toString(), null],
      ]);
    },
  );

  dbTest(
    'replaceFact() inside a closed fact fails with 23P01',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      await inOrgA(app, () =>
        openFact(db, membership, {
          ...key,
          id: id(1),
          label: 'past',
          validDuring: { from: T1, to: T3 },
        }),
      );
      const error: unknown = await inOrgA(app, () =>
        replaceFact(db, membership, {
          key,
          at: T2,
          id: id(2),
          values: { label: 'x' },
        }),
      ).catch((e: unknown) => e);
      expect(isFactOverlap(error)).toBe(true);
    },
  );

  dbTest(
    'two concurrent replaceFact() calls: one succeeds, one fails with 23P01',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      await inOrgA(app, () =>
        openFact(db, membership, {
          ...key,
          id: id(1),
          label: 'start',
          validDuring: { from: T1, to: null },
        }),
      );

      const second = await freshDb.app();
      const db2 = drizzle({ client: second });
      await app.query('begin');
      await app.query(
        `select set_config('tactus.org_id', $1, true), set_config('tactus.actor_kind', 'person', true),
      set_config('tactus.actor_id', '01920000-0000-7000-8000-0000000000e1', true),
      set_config('tactus.now', '2026-10-31 12:34:56.123456+00', true)`,
        [ORG_A],
      );
      await replaceFact(db, membership, {
        key,
        at: T2,
        id: id(2),
        values: { label: 'first' },
      });

      const racing = asTenant(second, ORG_A, () =>
        replaceFact(db2, membership, {
          key,
          at: T2,
          id: id(3),
          values: { label: 'second' },
        }),
      ).catch((e: unknown) => e);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await app.query('commit');
      expect(isFactOverlap(await racing)).toBe(true);

      const open = (await facts(app, db)).filter((f) => f.to === null);
      expect(open.map((f) => f.label)).toEqual(['first']);
    },
  );

  dbTest(
    'nanosecond instants are truncated consistently: adjacent, no gap',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      const precise = at('2026-05-05T05:05:05.123456789Z');
      await inOrgA(app, async () => {
        await replaceFact(db, membership, {
          key,
          at: T1,
          id: id(1),
          values: { label: 'a' },
        });
        await replaceFact(db, membership, {
          key,
          at: precise,
          id: id(2),
          values: { label: 'b' },
        });
      });
      const [first, second] = await facts(app, db);
      expect(first?.to).toBe('2026-05-05T05:05:05.123456Z');
      expect(second?.from).toBe('2026-05-05T05:05:05.123456Z');
      expect(
        await inOrgA(app, () =>
          db
            .select({ id: membership.id })
            .from(membership)
            .where(activeAt(membership.validDuring, precise)),
        ),
      ).toEqual([{ id: id(2) }]);
    },
  );

  dbTest(
    'the helpers work on a Drizzle transaction as well as a database',
    async ({ freshDb }) => {
      const { app, db } = await seeded(freshDb);
      const key = { orgId: ORG_A, parentId: PARENT_A1 };
      await inOrgA(app, () =>
        db.transaction(async (tx) => {
          await replaceFact(tx, membership, {
            key,
            at: T1,
            id: id(1),
            values: { label: 'tx' },
          });
          await closeFact(tx, membership, { key, at: T2 });
        }),
      );
      expect((await facts(app, db)).map((f) => [f.label, f.to])).toEqual([
        ['tx', T2.toString()],
      ]);
      expect(uuidv7(new FixedClock(T1))).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});

describe('checkTimeRangeCoverage() reports', () => {
  const throwaway = tenantTable('throwaway_fact', {
    keyId: dataClass('directory', uuid('key_id').notNull()),
    note: dataClass('directory', text('note')),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
  });

  async function made(freshDb: { migrator(): Promise<Client> }) {
    const migrator = await freshDb.migrator();
    await createTables(migrator, { throwaway });
    await applyFactRecipe(migrator, 'throwaway_fact', ['key_id']);
    expect(await checkTimeRangeCoverage(migrator)).toEqual([]);
    return migrator;
  }

  const t = 'throwaway_fact';
  for (const { name, ddl, expected } of [
    {
      name: 'a missing check',
      ddl: [`alter table ${t} drop constraint ${t}_valid_during_check`],
      expected: [`${t}: constraint ${t}_valid_during_check is missing`],
    },
    {
      name: 'a missing exclusion constraint',
      ddl: [`alter table ${t} drop constraint ${t}_no_overlap`],
      expected: [`${t}: constraint ${t}_no_overlap is missing`],
    },
    {
      name: 'a partial exclusion constraint',
      ddl: [
        `alter table ${t} drop constraint ${t}_no_overlap`,
        `alter table ${t} add constraint ${t}_no_overlap exclude using gist (org_id with =, key_id with =, valid_during with &&) where (note is not null)`,
      ],
      expected: [`${t}: constraint ${t}_no_overlap must not be partial`],
    },
    {
      name: 'an exclusion constraint without org_id',
      ddl: [
        `alter table ${t} drop constraint ${t}_no_overlap`,
        `alter table ${t} add constraint ${t}_no_overlap exclude using gist (key_id with =, valid_during with &&)`,
      ],
      expected: [
        `${t}: constraint ${t}_no_overlap must begin with org_id WITH =`,
      ],
    },
    {
      name: '&& on a key column',
      ddl: [
        `alter table ${t} drop constraint ${t}_no_overlap`,
        `alter table ${t} add constraint ${t}_no_overlap exclude using gist (org_id with =, valid_during with &&, valid_during with &&)`,
      ],
      expected: [
        `${t}: constraint ${t}_no_overlap must compare its key columns WITH =`,
      ],
    },
    {
      name: 'a nullable key column',
      ddl: [
        `alter table ${t} drop constraint ${t}_no_overlap`,
        `alter table ${t} add constraint ${t}_no_overlap exclude using gist (org_id with =, note with =, valid_during with &&)`,
      ],
      expected: [
        `${t}: constraint ${t}_no_overlap key column note must be NOT NULL`,
      ],
    },
    {
      name: 'a missing guard',
      ddl: [`drop trigger fact_guard on ${t}`],
      expected: [
        `${t}: trigger fact_guard is missing; add the fact recipe ("Time-ranged facts" in packages/db/README.md)`,
      ],
    },
    {
      name: 'a disabled guard',
      ddl: [`alter table ${t} disable trigger fact_guard`],
      expected: [`${t}: trigger fact_guard is disabled`],
    },
    {
      name: 'an AFTER guard',
      ddl: [
        `drop trigger fact_guard on ${t}`,
        `create trigger fact_guard after update on ${t} for each row execute function public.tactus_fact_guard()`,
      ],
      expected: [
        `${t}: trigger fact_guard must be exactly BEFORE UPDATE FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard()`,
      ],
    },
    {
      name: 'a nullable valid_during',
      ddl: [`alter table ${t} alter column valid_during drop not null`],
      expected: [`${t}: valid_during must be tstzrange NOT NULL`],
    },
    {
      name: 'tactus_fact_guard() granted to PUBLIC',
      ddl: ['grant execute on function public.tactus_fact_guard() to public'],
      expected: [
        'public.tactus_fact_guard(): PUBLIC has EXECUTE',
        'public.tactus_fact_guard(): tactus_app has EXECUTE',
      ],
    },
  ]) {
    dbTest(name, async ({ freshDb }) => {
      const migrator = await made(freshDb);
      for (const statement of ddl) await migrator.query(statement);
      expect(await checkTimeRangeCoverage(migrator)).toEqual(expected);
    });
  }

  dbTest('a missing btree_gist', async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    // CASCADE: #31's exclusion constraints depend on it, so they go too (and are reported).
    await migrator.query('drop extension btree_gist cascade');
    expect(await checkTimeRangeCoverage(migrator)).toContain(
      'btree_gist is not installed; run the migrations',
    );
  });
});

test('fixtures: ORG_B has its own parent for the other-org key', () => {
  expect(syntheticRows.parents.find((p) => p.id === PARENT_B1)?.orgId).toBe(
    ORG_B,
  );
});
