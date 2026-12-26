// Time-ranged facts (#29, ADR-022): as-of predicates, helpers that close and replace facts, and the
// catalog check. See "Time-ranged facts" in packages/db/README.md.
import { Temporal } from '@tactus/clock';
import {
  and,
  eq,
  getTableColumns,
  inArray,
  is,
  isNull,
  SQL,
  sql,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { ClientBase } from 'pg';
import type { AnyTenantTable } from './conventions.ts';
import { ROLES } from './roles.ts';
import {
  encodeInstant,
  encodeInstantRange,
  truncateInstant,
  type InstantRange,
} from './temporal.ts';

const EXCLUSION_VIOLATION = '23P01';
const GUARD_FUNCTION = 'public.tactus_fact_guard';
const GUARD_TRIGGER = 'fact_guard';

/** `column @> $at::timestamptz`: the fact holds at `at`. `at` may be an SQL expression, such as an outer query's column. */
export function activeAt(
  column: AnyPgColumn | SQL,
  at: Temporal.Instant | SQL,
): SQL {
  return is(at, SQL)
    ? sql`${column} @> ${at}`
    : sql`${column} @> ${encodeInstant(at)}::timestamptz`;
}

/** `column && $range::tstzrange`: the fact holds at some point in `range`. */
export function overlaps(
  column: AnyPgColumn | SQL,
  range: InstantRange | SQL,
): SQL {
  return is(range, SQL)
    ? sql`${column} && ${range}`
    : sql`${column} && ${encodeInstantRange(range)}::tstzrange`;
}

/** Any Drizzle node-postgres database or transaction, including #28's `CommandTx`. */
export type DbExecutor = Pick<
  NodePgDatabase,
  'select' | 'insert' | 'update' | 'delete' | 'execute'
>;

/** A tenant table with a `validDuring: instantRange('valid_during').notNull()` column. */
export type FactTable = AnyTenantTable & { validDuring: AnyPgColumn };

/** The key: `orgId` plus the table's key columns, by property name. */
export type FactKey<T extends FactTable> = { orgId: string } & Partial<
  T['$inferSelect']
>;

type FactValues<T extends FactTable> = Omit<
  T['$inferInsert'],
  'orgId' | 'id' | 'validDuring' | keyof FactKey<T>
>;

interface LockedFact {
  id: string;
  validDuring: InstantRange;
  [column: string]: unknown;
}

function keyPredicate<T extends FactTable>(table: T, key: FactKey<T>): SQL {
  const columns = getTableColumns(table) as Record<string, AnyPgColumn>;
  const conditions = Object.entries(key).map(([property, value]) => {
    const column = columns[property];
    if (column === undefined) {
      throw new TypeError('fact key names a column the table does not have');
    }
    // A NULL key value, such as an org-wide role's scope, matches NULL.
    return value === null ? isNull(column) : eq(column, value);
  });
  const predicate = and(...conditions);
  if (predicate === undefined) throw new TypeError('fact key is empty');
  return predicate;
}

/** The key's facts, locked `FOR UPDATE`, as rows of the table's own types. */
async function lockFacts<T extends FactTable>(
  db: DbExecutor,
  table: T,
  key: FactKey<T>,
): Promise<LockedFact[]> {
  const source: PgTable = table;
  const rows: unknown = await db
    .select()
    .from(source)
    .where(keyPredicate(table, key))
    .for('update');
  return rows as LockedFact[];
}

const byId = <T extends FactTable>(table: T, key: FactKey<T>, id: string) =>
  and(eq(table.orgId, key.orgId), eq(table.id, id));

async function closeLocked<T extends FactTable>(
  db: DbExecutor,
  table: T,
  key: FactKey<T>,
  facts: LockedFact[],
  at: Temporal.Instant,
): Promise<{ closedId: string | null; deletedIds: string[] }> {
  const open = facts.find((fact) => fact.validDuring.to === null);
  if (!open) return { closedId: null, deletedIds: [] };
  if (
    Temporal.Instant.compare(truncateInstant(open.validDuring.from), at) < 0
  ) {
    await db
      .update(table)
      .set({ validDuring: { from: open.validDuring.from, to: at } } as never)
      .where(byId(table, key, open.id));
    return { closedId: open.id, deletedIds: [] };
  }
  // It starts at or after `at`, so it never took effect.
  await db.delete(table).where(byId(table, key, open.id));
  return { closedId: null, deletedIds: [open.id] };
}

/** Inserts a fact with an explicit range, such as an imported season's assignment. */
export async function openFact<T extends FactTable>(
  db: DbExecutor,
  table: T,
  row: T['$inferInsert'],
): Promise<void> {
  await db.insert(table).values(row as never);
}

/**
 * Ends the key's open fact at `at`. It locks the key's facts (`FOR UPDATE`). If the open fact started
 * before `at`, its range becomes `[from, at)`. If it starts at or after `at`, it never took effect, so
 * it's deleted. Closed facts are untouched. Returns what changed.
 */
export async function closeFact<T extends FactTable>(
  db: DbExecutor,
  table: T,
  args: { key: FactKey<T>; at: Temporal.Instant },
): Promise<{ closedId: string | null; deletedIds: string[] }> {
  const facts = await lockFacts(db, table, args.key);
  return closeLocked(db, table, args.key, facts, truncateInstant(args.at));
}

function sameValues(fact: LockedFact, values: Record<string, unknown>) {
  return Object.entries(values).every(
    ([property, value]) =>
      JSON.stringify(fact[property] ?? null) === JSON.stringify(value ?? null),
  );
}

/**
 * Makes `values` the key's fact from `at` onward: it closes the open fact at `at`, deletes the key's
 * facts that start at or after `at` (a splice: "from now on" overrides anything scheduled later),
 * then inserts `[at, )` with `id`. If the open fact started before `at` and already has `values`, it
 * changes nothing and returns `changed: false`. A closed fact that contains `at` can't be shortened,
 * so the insert then fails with `23P01`; fixing past history is a correction (delete and re-insert).
 */
export async function replaceFact<T extends FactTable>(
  db: DbExecutor,
  table: T,
  args: {
    key: FactKey<T>;
    at: Temporal.Instant;
    id: string;
    values: FactValues<T>;
  },
): Promise<{
  changed: boolean;
  closedId: string | null;
  deletedIds: string[];
}> {
  const at = truncateInstant(args.at);
  const values = args.values as Record<string, unknown>;
  const facts = await lockFacts(db, table, args.key);
  const open = facts.find((fact) => fact.validDuring.to === null);
  if (
    open &&
    Temporal.Instant.compare(truncateInstant(open.validDuring.from), at) < 0 &&
    sameValues(open, values)
  ) {
    return { changed: false, closedId: null, deletedIds: [] };
  }
  const closed = await closeLocked(db, table, args.key, facts, at);
  // Only the facts this call locked: a fact another transaction committed meanwhile isn't visible to
  // the lock, so it stays and the insert below fails with 23P01 instead of silently replacing it.
  const later = facts
    .filter(
      (fact) =>
        fact.id !== open?.id &&
        Temporal.Instant.compare(truncateInstant(fact.validDuring.from), at) >=
          0,
    )
    .map((fact) => fact.id);
  if (later.length > 0) {
    await db
      .delete(table)
      .where(and(eq(table.orgId, args.key.orgId), inArray(table.id, later)));
  }
  await openFact(db, table, {
    ...values,
    ...args.key,
    id: args.id,
    validDuring: { from: at, to: null },
  });
  return {
    changed: true,
    closedId: closed.closedId,
    deletedIds: [...closed.deletedIds, ...later],
  };
}

/** The Postgres error behind `error`, which Drizzle may have wrapped in a `DrizzleQueryError`. */
function postgresError(
  error: unknown,
): { code?: unknown; constraint?: unknown } | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return undefined;
    const candidate = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (candidate.code === EXCLUSION_VIOLATION) return candidate;
    current = candidate.cause;
  }
  return undefined;
}

