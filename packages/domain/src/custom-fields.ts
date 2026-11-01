// Custom fields (domain model §1, #116): value lists and input contracts. @tactus/db mirrors the lists
// in its check constraints. Every error message here is fixed text that never quotes the input, so a
// custom value, which may be `sensitive`, can't reach a log through a validation error.
import { z } from 'zod';

/** The entities a custom field can belong to. Later tasks (edition, asset, venue) extend it. */
export const CUSTOM_FIELD_ENTITIES = [
  'org_person',
  'production',
  'event',
] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

/** `file` waits for the storage task. */
export const CUSTOM_FIELD_TYPES = [
  'text',
  'number',
  'date',
  'select',
  'multi_select',
  'boolean',
  'person_ref',
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** The types whose definitions carry `options`. */
export const CUSTOM_FIELD_OPTION_TYPES = [
  'select',
  'multi_select',
] as const satisfies readonly CustomFieldType[];

/** Who may see a field's values (C11). A `sensitive` field is always `admins`. */
export const CUSTOM_FIELD_VISIBILITY = ['members', 'admins'] as const;
export type CustomFieldVisibility = (typeof CUSTOM_FIELD_VISIBILITY)[number];

/** The `custom_field_def` columns `custom_field.update` may change, as `custom_field.updated` names them. */
export const CUSTOM_FIELD_UPDATABLE_FIELDS = [
  'label',
  'visibility',
  'member_editable',
  'options',
  'sort_order',
] as const;
export type CustomFieldUpdatableField =
  (typeof CUSTOM_FIELD_UPDATABLE_FIELDS)[number];

/** A field's `key`, and an option's `value`: lower snake case, 1–40 characters, starting with a letter. */
export const CUSTOM_FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

/** The longest `text` value. */
export const MAX_CUSTOM_TEXT_LENGTH = 2000;

export const CustomFieldKey = z
  .string({ error: 'Invalid custom field key' })
  .regex(CUSTOM_FIELD_KEY_PATTERN, { error: 'Invalid custom field key' });

/** A field's or an option's label: org vocabulary (`directory`), 1–80 characters after trimming. */
export const CustomFieldLabel = z
  .string({ error: 'Invalid label' })
  .trim()
  .min(1, { error: 'Invalid label' })
  .max(80, { error: 'Invalid label' });

/** A `select` or `multi_select` option. `value` is the stable key values and audiences store. */
export const CustomFieldOption = z.object({
  value: CustomFieldKey,
  label: CustomFieldLabel,
  /** A retired option keeps the values that name it but takes no new ones. Options are never removed. */
  retired: z.boolean().optional(),
});
export type CustomFieldOption = z.infer<typeof CustomFieldOption>;

/** A stored value: the shape depends on the field's type (see the domain model). */
export type CustomValue = string | number | boolean | string[];

/** A `custom` column: field key to value. An absent key means no value. */
export type CustomValues = Record<string, CustomValue>;

/**
 * A patch of a `custom` column, keyed by field key. Values are checked against the org's
 * definitions by the command, never here; `null` removes the key.
 */
export const CustomValuesPatch = z.record(CustomFieldKey, z.unknown(), {
  error: 'Expected custom field values',
});
export type CustomValuesPatch = z.infer<typeof CustomValuesPatch>;
