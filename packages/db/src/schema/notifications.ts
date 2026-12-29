import type { TemplateKind } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { check, integer, text } from 'drizzle-orm/pg-core';
import { dataClass, tenantTable, tenantUniqueIndex } from '../conventions.ts';
import { instant } from '../temporal.ts';

// Only org-authored Markdown templates. Recipient data is applied at render time.
export const messageTemplate = tenantTable(
  'message_template',
  {
    name: dataClass('directory', text('name').notNull()),
    kind: dataClass('directory', text('kind').$type<TemplateKind>().notNull()),
    catalogVersion: dataClass(
      'directory',
      integer('catalog_version').notNull(),
    ),
    subject: dataClass('directory', text('subject').notNull()),
    body: dataClass('directory', text('body').notNull()),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'message_template_name_idx').on(t.name),
    // Mirrors TEMPLATE_KINDS.
    check(
      'message_template_kind_check',
      sql`${t.kind} in ('event_relative', 'production_start_relative', 'recurring')`,
    ),
    check(
      'message_template_name_check',
      sql`char_length(${t.name}) between 1 and 120`,
    ),
    check(
      'message_template_subject_check',
      sql`char_length(${t.subject}) between 1 and 500`,
    ),
    check('message_template_body_check', sql`char_length(${t.body}) <= 20000`),
    check('message_template_version_check', sql`${t.catalogVersion} > 0`),
  ],
);