/**
 * True for a Postgres exclusion violation (`23P01`) on a `<table>_no_overlap` constraint, whether
 * thrown by `pg` directly or wrapped by Drizzle.
 */
export function isFactOverlap(error: unknown): boolean {
  const pg = postgresError(error);
  return (
    typeof pg?.constraint === 'string' && pg.constraint.endsWith('_no_overlap')
  );
}

/** The `<table>_valid_during_check` every fact table has, as `pg_get_constraintdef()` prints it. */
export const VALID_DURING_CHECK =
  'CHECK (((NOT isempty(valid_during)) AND (NOT lower_inf(valid_during)) AND lower_inc(valid_during) AND (NOT upper_inc(valid_during))))';

interface FactTableRow {
  table: string;
  column_type: string;
  not_null: boolean;
}

interface ConstraintRow {
  table: string;
  name: string;
  kind: string;
  validated: boolean;
  definition: string;
  method: string | null;
  has_predicate: boolean;
  elements: { column: string | null; not_null: boolean; operator: string }[];
}

interface TriggerRow {
  table: string;
  type: number;
  enabled: string;
  fn: string;
  nargs: number;
  has_when: boolean;
  update_of: number;
}

// pg_trigger.tgtype bits (src/include/catalog/pg_trigger.h): ROW | BEFORE | UPDATE.
const GUARD_TRIGGER_TYPE = 1 | 2 | 16;
const GUARD_SHAPE = `BEFORE UPDATE FOR EACH ROW EXECUTE FUNCTION ${GUARD_FUNCTION}()`;

