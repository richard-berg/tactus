import { dataClass, schema, sensitiveColumns, tenantTable } from '@tactus/db';
import { SENSITIVE_COLUMN_AREAS } from '@tactus/domain';
import { text } from 'drizzle-orm/pg-core';
import { expect, test } from 'vitest';

function assertCoverage(tables: Record<string, unknown>) {
  const columns = sensitiveColumns(tables).map(
    ({ table, name }) => `${table}.${name}`,
  );
  expect(
    columns.filter((name) => !Object.hasOwn(SENSITIVE_COLUMN_AREAS, name)),
  ).toEqual([]);
  expect(Object.keys(SENSITIVE_COLUMN_AREAS).sort()).toEqual(columns.sort());
}

test('invariant 51: every sensitive SQL column, including global audit data, has an area', () => {
  assertCoverage(schema);
});

test('invariant 51: an unmapped sensitive column breaks coverage', () => {
  const extra = tenantTable('synthetic_extra', {
    privateNote: dataClass('sensitive', text('private_note')),
  });
  expect(() => {
    assertCoverage({ ...schema, extra });
  }).toThrow(/synthetic_extra\.private_note/);
});
