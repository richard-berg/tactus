import type { CustomValues } from '@tactus/domain';
import {
  getTableColumns,
  getTableName,
  is,
  sql,
  type BuildColumns,
  type BuildExtraConfigColumns,
} from 'drizzle-orm';
import {
  foreignKey,
  getTableConfig,
  index,
  IndexedColumn,
  jsonb,
  PgArray,
  PgCustomColumn,
  PgDate,
  PgDateString,
  PgInterval,
  PgTable,
  PgTime,
  PgTimestamp,
  PgTimestampString,
  pgPolicy,
  pgTable,
  primaryKey,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
  type ExtraConfigColumn,
  type ForeignKeyBuilder,
  type IndexBuilder,
  type IndexBuilderOn,
  type PgColumn,
  type PgColumnBuilderBase,
  type PgTableExtraConfigValue,
  type PgTableWithColumns,
} from 'drizzle-orm/pg-core';
import { decodeInstantRange } from './temporal.ts';

/** ADR-017. Every column declares one; nothing defaults. */
export const DATA_CLASSES = ['directory', 'personal', 'sensitive'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

export type TableKind = 'tenant' | 'global';

/** The column that leads every tenant table's primary key, indexes, and tenant foreign keys (ADR-004). */
export const ORG_ID = 'org_id';

/** The row-level security policy `tenantTable()` attaches (ADR-021). Migration 0001 defines `tactus_org_id()`. */
export const TENANT_POLICY = {
  name: 'tenant_isolation',
  /** How Postgres prints the `USING` and `WITH CHECK` expressions back (`pg_get_expr`). */
  expression: '(org_id = tactus_org_id())',
} as const;

function tenantPolicy() {
  const predicate = sql`org_id = tactus_org_id()`;
  return pgPolicy(TENANT_POLICY.name, {
    as: 'permissive',
    for: 'all',
    to: 'public',
    using: predicate,
    withCheck: predicate,
  });
}

declare const dataClassBrand: unique symbol;
declare const tableKindBrand: unique symbol;

/** A column builder whose data class has been declared with `dataClass()`. */
export type Classified<
  TBuilder extends PgColumnBuilderBase = PgColumnBuilderBase,
  TClass extends DataClass = DataClass,
> = TBuilder & { readonly [dataClassBrand]: TClass };

type ClassifiedColumns = Record<string, Classified>;

// Values are `unknown` so `checkSchema()` can report a class smuggled in by a cast.
const builderClasses = new WeakMap<object, unknown>();

interface Registration {
  kind: TableKind;
  /** Keyed by database column name. */
  dataClasses: ReadonlyMap<string, unknown>;
}

const registry = new WeakMap<PgTable, Registration>();

/** Declares a column's data class (ADR-017). Wrap the whole builder chain: `dataClass('personal', text('email').notNull())`. */
export function dataClass<
  TClass extends DataClass,
  TBuilder extends PgColumnBuilderBase,
>(cls: TClass, builder: TBuilder): Classified<TBuilder, TClass> {
  builderClasses.set(builder, cls);
  return builder as Classified<TBuilder, TClass>;
}

function globalKeyColumns() {
  return { id: dataClass('directory', uuid('id').primaryKey()) };
}

function tenantKeyColumns() {
  return {
    orgId: dataClass('directory', uuid(ORG_ID).notNull()),
    id: dataClass('directory', uuid('id').notNull()),
  };
}

type GlobalKeyColumns = ReturnType<typeof globalKeyColumns>;
type TenantKeyColumns = ReturnType<typeof tenantKeyColumns>;

/** The helpers add these keys themselves. */
type WithoutKeys<TColumns, TKeys> = TColumns & {
  [K in keyof TKeys]?: never;
};

type TableOf<
  TName extends string,
  TColumns extends Record<string, PgColumnBuilderBase>,
  TKind extends TableKind,
> = PgTableWithColumns<{
  name: TName;
  schema: undefined;
  columns: BuildColumns<TName, TColumns, 'pg'>;
  dialect: 'pg';
}> & { readonly [tableKindBrand]: TKind };

export type TenantTable<
  TName extends string = string,
  TColumns extends ClassifiedColumns = ClassifiedColumns,
> = TableOf<TName, TenantKeyColumns & TColumns, 'tenant'>;

export type GlobalTable<
  TName extends string = string,
  TColumns extends ClassifiedColumns = ClassifiedColumns,
> = TableOf<TName, GlobalKeyColumns & TColumns, 'global'>;

/** Any table declared with `tenantTable()`. */
export type AnyTenantTable = PgTable & {
  readonly [tableKindBrand]: 'tenant';
  orgId: AnyPgColumn;
  id: AnyPgColumn;
};

/** Any table declared with `globalTable()`. */
export type AnyGlobalTable = PgTable & {
  readonly [tableKindBrand]: 'global';
  id: AnyPgColumn;
};

type ExtraConfig<TName extends string, TColumns> = (
  self: BuildExtraConfigColumns<
    TName,
    TColumns & Record<string, PgColumnBuilderBase>,
    'pg'
  >,
) => PgTableExtraConfigValue[];

function declare(
  kind: TableKind,
  name: string,
  keys: Record<string, PgColumnBuilderBase>,
  columns: Record<string, PgColumnBuilderBase>,
  extraConfig: (self: Record<string, AnyPgColumn>) => PgTableExtraConfigValue[],
): PgTable {
  for (const key of Object.keys(keys)) {
    if (Object.hasOwn(columns, key)) {
      throw Object.assign(
        new Error(
          "tenantTable() and globalTable() add this column; don't declare it",
        ),
        { table: name, column: key, kind },
      );
    }
  }
  const all = { ...keys, ...columns };
  const table = pgTable(name, all, extraConfig as never) as PgTable;
  const built = getTableColumns(table);
  registry.set(table, {
    kind,
    dataClasses: new Map(
      Object.entries(all).map(([key, builder]) => [
        built[key]?.name ?? key,
        builderClasses.get(builder),
      ]),
    ),
  });
  return table;
}

/**
 * A table scoped to one org (ADR-004). Adds `org_id` and `id` (both `directory`), the primary
 * key `(org_id, id)`, and the `tenant_isolation` row-level security policy, which enables RLS.
 * Its migration also needs `FORCE ROW LEVEL SECURITY` (see README). Index it with `tenantIndex()`;
 * reference other tenant tables with `tenantForeignKey()`.
 */
export function tenantTable<
  TName extends string,
  TColumns extends ClassifiedColumns,
>(
  name: TName,
  columns: WithoutKeys<TColumns, TenantKeyColumns>,
  extraConfig?: ExtraConfig<TName, TenantKeyColumns & TColumns>,
): TenantTable<TName, TColumns> {
  return declare('tenant', name, tenantKeyColumns(), columns, (self) => [
    primaryKey({
      columns: [self['orgId'] as AnyPgColumn, self['id'] as AnyPgColumn],
    }),
    tenantPolicy(),
    ...(extraConfig?.(self as never) ?? []),
  ]) as TenantTable<TName, TColumns>;
}

/** A table outside tenant scope, such as `person` (ADR-004). Adds `id` (`directory`) as its primary key. */
export function globalTable<
  TName extends string,
  TColumns extends ClassifiedColumns,
>(
  name: TName,
  columns: WithoutKeys<TColumns, GlobalKeyColumns>,
  extraConfig?: ExtraConfig<TName, GlobalKeyColumns & TColumns>,
): GlobalTable<TName, TColumns> {
  return declare(
    'global',
    name,
    globalKeyColumns(),
    columns,
    (self) => extraConfig?.(self as never) ?? [],
  ) as GlobalTable<TName, TColumns>;
}

/** How a table was declared, or `undefined` if it bypassed `tenantTable()` and `globalTable()`. */
export function tableKind(table: PgTable): TableKind | undefined {
  return registry.get(table)?.kind;
}

/** A column's declared data class, or `undefined` if it has none (which `checkSchema()` reports). */
export function dataClassOf(column: AnyPgColumn): DataClass | undefined {
  const cls = registry.get(column.table)?.dataClasses.get(column.name);
  return isDataClass(cls) ? cls : undefined;
}

function isDataClass(value: unknown): value is DataClass {
  return (DATA_CLASSES as readonly unknown[]).includes(value);
}

export interface SensitiveColumn {
  /** The SQL table name. */
  table: string;
  /** The TypeScript property, as in Drizzle rows. */
  key: string;
  /** The SQL column name, as in raw `pg` rows. */
  name: string;
}

/**
 * Every `sensitive` column of the tables a schema module exports, for redaction (ADR-017,
 * invariant 10). Fails closed: a column without a valid data class is listed too.
 */
export function sensitiveColumns(
  schema: Record<string, unknown>,
): SensitiveColumn[] {
  const columns: SensitiveColumn[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const table = getTableName(value);
    for (const [key, column] of Object.entries(getTableColumns(value))) {
      const cls = dataClassOf(column);
      if (cls !== 'directory' && cls !== 'personal') {
        columns.push({ table, key, name: column.name });
      }
    }
  }
  return columns;
}

type Columns = [AnyPgColumn, ...AnyPgColumn[]];

interface ForeignKeyConfig<TTable> {
  /** Defaults to `<table>_<columns>_fkey`, Postgres's own naming. */
  name?: string;
  columns: Columns;
  foreignTable: TTable;
  /** Defaults to the foreign table's `id`. */
  foreignColumns?: Columns;
}

function fkName(columns: Columns, name: string | undefined) {
  return (
    name ??
    `${getTableName(columns[0].table)}_${columns.map((c) => c.name).join('_')}_fkey`
  );
}

/**
 * A reference from a tenant table to another tenant table. The constraint is
 * `(org_id, …columns) → (org_id, …foreignColumns)`, so Postgres rejects a reference to another org's row.
 */
export function tenantForeignKey(
  self: { orgId: AnyPgColumn },
  config: ForeignKeyConfig<AnyTenantTable>,
): ForeignKeyBuilder {
  const { foreignTable, columns } = config;
  if (tableKind(foreignTable) !== 'tenant') {
    throw Object.assign(
      new Error(
        "tenantForeignKey(): the referenced table isn't a tenant table; use globalForeignKey()",
      ),
      { table: getTableName(foreignTable) },
    );
  }
  const foreignColumns = config.foreignColumns ?? [foreignTable.id];
  return foreignKey({
    name: fkName(columns, config.name),
    columns: [self.orgId, ...columns],
    foreignColumns: [foreignTable.orgId, ...foreignColumns],
  } as never);
}

/** A reference to a global table, such as `person`. It doesn't include `org_id`. */
export function globalForeignKey(
  config: ForeignKeyConfig<AnyGlobalTable>,
): ForeignKeyBuilder {
  const { foreignTable, columns } = config;
  if (tableKind(foreignTable) !== 'global') {
    throw Object.assign(
      new Error(
        "globalForeignKey(): the referenced table isn't a global table; use tenantForeignKey()",
      ),
      { table: getTableName(foreignTable) },
    );
  }
  return foreignKey({
    name: fkName(columns, config.name),
    columns,
    foreignColumns: config.foreignColumns ?? [foreignTable.id],
  } as never);
}

type IndexColumn = Parameters<IndexBuilderOn['on']>[number];

function orgLed(self: { orgId: AnyPgColumn }, on: IndexBuilderOn) {
  return {
    on: (...columns: IndexColumn[]): IndexBuilder =>
      on.on(self.orgId, ...columns),
  };
}

/** An index on a tenant table, with `org_id` added as its first column. */
export function tenantIndex(self: { orgId: AnyPgColumn }, name: string) {
  return orgLed(self, index(name));
}

/** A unique index on a tenant table, with `org_id` added as its first column. */
export function tenantUniqueIndex(self: { orgId: AnyPgColumn }, name: string) {
  return orgLed(self, uniqueIndex(name));
}

/**
 * A unique constraint on a tenant table, with `org_id` added as its first column. Use it, not
 * `tenantUniqueIndex()`, for the target of a composite foreign key: Drizzle Kit emits foreign keys
 * before indexes but declares unique constraints with the table, so only a constraint exists in time.
 */
export function tenantUnique(self: { orgId: AnyPgColumn }, name: string) {
  return {
    on: (...columns: [AnyPgColumn, ...AnyPgColumn[]]) =>
      unique(name).on(self.orgId, ...columns),
  };
}

/**
 * The `custom jsonb not null default '{}'` column that holds an entity's custom-field values, keyed
 * by `CustomFieldDef.key` (#116). Classed `sensitive` because it can hold values of any class, so
 * every class-based control (redaction, the invariant-10 canaries, search exclusion) treats it at its
 * strictest; each value's real class is its definition's. Write it only through values checked by
 * `validateCustomValues()` in `@tactus/commands`, and add `customIndex()` in the table's extra config.
 */
export function customColumn() {
  return dataClass(
    'sensitive',
    jsonb('custom').$type<CustomValues>().notNull().default({}),
  );
}

/**
 * The GIN index `<table>_custom_idx` on `(org_id, custom jsonb_path_ops)`, for containment queries
 * (`custom @> $1`). It leads with `org_id`, as `checkSchema()` requires, which needs `btree_gin`
 * (migration `custom_fields`).
 */
export function customIndex(
  t: { orgId: ExtraConfigColumn; custom: ExtraConfigColumn },
  table: string,
): IndexBuilder {
  return index(`${table}_custom_idx`).using(
    'gin',
    t.orgId,
    t.custom.op('jsonb_path_ops'),
  );
}

/** What to use instead of Drizzle's built-in temporal columns, which read and write `Date` or strings. */
function temporalReplacement(column: PgColumn): string | undefined {
  if (is(column, PgArray)) return temporalReplacement(column.baseColumn);
  if (is(column, PgTimestamp) || is(column, PgTimestampString)) {
    return column.getSQLType().endsWith('with time zone')
      ? 'instant()'
      : 'plainDateTime()';
  }
  if (is(column, PgDate) || is(column, PgDateString)) return 'plainDate()';
  if (is(column, PgTime)) return 'plainTime()';
  if (is(column, PgInterval)) {
    return 'a Temporal builder in @tactus/db (there is no interval builder yet; add one)';
  }
  return undefined;
}

/** The column every time-ranged fact has (ADR-022, #29). */
const VALID_DURING = 'valid_during';

function validDuringProblems(
  column: PgColumn,
  kind: TableKind,
  cls: unknown,
): string[] {
  const problems: string[] = [];
  const mapFrom = (column as unknown as { mapFrom?: unknown }).mapFrom;
  if (!is(column, PgCustomColumn) || mapFrom !== decodeInstantRange) {
    problems.push(`column ${VALID_DURING} must be built with instantRange()`);
  }
  if (!column.notNull) problems.push(`column ${VALID_DURING} must be NOT NULL`);
  if (cls !== 'directory') {
    problems.push(`column ${VALID_DURING} must be classed directory`);
  }
  if (kind === 'global') {
    problems.push(
      `global tables can't have ${VALID_DURING}; time-ranged facts are tenant tables (ADR-022)`,
    );
  }
  return problems;
}

function list(columns: readonly { name: string }[]) {
  return `(${columns.map((c) => c.name).join(', ')})`;
}

/**
 * Checks every table exported by a schema module against the conventions. Returns one message per
 * violation; an empty array means the schema conforms.
 */
export function checkSchema(schema: Record<string, unknown>): string[] {
  const violations: string[] = [];
  for (const [exportName, value] of Object.entries(schema)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    const table = config.name;
    const report = (message: string) => violations.push(`${table}: ${message}`);
    const registration = registry.get(value);
    if (!registration) {
      report(
        `export \`${exportName}\` isn't declared with tenantTable() or globalTable()`,
      );
      continue;
    }
    const { kind } = registration;

    for (const column of config.columns) {
      const cls = registration.dataClasses.get(column.name);
      if (!isDataClass(cls)) {
        report(
          `column ${column.name} must declare a data class (${DATA_CLASSES.join(', ')}); got ${String(cls)}`,
        );
      }
      if (column.name === VALID_DURING) {
        for (const message of validDuringProblems(column, kind, cls)) {
          report(message);
        }
      }
      const replacement = temporalReplacement(column);
      if (replacement) {
        report(
          `column ${column.name} uses Drizzle's built-in ${column.getSQLType()} column; use ${replacement}`,
        );
      }
    }

    const primaryKeys = [
      ...config.primaryKeys.map((pk) => pk.columns),
      ...config.columns.filter((c) => c.primary).map((c) => [c]),
    ];
    if (primaryKeys.length !== 1) {
      report(
        `must have exactly one primary key; has ${String(primaryKeys.length)}`,
      );
    }

    if (kind === 'global') {
      if (config.columns.some((c) => c.name === ORG_ID)) {
        report(
          `global tables can't have ${ORG_ID}; declare it with tenantTable()`,
        );
      }
    } else {
      for (const columns of primaryKeys) {
        if (columns[0]?.name !== ORG_ID) {
          report(`primary key ${list(columns)} must begin with ${ORG_ID}`);
        }
      }
      for (const { config: idx } of config.indexes) {
        const first = idx.columns[0];
        if (!is(first, IndexedColumn) || first.name !== ORG_ID) {
          report(
            `index ${String(idx.name)} must begin with ${ORG_ID}; use tenantIndex()`,
          );
        }
      }
      for (const unique of config.uniqueConstraints) {
        if (unique.columns[0]?.name !== ORG_ID) {
          report(
            `unique constraint ${list(unique.columns)} must begin with ${ORG_ID}; use tenantUniqueIndex()`,
          );
        }
      }
      for (const column of config.columns) {
        if (column.isUnique && column.name !== ORG_ID) {
          report(
            `unique constraint (${column.name}) must begin with ${ORG_ID}; use tenantUniqueIndex()`,
          );
        }
      }
      // Permissive policies are OR'd together, so another one would widen tenant_isolation.
      for (const policy of config.policies) {
        if (policy.name !== TENANT_POLICY.name && policy.as !== 'restrictive') {
          report(
            `policy ${policy.name} must be restrictive; only ${TENANT_POLICY.name} may be permissive`,
          );
        }
      }
    }

    for (const fk of config.foreignKeys) {
      const ref = fk.reference();
      if (tableKind(ref.foreignTable) !== 'tenant') continue;
      const target = getTableConfig(ref.foreignTable).name;
      if (kind === 'global') {
        report(`global tables can't reference tenant table ${target}`);
      } else if (
        ref.columns[0]?.name !== ORG_ID ||
        ref.foreignColumns[0]?.name !== ORG_ID
      ) {
        report(
          `foreign key ${list(ref.columns)} → ${target}${list(ref.foreignColumns)} must be composite on ${ORG_ID}; use tenantForeignKey()`,
        );
      }
    }
  }
  return violations;
}