function checkExclusion(table: string, c: ConstraintRow | undefined): string[] {
  const name = `${table}_no_overlap`;
  if (!c) return [`${table}: constraint ${name} is missing`];
  const problems: string[] = [];
  if (c.kind !== 'x' || c.method !== 'gist') {
    return [
      `${table}: constraint ${name} must be an exclusion constraint USING gist`,
    ];
  }
  if (c.has_predicate) {
    problems.push(`${table}: constraint ${name} must not be partial`);
  }
  const first = c.elements[0];
  const last = c.elements.at(-1);
  if (first?.column !== 'org_id' || first.operator !== '=') {
    problems.push(`${table}: constraint ${name} must begin with org_id WITH =`);
  }
  if (
    c.elements.length < 2 ||
    last?.column !== 'valid_during' ||
    last.operator !== '&&'
  ) {
    problems.push(
      `${table}: constraint ${name} must end with valid_during WITH &&`,
    );
  }
  for (const element of c.elements.slice(1, -1)) {
    if (element.column === null || element.operator !== '=') {
      problems.push(
        `${table}: constraint ${name} must compare its key columns WITH =`,
      );
    } else if (!element.not_null) {
      problems.push(
        `${table}: constraint ${name} key column ${element.column} must be NOT NULL`,
      );
    }
  }
  return problems;
}

/**
 * Checks the connected database's time-ranged facts (#29), as either role. For every table in
 * `public` with a `valid_during` column: the column is `tstzrange NOT NULL`, it has the exact
 * `<table>_valid_during_check`, a non-partial `<table>_no_overlap` exclusion constraint `USING gist` on
 * `(org_id WITH =, <NOT NULL keys> WITH =, valid_during WITH &&)`, and the enabled `fact_guard`
 * trigger. Also: `btree_gist` is installed, and `tactus_fact_guard()` is `SECURITY INVOKER` with a
 * pinned `search_path` that neither `PUBLIC` nor `tactus_app` can execute. Returns one message per
 * problem; an empty array means the database conforms.
 */
