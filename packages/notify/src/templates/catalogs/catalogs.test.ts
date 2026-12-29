import { dataClassOf, schema } from '@tactus/db';
import { TEMPLATE_KINDS } from '@tactus/domain';
import { getTableColumns } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { CATALOGS, defineCatalog, type MergeField } from './index.ts';

test('invariant 21: every source in every merge catalog exists and is classified for outbound use', () => {
  function verify(fields: readonly MergeField[]) {
    for (const field of fields) {
      for (const { table, column } of field.sources) {
        expect(Object.values(schema)).toContain(table);
        const source = Object.values(getTableColumns(table)).find(
          (c) => c.name === column,
        );
        expect(source && dataClassOf(source)).toBeOneOf([
          'personal',
          'directory',
        ]);
      }
      if (field.item) verify(field.item);
    }
  }
  for (const kind of TEMPLATE_KINDS) {
    expect(CATALOGS[kind]).toMatchObject({ kind, version: 1 });
    verify(CATALOGS[kind].fields);
  }
});

test('invariant 21: rejects sensitive and missing sources, duplicate names, and nested violations', () => {
  const field: MergeField = {
    path: 'example',
    type: 'string',
    description: 'Example',
    dataClass: 'directory',
    sources: [],
  };
  const define = (...fields: MergeField[]) =>
    defineCatalog('recurring', 1, fields);
  expect(() => define(field, field)).toThrow();
  for (const column of [
    schema.attendance.attendanceNote,
    schema.leave.leaveReason,
    schema.audition.auditionNotes,
  ]) {
    const unsafe = {
      ...field,
      sources: [{ table: column.table, column: column.name }],
    };
    expect(() => define(unsafe)).toThrow(
      expect.objectContaining({ details: { path: 'example' } }),
    );
    expect(() => define({ ...field, type: 'list', item: [unsafe] })).toThrow();
  }
  expect(() =>
    define({
      ...field,
      sources: [{ table: schema.attendance, column: 'missing' }],
    }),
  ).toThrow();
});
