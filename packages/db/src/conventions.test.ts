import { getTableName, sql } from 'drizzle-orm';
import {
  date,
  foreignKey,
  getTableConfig,
  index,
  interval,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { describe, expect, test } from 'vitest';
import {
  checkSchema,
  customColumn,
  customIndex,
  DATA_CLASSES,
  dataClass,
  dataClassOf,
  globalForeignKey,
  globalTable,
  sensitiveColumns,
  tableKind,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
  type AnyGlobalTable,
  type AnyTenantTable,
} from './conventions.ts';
import {
  instant,
  instantRange,
  plainDate,
  plainDateTime,
  plainTime,
} from './temporal.ts';

const person = globalTable('person', {
  displayName: dataClass('directory', text('display_name').notNull()),
  email: dataClass('personal', text('email')),
});

const parent = tenantTable('parent', {
  personId: dataClass('directory', uuid('person_id').notNull()),
  label: dataClass('directory', text('label').notNull()),
});

const child = tenantTable(
  'child',
  {
    parentId: dataClass('directory', uuid('parent_id').notNull()),
    phone: dataClass('personal', text('phone')),
    note: dataClass('sensitive', text('note')),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.parentId], foreignTable: parent }),
    tenantIndex(t, 'child_parent_idx').on(t.parentId),
    tenantUniqueIndex(t, 'child_phone_key').on(t.phone),
  ],
);

const linked = tenantTable(
  'linked',
  { personId: dataClass('directory', uuid('person_id').notNull()) },
  (t) => [globalForeignKey({ columns: [t.personId], foreignTable: person })],
);

const names = (columns: readonly { name: string }[]) =>
  columns.map((c) => c.name);

function onlyForeignKey(table: Parameters<typeof getTableConfig>[0]) {
  const [fk, ...rest] = getTableConfig(table).foreignKeys;
  expect(rest).toEqual([]);
  if (!fk) throw new Error('expected a foreign key');
  return { name: fk.getName(), ...fk.reference() };
}

describe('declarations', () => {
  test('tenantTable() adds org_id and id and keys the table on (org_id, id)', () => {
    const config = getTableConfig(parent);
    expect(tableKind(parent)).toBe('tenant');
    expect(names(config.columns)).toEqual([
      'org_id',
      'id',
      'person_id',
      'label',
    ]);
    expect(config.primaryKeys.map((pk) => names(pk.columns))).toEqual([
      ['org_id', 'id'],
    ]);
    expect(config.columns.filter((c) => c.primary)).toEqual([]);
  });

  test('globalTable() adds id as its primary key and no org_id', () => {
    const config = getTableConfig(person);
    expect(tableKind(person)).toBe('global');
    expect(names(config.columns)).toEqual(['id', 'display_name', 'email']);
    expect(names(config.columns.filter((c) => c.primary))).toEqual(['id']);
    expect(config.primaryKeys).toEqual([]);
  });

  test('Drizzle Kit enables RLS and creates tenant_isolation on tenant tables only', async () => {
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson({ person, parent, child }),
    );
    const rls = statements.filter((s) => /ROW LEVEL SECURITY|POLICY/.test(s));
    // Exactly these: nothing for the global table.
    expect(rls.sort()).toEqual(
      ['parent', 'child']
        .flatMap((table) => [
          `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`,
          `CREATE POLICY "tenant_isolation" ON "${table}" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());`,
        ])
        .sort(),
    );
    // Drizzle can't express FORCE; each table's custom migration adds it (README).
    expect(statements.join('\n')).not.toContain('FORCE');
  });

  test('tables declared any other way have no kind', () => {
    expect(
      tableKind(pgTable('raw', { id: uuid('id').primaryKey() })),
    ).toBeUndefined();
  });

  test('the helpers own the key columns', () => {
    expect(() =>
      tenantTable('clash', {
        orgId: dataClass('directory', uuid('org_id')),
      } as never),
    ).toThrow(
      "tenantTable() and globalTable() add this column; don't declare it",
    );
    expect(() =>
      globalTable('clash', {
        id: dataClass('directory', uuid('id')),
      } as never),
    ).toThrow(
      "tenantTable() and globalTable() add this column; don't declare it",
    );
  });

  test('every column reports the data class it declared', () => {
    const classes = (table: typeof person | typeof child) =>
      Object.fromEntries(
        getTableConfig(table).columns.map((c) => [c.name, dataClassOf(c)]),
      );
    expect(classes(person)).toEqual({
      id: 'directory',
      display_name: 'directory',
      email: 'personal',
    });
    expect(classes(child)).toEqual({
      org_id: 'directory',
      id: 'directory',
      parent_id: 'directory',
      phone: 'personal',
      note: 'sensitive',
    });
    expect(DATA_CLASSES).toEqual(['directory', 'personal', 'sensitive']);
  });

  test('sensitiveColumns() lists each sensitive column by property and SQL name', () => {
    const classified = tenantTable('classified', {
      privateNote: dataClass('sensitive', text('private_note')),
      label: dataClass('directory', text('label')),
    });
    const unclassified = tenantTable('unclassified', {
      body: dataClass('secret' as never, text('body')),
    });
    expect(
      sensitiveColumns({
        person,
        child,
        classified,
        unclassified,
        raw: pgTable('raw', { id: uuid('id').primaryKey() }),
        notATable: 'note',
      }),
    ).toEqual([
      { table: 'child', key: 'note', name: 'note' },
      { table: 'classified', key: 'privateNote', name: 'private_note' },
      // Fails closed on a column without a valid class, and on tables that bypassed the helpers.
      { table: 'unclassified', key: 'body', name: 'body' },
      { table: 'raw', key: 'id', name: 'id' },
    ]);
  });

  test('the types require a data class on every column and a table of the right kind', () => {
    // `tsc` checks each directive: if an expected error disappears, typecheck fails.
    // @ts-expect-error: a column without dataClass()
    const unclassified = tenantTable('typed', { note: text('note') });
    // @ts-expect-error: not one of the three classes
    dataClass('secret', text('note'));
    const typed = tenantTable(
      'typed_fk',
      { personId: dataClass('directory', uuid('person_id')) },
      (t) => [
        // @ts-expect-error: a global table isn't a tenant reference target
        tenantForeignKey(t, { columns: [t.personId], foreignTable: person }),
        // @ts-expect-error: a tenant table isn't a global reference target
        globalForeignKey({ columns: [t.personId], foreignTable: parent }),
      ],
    );
    expect(tableKind(unclassified)).toBe('tenant');
    expect(tableKind(typed)).toBe('tenant');
  });
});

