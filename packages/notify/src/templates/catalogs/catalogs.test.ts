import { dataClassOf, schema } from '@tactus/db';
import { TEMPLATE_KINDS } from '@tactus/domain';
import { getTableColumns } from 'drizzle-orm';
import { expect, test } from 'vitest';
import {
  CATALOGS,
  defineCatalog,
  projectMergeData,
  type MergeField,
} from './index.ts';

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

test('projection reads only own data properties and rebuilds nested namespaces and list items', () => {
  class EventRow {
    title = 'Synthetic rehearsal';
    get url(): string {
      throw new Error('Inherited getter was called');
    }
  }
  const row = new EventRow();
  Object.defineProperty(row, 'starts_at', {
    get() {
      throw new Error('Own getter was called');
    },
  });
  const result = projectMergeData(CATALOGS.production_start_relative, {
    production: {
      name: 'Synthetic production',
      season: { name: 'Summer' },
      events: [row],
    },
    recipient: { first_name: 'Jo', display_name: 'Jo Example' },
  });
  expect(result).toStrictEqual({
    production: {
      name: 'Synthetic production',
      season: { name: 'Summer' },
      events: [{ title: 'Synthetic rehearsal' }],
    },
    recipient: { first_name: 'Jo', display_name: 'Jo Example' },
  });
});

test('a catalog path cannot redirect projection into a prototype or inherited constructor', () => {
  const field: MergeField = {
    path: 'constructor.name',
    type: 'string',
    description: 'Example',
    dataClass: 'directory',
    sources: [],
  };
  for (const path of [
    'constructor.name',
    'recipient.__proto__.name',
    'recipient.prototype.name',
  ]) {
    expect(() => defineCatalog('recurring', 1, [{ ...field, path }])).toThrow();
  }
  // The public catalog interface is structural. Even without defineCatalog,
  // a colliding key must create a fresh own property on the result.
  const result = projectMergeData(
    { ...CATALOGS.recurring, fields: [field] },
    { constructor: { name: 'Synthetic' } },
  );
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  expect(
    Object.getOwnPropertyDescriptor(result, 'constructor')?.value,
  ).toStrictEqual({ name: 'Synthetic' });
});
