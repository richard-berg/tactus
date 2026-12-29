import { Temporal } from '@tactus/clock';
import {
  encodeInstant,
  SESSION_SETTINGS,
  setSessionContext,
  tableKind,
} from '@tactus/db';
import { getTableName, is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgTable } from 'drizzle-orm/pg-core';
import {
  escapeIdentifier,
  type Client,
  type ClientBase,
  type PoolClient,
} from 'pg';
import { syntheticRows } from './synthetic-rows.ts';
import * as syntheticSchema from './synthetic-schema.ts';

export * from './product/attendance.ts';
export * from './product/auditions.ts';
export * from './product/custom-fields.ts';
export * from './product/orgs.ts';
export * from './product/policy.ts';
export * from './product/rosters.ts';
export * from './product/schedule.ts';
export * from './product/structure.ts';
export * from './product/taxonomy.ts';
export * from './synthetic-rows.ts';
export * from './synthetic-schema.ts';
export { syntheticSchema };

/** The synthetic actor `asTenant()` sets alongside the tenant. */
export const SYNTHETIC_ACTOR = '01920000-0000-7000-8000-0000000000e1';

/** The synthetic request ID `asTenant()` sets. */
export const SYNTHETIC_REQUEST_ID = '01920000-0000-7000-8000-0000000000f1';

/** The instant `asTenant()` and `withNow()` set as `tactus.now` unless given another. */
export const SYNTHETIC_NOW = Temporal.Instant.from(
  '2026-10-31T12:34:56.123456Z',
);

async function inTransaction<T>(
  client: ClientBase,
  setup: () => Promise<unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query('begin');
  try {
    await setup();
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

/**
 * Runs `fn` in a transaction with `orgId` as the tenant, `SYNTHETIC_ACTOR` as the actor,
 * `SYNTHETIC_REQUEST_ID`, and `now` (`setSessionContext()`), then commits. If `fn` rejects, it
 * rolls back and rejects with the same error.
 */
export async function asTenant<T>(
  client: ClientBase,
  orgId: string,
  fn: () => Promise<T>,
  now: Temporal.Instant = SYNTHETIC_NOW,
): Promise<T> {
  return inTransaction(
    client,
    () =>
      setSessionContext(client, {
        orgId,
        actor: { kind: 'person', id: SYNTHETIC_ACTOR },
        requestId: SYNTHETIC_REQUEST_ID,
        now,
      }),
    fn,
  );
}

/**
 * Runs `fn` in a transaction with only `tactus.now` set, then commits; it rolls back if `fn`
 * rejects. For migrator writes outside any tenant, such as to global tables: those need no actor,
 * but every audited write needs `tactus.now`.
 */
export async function withNow<T>(
  client: ClientBase,
  fn: () => Promise<T>,
  now: Temporal.Instant = SYNTHETIC_NOW,
): Promise<T> {
  return inTransaction(
    client,
    () =>
      client.query('select set_config($1, $2, true)', [
        SESSION_SETTINGS.now,
        encodeInstant(now),
      ]),
    fn,
  );
}

/**
 * Creates a schema's tables the way the migrations do: the DDL Drizzle Kit generates (which
 * enables RLS and creates each tenant table's policy), then the per-table recipe from
 * packages/db/README.md: the `audit` and `audit_no_truncate` triggers on every table, and
 * `FORCE ROW LEVEL SECURITY` on every tenant table. Run it as the migrator. RLS then applies to
 * the migrator too, so set a tenant before reading or writing tenant rows, and set `tactus.now`
 * before writing any row.
 */
export async function createTables(
  migrator: ClientBase,
  schema: Record<string, unknown>,
): Promise<void> {
  // Imported here: drizzle-kit takes most of a second to load, and most test files never need it.
  const { generateDrizzleJson, generateMigration } =
    await import('drizzle-kit/api');
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(schema),
  );
  for (const statement of statements) await migrator.query(statement);
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const name = escapeIdentifier(getTableName(table));
    await migrator.query(
      `create trigger audit after insert or update or delete on ${name}
         for each row execute function public.tactus_audit()`,
    );
    await migrator.query(
      `create trigger audit_no_truncate before truncate on ${name}
         for each statement execute function public.tactus_audit_immutable()`,
    );
    if (tableKind(table) === 'tenant') {
      await migrator.query(`alter table ${name} force row level security`);
    }
  }
}

/**
 * Adds the time-ranged fact recipe (#29, "Time-ranged facts" in packages/db/README.md) to `table`:
 * the `<table>_valid_during_check` check, the `<table>_no_overlap` exclusion constraint on
 * `(org_id, …keyColumns, valid_during)`, and the `fact_guard` trigger. Run it as the migrator.
 */
export async function applyFactRecipe(
  migrator: ClientBase,
  table: string,
  keyColumns: string[],
): Promise<void> {
  const name = escapeIdentifier(table);
  const keys = keyColumns
    .map((c) => `${escapeIdentifier(c)} WITH =, `)
    .join('');
  await migrator.query(
    `alter table ${name} add constraint ${escapeIdentifier(`${table}_valid_during_check`)} check (
       not isempty(valid_during) and not lower_inf(valid_during)
       and lower_inc(valid_during) and not upper_inc(valid_during))`,
  );
  await migrator.query(
    `alter table ${name} add constraint ${escapeIdentifier(`${table}_no_overlap`)}
       exclude using gist (org_id with =, ${keys}valid_during with &&)`,
  );
  await migrator.query(
    `create trigger fact_guard before update on ${name}
       for each row execute function public.tactus_fact_guard()`,
  );
}

/** Creates the synthetic tables, with the fact recipe on `synthetic_membership`. Run it as the migrator. */
export async function createSyntheticTables(
  migrator: ClientBase,
): Promise<void> {
  await createTables(migrator, syntheticSchema);
  await applyFactRecipe(migrator, 'synthetic_membership', ['parent_id']);
}

/**
 * Inserts `syntheticRows` at `SYNTHETIC_NOW`: the people with only `tactus.now` set, and each org's
 * rows with that org as the tenant. Run it as the migrator.
 */
export async function seedSyntheticRows(
  migrator: Client | PoolClient,
): Promise<void> {
  const db = drizzle({ client: migrator });
  await withNow(migrator, () =>
    db.insert(syntheticSchema.syntheticPerson).values(syntheticRows.people),
  );
  const orgs = new Set(syntheticRows.parents.map((row) => row.orgId));
  for (const orgId of orgs) {
    await asTenant(migrator, orgId, async () => {
      const own = <T extends { orgId: string }>(rows: T[]) =>
        rows.filter((row) => row.orgId === orgId);
      await db
        .insert(syntheticSchema.syntheticParent)
        .values(own(syntheticRows.parents));
      await db
        .insert(syntheticSchema.syntheticChild)
        .values(own(syntheticRows.children));
    });
  }
}
export * from './product/debrief.ts';