describe('foreign keys and indexes', () => {
  test('tenantForeignKey() references (org_id, id) from (org_id, …columns)', () => {
    const fk = onlyForeignKey(child);
    expect(fk.name).toBe('child_parent_id_fkey');
    expect(names(fk.columns)).toEqual(['org_id', 'parent_id']);
    expect(getTableName(fk.foreignTable)).toBe('parent');
    expect(names(fk.foreignColumns)).toEqual(['org_id', 'id']);
  });

  test('globalForeignKey() references a global table without org_id', () => {
    const fk = onlyForeignKey(linked);
    expect(fk.name).toBe('linked_person_id_fkey');
    expect(names(fk.columns)).toEqual(['person_id']);
    expect(getTableName(fk.foreignTable)).toBe('person');
    expect(names(fk.foreignColumns)).toEqual(['id']);
  });

  test('each helper refuses the other kind of table', () => {
    const toGlobal = tenantTable(
      'to_global',
      { personId: dataClass('directory', uuid('person_id')) },
      (t) => [
        tenantForeignKey(t, {
          columns: [t.personId],
          foreignTable: person as unknown as AnyTenantTable,
        }),
      ],
    );
    expect(() => getTableConfig(toGlobal)).toThrow(
      "tenantForeignKey(): the referenced table isn't a tenant table; use globalForeignKey()",
    );
    const toTenant = tenantTable(
      'to_tenant',
      { parentId: dataClass('directory', uuid('parent_id')) },
      (t) => [
        globalForeignKey({
          columns: [t.parentId],
          foreignTable: parent as unknown as AnyGlobalTable,
        }),
      ],
    );
    expect(() => getTableConfig(toTenant)).toThrow(
      "globalForeignKey(): the referenced table isn't a global table; use tenantForeignKey()",
    );
  });

  test('tenantIndex() and tenantUniqueIndex() lead with org_id', () => {
    expect(
      getTableConfig(child).indexes.map(({ config }) => ({
        name: config.name,
        unique: config.unique,
        columns: names(config.columns as AnyPgColumn[]),
      })),
    ).toEqual([
      {
        name: 'child_parent_idx',
        unique: false,
        columns: ['org_id', 'parent_id'],
      },
      { name: 'child_phone_key', unique: true, columns: ['org_id', 'phone'] },
    ]);
  });

  test('customColumn() and customIndex(): a sensitive jsonb column and an org-led GIN index (#116)', async () => {
    const withCustom = tenantTable(
      'with_custom',
      { custom: customColumn() },
      (t) => [customIndex(t, 'with_custom')],
    );
    expect(checkSchema({ withCustom })).toEqual([]);
    expect(dataClassOf(withCustom.custom)).toBe('sensitive');
    expect(sensitiveColumns({ withCustom })).toEqual([
      { table: 'with_custom', key: 'custom', name: 'custom' },
    ]);
    const [idx] = getTableConfig(withCustom).indexes;
    expect(idx?.config.name).toBe('with_custom_custom_idx');
    expect(idx?.config.method).toBe('gin');
    const ddl = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson({ withCustom }),
    );
    expect(ddl.join('\n')).toContain(
      `"custom" jsonb DEFAULT '{}'::jsonb NOT NULL`,
    );
    expect(ddl.join('\n')).toContain(
      `CREATE INDEX "with_custom_custom_idx" ON "with_custom" USING gin ("org_id","custom" jsonb_path_ops)`,
    );
  });
});

