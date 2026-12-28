import { uuid } from 'drizzle-orm/pg-core';
import { expect, test } from 'vitest';
import {
  dataClass,
  globalTable,
  tenantForeignKey,
  tenantTable,
  type AnyTenantTable,
} from './conventions.ts';
import { checkWipePolicy, wipeOrder } from './purge.ts';

const parent = tenantTable('parent', {});
const child = tenantTable(
  'child',
  { parentId: dataClass('directory', uuid('parent_id').notNull()) },
  (t) => [tenantForeignKey(t, { columns: [t.parentId], foreignTable: parent })],
);
const settings = tenantTable(
  'settings',
  { parentId: dataClass('directory', uuid('parent_id')) },
  (t) => [tenantForeignKey(t, { columns: [t.parentId], foreignTable: parent })],
);

test('only declared tenant tables can be wiped and parents follow children', () => {
  expect(
    wipeOrder(
      { parent, child, settings },
      {
        parent: 'purge',
        child: 'purge',
        settings: { keep: true, clear: ['parent_id'] },
      },
    ),
  ).toEqual(['child', 'parent']);
  expect(checkWipePolicy({ parent }, {})).toEqual([
    'parent: missing wipe policy',
  ]);
  expect(checkWipePolicy({}, { unknown: 'keep' })).toEqual([
    'unknown: unknown table',
  ]);
  expect(
    checkWipePolicy({ person: globalTable('person', {}) }, { person: 'purge' }),
  ).toEqual(['person: global or history table']);
  expect(
    checkWipePolicy(
      { parent, settings },
      { parent: 'purge', settings: 'keep' },
    ),
  ).toEqual(['settings.parent_id: reference to parent must be cleared']);
  expect(
    checkWipePolicy(
      { parent, child },
      { parent: 'purge', child: { keep: true, clear: ['parent_id'] } },
    ),
  ).toEqual(['child.parent_id: clear column is NOT NULL']);
});

test('a self-reference is safe, a multi-table purge cycle is not', () => {
  function linked(name: string, target: () => AnyTenantTable): AnyTenantTable {
    return tenantTable(
      name,
      { parentId: dataClass('directory', uuid('parent_id')) },
      (t) => [
        tenantForeignKey(t, { columns: [t.parentId], foreignTable: target() }),
      ],
    );
  }
  const a = linked('a', () => b);
  const b = linked('b', () => a);
  const self = linked('self', () => self);
  expect(checkWipePolicy({ a, b }, { a: 'purge', b: 'purge' })).toEqual([
    'a: cycle among purge tables',
  ]);
  expect(wipeOrder({ self }, { self: 'purge' })).toEqual(['self']);
});