export async function checkTimeRangeCoverage(
  client: ClientBase,
): Promise<string[]> {
  const problems: string[] = [];

  const extension = await client.query(
    `select from pg_extension where extname = 'btree_gist'`,
  );
  if (extension.rowCount === 0) {
    problems.push('btree_gist is not installed; run the migrations');
  }

  const fn = await client.query<{
    definer: boolean;
    config: string[] | null;
    public_execute: boolean;
    app_execute: boolean;
  }>(
    `select p.prosecdef as definer, p.proconfig as config,
       exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute,
       has_function_privilege($1, p.oid, 'EXECUTE') as app_execute
     from pg_proc p where p.oid = to_regprocedure($2)`,
    [ROLES.app, `${GUARD_FUNCTION}()`],
  );
  const guard = fn.rows[0];
  const guardName = `${GUARD_FUNCTION}()`;
  if (!guard) {
    problems.push(`${guardName} is missing; run the migrations`);
  } else {
    if (guard.definer) problems.push(`${guardName} must be SECURITY INVOKER`);
    if (!(guard.config ?? []).includes('search_path=""')) {
      problems.push(`${guardName} must pin search_path = ''`);
    }
    if (guard.public_execute) problems.push(`${guardName}: PUBLIC has EXECUTE`);
    if (guard.app_execute) {
      problems.push(`${guardName}: ${ROLES.app} has EXECUTE`);
    }
  }

  const tables = await client.query<FactTableRow>(
    `select c.relname as table, format_type(a.atttypid, a.atttypmod) as column_type,
       a.attnotnull as not_null
     from pg_attribute a
     join pg_class c on c.oid = a.attrelid
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and a.attname = 'valid_during'
       and not a.attisdropped
     order by 1`,
  );
  if (tables.rows.length === 0) return problems;
  const names = tables.rows.map((row) => row.table);

  const constraints = await client.query<ConstraintRow>(
    `select c.relname as table, k.conname as name, k.contype::text as kind,
       k.convalidated as validated, pg_get_constraintdef(k.oid) as definition,
       am.amname as method, idx.indpred is not null as has_predicate,
       coalesce((
         select json_agg(json_build_object(
                  'column', a.attname, 'not_null', coalesce(a.attnotnull, false),
                  'operator', o.oprname) order by e.ord)
         from unnest(k.conkey, k.conexclop) with ordinality as e(attnum, op, ord)
         left join pg_attribute a on a.attrelid = k.conrelid and a.attnum = e.attnum
         join pg_operator o on o.oid = e.op
       ), '[]'::json) as elements
     from pg_constraint k
     join pg_class c on c.oid = k.conrelid
     join pg_namespace n on n.oid = c.relnamespace
     left join pg_class i on i.oid = k.conindid
     left join pg_index idx on idx.indexrelid = k.conindid
     left join pg_am am on am.oid = i.relam
     where n.nspname = 'public' and c.relname = any($1::text[])
       and k.conname in (c.relname || '_valid_during_check', c.relname || '_no_overlap')`,
    [names],
  );

  const triggers = await client.query<TriggerRow>(
    `select c.relname as table, t.tgtype::int as type, t.tgenabled::text as enabled,
       p.pronamespace::regnamespace::text || '.' || p.proname as fn, t.tgnargs::int as nargs,
       t.tgqual is not null as has_when, cardinality(t.tgattr::int2[]) as update_of
     from pg_trigger t
     join pg_class c on c.oid = t.tgrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_proc p on p.oid = t.tgfoid
     where n.nspname = 'public' and c.relname = any($1::text[]) and t.tgname = $2
       and not t.tgisinternal`,
    [names, GUARD_TRIGGER],
  );

  for (const { table, column_type, not_null } of tables.rows) {
    if (column_type !== 'tstzrange' || !not_null) {
      problems.push(`${table}: valid_during must be tstzrange NOT NULL`);
    }

    const checkName = `${table}_valid_during_check`;
    const check = constraints.rows.find(
      (c) => c.table === table && c.name === checkName,
    );
    if (!check) {
      problems.push(`${table}: constraint ${checkName} is missing`);
    } else if (check.kind !== 'c' || check.definition !== VALID_DURING_CHECK) {
      problems.push(
        `${table}: constraint ${checkName} must be ${VALID_DURING_CHECK}`,
      );
    } else if (!check.validated) {
      problems.push(`${table}: constraint ${checkName} is not validated`);
    }

    problems.push(
      ...checkExclusion(
        table,
        constraints.rows.find(
          (c) => c.table === table && c.name === `${table}_no_overlap`,
        ),
      ),
    );

    const trigger = triggers.rows.find((t) => t.table === table);
    if (!trigger) {
      problems.push(
        `${table}: trigger ${GUARD_TRIGGER} is missing; add the fact recipe ("Time-ranged facts" in packages/db/README.md)`,
      );
    } else {
      // 'O' fires in normal sessions; 'A' always. 'D' is disabled; 'R' fires only on replicas.
      if (trigger.enabled !== 'O' && trigger.enabled !== 'A') {
        problems.push(`${table}: trigger ${GUARD_TRIGGER} is disabled`);
      }
      if (
        trigger.type !== GUARD_TRIGGER_TYPE ||
        trigger.fn !== GUARD_FUNCTION ||
        trigger.nargs !== 0 ||
        trigger.has_when ||
        trigger.update_of > 0
      ) {
        problems.push(
          `${table}: trigger ${GUARD_TRIGGER} must be exactly ${GUARD_SHAPE}`,
        );
      }
    }
  }
  return problems;
}