describe('checkSchema()', () => {
  test('passes a schema that follows the conventions', () => {
    expect(checkSchema({ person, parent, child, linked })).toEqual([]);
  });

  test('rejects another permissive policy on a tenant table, but not a restrictive one', () => {
    const widened = tenantTable(
      'widened',
      { label: dataClass('directory', text('label')) },
      () => [
        pgPolicy('everyone', { using: sql`true` }),
        pgPolicy('narrower', { as: 'restrictive', using: sql`label <> ''` }),
      ],
    );
    expect(checkSchema({ widened })).toEqual([
      'widened: policy everyone must be restrictive; only tenant_isolation may be permissive',
    ]);
  });

  test('ignores exports that are not tables', () => {
    expect(checkSchema({ DATA_CLASSES, checkSchema, nothing: null })).toEqual(
      [],
    );
  });

  test('rejects a table declared without tenantTable() or globalTable()', () => {
    const raw = pgTable('raw', { id: uuid('id').primaryKey() });
    expect(checkSchema({ raw })).toEqual([
      "raw: export `raw` isn't declared with tenantTable() or globalTable()",
    ]);
  });

  test('rejects a column without a data class', () => {
    const unclassified = tenantTable('unclassified', {
      note: text('note'),
    } as never);
    expect(checkSchema({ unclassified })).toEqual([
      'unclassified: column note must declare a data class (directory, personal, sensitive); got undefined',
    ]);
  });

  test('rejects an invalid data class', () => {
    const invalid = globalTable('invalid', {
      note: dataClass('secret' as never, text('note')),
    });
    expect(checkSchema({ invalid })).toEqual([
      'invalid: column note must declare a data class (directory, personal, sensitive); got secret',
    ]);
  });

  test('rejects a tenant primary key that does not begin with org_id', () => {
    const misKeyed = tenantTable(
      'mis_keyed',
      { label: dataClass('directory', text('label').primaryKey()) },
      (t) => [primaryKey({ columns: [t.id, t.orgId] })],
    );
    expect(checkSchema({ misKeyed })).toEqual([
      'mis_keyed: must have exactly one primary key; has 3',
      'mis_keyed: primary key (id, org_id) must begin with org_id',
      'mis_keyed: primary key (label) must begin with org_id',
    ]);
  });

  test('rejects a tenant index or unique constraint that does not begin with org_id', () => {
    const unscoped = tenantTable(
      'unscoped',
      {
        label: dataClass('directory', text('label')),
        code: dataClass('directory', text('code').unique()),
      },
      (t) => [
        index('unscoped_label_idx').on(t.label, t.orgId),
        unique('unscoped_label_key').on(t.label),
      ],
    );
    expect(checkSchema({ unscoped })).toEqual([
      'unscoped: index unscoped_label_idx must begin with org_id; use tenantIndex()',
      'unscoped: unique constraint (label) must begin with org_id; use tenantUniqueIndex()',
      'unscoped: unique constraint (code) must begin with org_id; use tenantUniqueIndex()',
    ]);
  });

  test('rejects a reference to a tenant table that is not composite on org_id', () => {
    const leaky = tenantTable(
      'leaky',
      { parentId: dataClass('directory', uuid('parent_id')) },
      (t) => [
        foreignKey({ columns: [t.parentId], foreignColumns: [parent.id] }),
      ],
    );
    expect(checkSchema({ leaky })).toEqual([
      'leaky: foreign key (parent_id) → parent(id) must be composite on org_id; use tenantForeignKey()',
    ]);
  });

  test('rejects a global table that has org_id or references a tenant table', () => {
    const disguised = globalTable(
      'disguised',
      {
        orgId: dataClass('directory', uuid('org_id')),
        parentId: dataClass('directory', uuid('parent_id')),
      },
      (t) => [
        foreignKey({
          columns: [t.orgId, t.parentId],
          foreignColumns: [parent.orgId, parent.id],
        }),
      ],
    );
    expect(checkSchema({ disguised })).toEqual([
      "disguised: global tables can't have org_id; declare it with tenantTable()",
      "disguised: global tables can't reference tenant table parent",
    ]);
  });

  test("rejects Drizzle's built-in temporal columns in every mode", () => {
    const builtIn = tenantTable('built_in', {
      a: dataClass('directory', timestamp('a')),
      b: dataClass('directory', timestamp('b', { mode: 'string' })),
      c: dataClass('directory', timestamp('c', { withTimezone: true })),
      d: dataClass(
        'directory',
        timestamp('d', { withTimezone: true, mode: 'string', precision: 3 }),
      ),
      e: dataClass('directory', date('e')),
      f: dataClass('directory', date('f', { mode: 'date' })),
      g: dataClass('directory', time('g')),
      h: dataClass('directory', time('h', { withTimezone: true })),
      i: dataClass('directory', interval('i')),
      j: dataClass('directory', interval('j', { fields: 'day' })),
      k: dataClass(
        'directory',
        timestamp('k', { withTimezone: true }).array().array(),
      ),
      l: dataClass('directory', date('l').array()),
    });
    expect(checkSchema({ builtIn })).toEqual([
      "built_in: column a uses Drizzle's built-in timestamp column; use plainDateTime()",
      "built_in: column b uses Drizzle's built-in timestamp column; use plainDateTime()",
      "built_in: column c uses Drizzle's built-in timestamp with time zone column; use instant()",
      "built_in: column d uses Drizzle's built-in timestamp(3) with time zone column; use instant()",
      "built_in: column e uses Drizzle's built-in date column; use plainDate()",
      "built_in: column f uses Drizzle's built-in date column; use plainDate()",
      "built_in: column g uses Drizzle's built-in time column; use plainTime()",
      "built_in: column h uses Drizzle's built-in time with time zone column; use plainTime()",
      "built_in: column i uses Drizzle's built-in interval column; use a Temporal builder in @tactus/db (there is no interval builder yet; add one)",
      "built_in: column j uses Drizzle's built-in interval day column; use a Temporal builder in @tactus/db (there is no interval builder yet; add one)",
      "built_in: column k uses Drizzle's built-in timestamp with time zone[][] column; use instant()",
      "built_in: column l uses Drizzle's built-in date[] column; use plainDate()",
    ]);
  });

  test('accepts the Temporal builders', () => {
    const temporal = tenantTable('temporal', {
      at: dataClass('directory', instant('at').notNull()),
      localAt: dataClass('directory', plainDateTime('local_at')),
      on: dataClass('personal', plainDate('on')),
      callTime: dataClass('directory', plainTime('call_time')),
      validDuring: dataClass(
        'directory',
        instantRange('valid_during').notNull(),
      ),
    });
    expect(checkSchema({ temporal })).toEqual([]);
  });

  test('a valid_during column must be a NOT NULL, directory instantRange() on a tenant table (#29)', () => {
    const plainRange = tenantTable('plain_range', {
      validDuring: dataClass('directory', text('valid_during').notNull()),
    });
    const nullable = tenantTable('nullable_range', {
      validDuring: dataClass('directory', instantRange('valid_during')),
    });
    const personal = tenantTable('personal_range', {
      validDuring: dataClass(
        'personal',
        instantRange('valid_during').notNull(),
      ),
    });
    const global = globalTable('global_range', {
      validDuring: dataClass(
        'directory',
        instantRange('valid_during').notNull(),
      ),
    });
    expect(checkSchema({ plainRange, nullable, personal, global })).toEqual([
      'plain_range: column valid_during must be built with instantRange()',
      'nullable_range: column valid_during must be NOT NULL',
      'personal_range: column valid_during must be classed directory',
      "global_range: global tables can't have valid_during; time-ranged facts are tenant tables (ADR-022)",
    ]);
  });
});
