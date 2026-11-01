// Custom fields (domain model §1, #116): each org's typed field definitions per entity. The values
// live in each entity's `custom` column (`customColumn()`), keyed by `key`. See "Custom fields" in
// packages/db/README.md.
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. Each mirrors a list (CUSTOM_FIELD_ENTITIES, CUSTOM_FIELD_TYPES, CUSTOM_FIELD_VISIBILITY,
// CUSTOM_FIELD_OPTION_TYPES from @tactus/domain, DATA_CLASSES from ../conventions.ts);
// packages/test-db/src/custom-fields.test.ts compares the constraints with them.
import type { CustomFieldOption } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, text } from 'drizzle-orm/pg-core';
import { dataClass, tenantTable, tenantUniqueIndex } from '../conventions.ts';
import { instant } from '../temporal.ts';

/**
 * One org-defined field on an entity. `entity`, `key`, `type`, and `data_class` are immutable: no
 * command input changes them, because values are keyed by `key` and changing the class would
 * silently change who can see existing values. Every column is `directory`.
 */
export const customFieldDef = tenantTable(
  'custom_field_def',
  {
    entity: dataClass('directory', text('entity').notNull()),
    /** Unique per `(org_id, entity)`, retired definitions included. */
    key: dataClass('directory', text('key').notNull()),
    label: dataClass('directory', text('label').notNull()),
    type: dataClass('directory', text('type').notNull()),
    /** The class of every value of this field (ADR-017). */
    dataClass: dataClass('directory', text('data_class').notNull()),
    visibility: dataClass('directory', text('visibility').notNull()),
    memberEditable: dataClass(
      'directory',
      boolean('member_editable').notNull(),
    ),
    /** For `select` and `multi_select` only, else NULL. Options are retired, never removed. */
    options: dataClass(
      'directory',
      jsonb('options').$type<CustomFieldOption[]>(),
    ),
    sortOrder: dataClass('directory', integer('sort_order').notNull()),
    /** NULL while active. A retired field keeps its values but takes no new ones. */
    retiredAt: dataClass('directory', instant('retired_at')),
  },
  (t) => [
    tenantUniqueIndex(t, 'custom_field_def_key_idx').on(t.entity, t.key),
    // Mirrors CUSTOM_FIELD_ENTITIES.
    check(
      'custom_field_def_entity_check',
      sql`${t.entity} in ('org_person', 'production', 'event')`,
    ),
    // Mirrors CUSTOM_FIELD_KEY_PATTERN.
    check(
      'custom_field_def_key_check',
      sql`${t.key} ~ '^[a-z][a-z0-9_]{0,39}$'`,
    ),
    check(
      'custom_field_def_label_check',
      sql`char_length(${t.label}) between 1 and 80`,
    ),
    // Mirrors CUSTOM_FIELD_TYPES.
    check(
      'custom_field_def_type_check',
      sql`${t.type} in ('text', 'number', 'date', 'select', 'multi_select', 'boolean', 'person_ref')`,
    ),
    // Mirrors DATA_CLASSES.
    check(
      'custom_field_def_data_class_check',
      sql`${t.dataClass} in ('directory', 'personal', 'sensitive')`,
    ),
    // Mirrors CUSTOM_FIELD_VISIBILITY.
    check(
      'custom_field_def_visibility_check',
      sql`${t.visibility} in ('members', 'admins')`,
    ),
    check(
      'custom_field_def_sensitive_visibility_check',
      sql`${t.dataClass} <> 'sensitive' or ${t.visibility} = 'admins'`,
    ),
    check(
      'custom_field_def_sensitive_editable_check',
      sql`${t.dataClass} <> 'sensitive' or not ${t.memberEditable}`,
    ),
    // Mirrors CUSTOM_FIELD_OPTION_TYPES: they, and only they, have an options array.
    check(
      'custom_field_def_options_check',
      sql`case when ${t.type} in ('select', 'multi_select')
        then coalesce(jsonb_typeof(${t.options}) = 'array', false)
        else ${t.options} is null end`,
    ),
  ],
);
