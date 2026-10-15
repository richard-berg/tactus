// A synthetic schema for testing the table conventions in @tactus/db. These are not product tables.
import {
  dataClass,
  globalForeignKey,
  globalTable,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
} from '@tactus/db';
import { text, uuid } from 'drizzle-orm/pg-core';

export const syntheticPerson = globalTable('synthetic_person', {
  displayName: dataClass('directory', text('display_name').notNull()),
  email: dataClass('personal', text('email')),
});

export const syntheticParent = tenantTable(
  'synthetic_parent',
  {
    personId: dataClass('directory', uuid('person_id').notNull()),
    label: dataClass('directory', text('label').notNull()),
  },
  (t) => [
    globalForeignKey({ columns: [t.personId], foreignTable: syntheticPerson }),
    tenantIndex(t, 'synthetic_parent_person_idx').on(t.personId),
  ],
);

export const syntheticChild = tenantTable(
  'synthetic_child',
  {
    parentId: dataClass('directory', uuid('parent_id').notNull()),
    phone: dataClass('personal', text('phone')),
    privateNote: dataClass('sensitive', text('private_note')),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.parentId],
      foreignTable: syntheticParent,
    }),
    tenantIndex(t, 'synthetic_child_parent_idx').on(t.parentId),
  ],
);
