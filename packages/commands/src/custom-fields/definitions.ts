// `custom_field.define`, `custom_field.update`, and `custom_field.retire` (#116): an org's typed
// field definitions per entity. `entity`, `key`, `type`, and `data_class` are immutable: no input
// names them.
import { DATA_CLASSES, schema, uuidv7 } from '@tactus/db';
import {
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_OPTION_TYPES,
  CUSTOM_FIELD_TYPES,
  CUSTOM_FIELD_UPDATABLE_FIELDS,
  CUSTOM_FIELD_VISIBILITY,
  CustomFieldKey,
  CustomFieldLabel,
  CustomFieldOption,
  type CustomFieldUpdatableField,
} from '@tactus/domain';
import { and, eq, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { isUniqueViolation } from '../pg-error.ts';

const { customFieldDef } = schema;

type CustomFieldDefRow = typeof customFieldDef.$inferSelect;

const id = z.uuid({ error: 'Invalid ID' });
const SortOrder = z.int({ error: 'Invalid sort order' }).min(0).max(100_000);
/** A new option: always active. */
const NewOption = CustomFieldOption.omit({ retired: true });
const options = z
  .array(NewOption, { error: 'Expected options' })
  .max(200, { error: 'Too many options' })
  .refine((list) => new Set(list.map((o) => o.value)).size === list.length, {
    error: 'Duplicate option value',
  });

export const DefineCustomFieldInput = z.object({
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
  key: CustomFieldKey,
  label: CustomFieldLabel,
  type: z.enum(CUSTOM_FIELD_TYPES),
  dataClass: z.enum(DATA_CLASSES),
  visibility: z.enum(CUSTOM_FIELD_VISIBILITY),
  memberEditable: z.boolean(),
  /** For `select` and `multi_select` only; defaults to none. */
  options: options.optional(),
  /** Defaults to one past the entity's last field. */
  sortOrder: SortOrder.optional(),
});
export type DefineCustomFieldInput = z.infer<typeof DefineCustomFieldInput>;

export const UpdateCustomFieldInput = z
  .object({
    fieldId: id,
    label: CustomFieldLabel.optional(),
    visibility: z.enum(CUSTOM_FIELD_VISIBILITY).optional(),
    memberEditable: z.boolean().optional(),
    /** New option values; one already defined, retired or not, is `option_taken`. */
    addOptions: options.optional(),
    /** Option values to retire. Values that name them stay valid; they take no new writes. */
    retireOptions: z
      .array(CustomFieldKey, { error: 'Expected option values' })
      .max(200, { error: 'Too many options' })
      .optional(),
    sortOrder: SortOrder.optional(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([key, v]) => key !== 'fieldId' && v !== undefined,
      ),
    { error: 'Expected at least one field' },
  );
export type UpdateCustomFieldInput = z.infer<typeof UpdateCustomFieldInput>;

export const RetireCustomFieldInput = z.object({ fieldId: id });
export type RetireCustomFieldInput = z.infer<typeof RetireCustomFieldInput>;

const hasOptions = (type: string) =>
  (CUSTOM_FIELD_OPTION_TYPES as readonly string[]).includes(type);

const optionsNotAllowed = () =>
  new CommandRejected('options_not_allowed', { status: 422 });

/** A `sensitive` field is admins-only and never member-editable (ADR-017, C11). */
function rejectExposedSensitive(fields: {
  dataClass: string;
  visibility: string;
  memberEditable: boolean;
}): void {
  if (
    fields.dataClass === 'sensitive' &&
    (fields.visibility !== 'admins' || fields.memberEditable)
  ) {
    throw new CommandRejected('sensitive_admins_only', { status: 422 });
  }
}

/** The tenant's definition, or `CommandNotFound`. */
async function findDefinition(
  tx: CommandTx,
  orgId: string,
  fieldId: string,
): Promise<CustomFieldDefRow> {
  const [row] = await tx
    .select()
    .from(customFieldDef)
    .where(
      and(eq(customFieldDef.orgId, orgId), eq(customFieldDef.id, fieldId)),
    );
  if (!row) throw new CommandNotFound();
  return row;
}

/**
 * Inserts a field definition and emits `custom_field.defined`. A `sensitive` field must be `admins`
 * and not member-editable (`sensitive_admins_only`); `options` are for `select` and `multi_select`
 * only (`options_not_allowed`), which default to none. A key the entity already has, retired or not,
 * is `key_taken`.
 */
export async function defineCustomField(
  tx: CommandTx,
  ctx: HandlerContext,
  input: DefineCustomFieldInput,
): Promise<{ fieldId: string }> {
  const orgId = tenantOf(ctx);
  rejectExposedSensitive(input);
  if (input.options !== undefined && !hasOptions(input.type)) {
    throw optionsNotAllowed();
  }
  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const [last] = await tx
      .select({ sortOrder: max(customFieldDef.sortOrder) })
      .from(customFieldDef)
      .where(
        and(
          eq(customFieldDef.orgId, orgId),
          eq(customFieldDef.entity, input.entity),
        ),
      );
    sortOrder = (last?.sortOrder ?? 0) + 1;
  }
  const fieldId = uuidv7(ctx.clock);
  try {
    await tx.insert(customFieldDef).values({
      orgId,
      id: fieldId,
      entity: input.entity,
      key: input.key,
      label: input.label,
      type: input.type,
      dataClass: input.dataClass,
      visibility: input.visibility,
      memberEditable: input.memberEditable,
      options: hasOptions(input.type)
        ? (input.options ?? []).map(({ value, label }) => ({ value, label }))
        : null,
      sortOrder,
      retiredAt: null,
    });
  } catch (error) {
    if (isUniqueViolation(error, 'custom_field_def_key_idx')) {
      throw new CommandRejected('key_taken', { status: 409 });
    }
    throw error;
  }
  await tx.emit({
    type: 'custom_field.defined',
    fieldId,
    entity: input.entity,
  });
  return { fieldId };
}

export const defineCustomFieldCommand = defineCommand({
  type: 'custom_field.define',
  scope: 'org',
  input: DefineCustomFieldInput,
  system: ['seed.synthetic', 'import.commit'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: defineCustomField,
});

/** `current` with `add` appended and `retire` retired, or the rejection either one causes. */
function nextOptions(
  current: CustomFieldOption[],
  add: readonly { value: string; label: string }[],
  retire: readonly string[],
): CustomFieldOption[] {
  const next = current.map((option) => ({ ...option }));
  for (const { value, label } of add) {
    if (next.some((option) => option.value === value)) {
      throw new CommandRejected('option_taken', { status: 409 });
    }
    next.push({ value, label });
  }
  for (const value of retire) {
    const option = next.find((o) => o.value === value);
    if (!option) throw new CommandRejected('unknown_option', { status: 422 });
    option.retired = true;
  }
  return next;
}

const sameOptions = (a: CustomFieldOption[], b: CustomFieldOption[]) =>
  a.length === b.length &&
  a.every(
    (option, i) =>
      option.value === b[i]?.value &&
      option.label === b[i].label &&
      (option.retired === true) === (b[i].retired === true),
  );

/**
 * Changes a definition's mutable columns, only where they differ, and emits `custom_field.updated`
 * with their column names. `addOptions` appends options (`option_taken` if a value exists, retired
 * or not); `retireOptions` retires them (`unknown_option` if a value doesn't exist). Either on a
 * type without options is `options_not_allowed`. A `sensitive` field stays `admins` and not
 * member-editable (`sensitive_admins_only`). If nothing differs it writes and emits nothing. An ID
 * the tenant can't see is `CommandNotFound`.
 */
export async function updateCustomField(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateCustomFieldInput,
): Promise<{ changed: CustomFieldUpdatableField[] }> {
  const orgId = tenantOf(ctx);
  const editsOptions =
    input.addOptions !== undefined || input.retireOptions !== undefined;
  if (editsOptions) {
    // Serialize the read and replacement of this field's options. A row lock
    // would assign a transaction ID even for a no-op retirement (invariant 41).
    await tx.execute(sql`
      select pg_advisory_xact_lock(hashtextextended(
        'tactus.custom_field.options:' || ${orgId}::uuid::text || ':' || ${input.fieldId}::uuid::text, 0
      ))
    `);
  }
  const current = await findDefinition(tx, orgId, input.fieldId);
  const set: Partial<typeof customFieldDef.$inferInsert> = {};
  const names = new Set<CustomFieldUpdatableField>();
  if (input.label !== undefined && input.label !== current.label) {
    set.label = input.label;
    names.add('label');
  }
  if (
    input.visibility !== undefined &&
    input.visibility !== current.visibility
  ) {
    set.visibility = input.visibility;
    names.add('visibility');
  }
  if (
    input.memberEditable !== undefined &&
    input.memberEditable !== current.memberEditable
  ) {
    set.memberEditable = input.memberEditable;
    names.add('member_editable');
  }
  rejectExposedSensitive({
    dataClass: current.dataClass,
    visibility: set.visibility ?? current.visibility,
    memberEditable: set.memberEditable ?? current.memberEditable,
  });
  if (editsOptions) {
    if (!hasOptions(current.type)) throw optionsNotAllowed();
    const before = current.options ?? [];
    const after = nextOptions(
      before,
      input.addOptions ?? [],
      input.retireOptions ?? [],
    );
    if (!sameOptions(before, after)) {
      set.options = after;
      names.add('options');
    }
  }
  if (input.sortOrder !== undefined && input.sortOrder !== current.sortOrder) {
    set.sortOrder = input.sortOrder;
    names.add('sort_order');
  }
  const changed = CUSTOM_FIELD_UPDATABLE_FIELDS.filter((name) =>
    names.has(name),
  );
  if (changed.length === 0) return { changed };
  await tx
    .update(customFieldDef)
    .set(set)
    .where(
      and(eq(customFieldDef.orgId, orgId), eq(customFieldDef.id, current.id)),
    );
  await tx.emit({
    type: 'custom_field.updated',
    fieldId: current.id,
    changed,
  });
  return { changed };
}

export const updateCustomFieldCommand = defineCommand({
  type: 'custom_field.update',
  scope: 'org',
  input: UpdateCustomFieldInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateCustomField,
});

/**
 * Sets `retired_at` to the command's instant and emits `custom_field.retired`. The field keeps its
 * values but takes no new writes. Already retired, it writes and emits nothing and returns
 * `{ changed: false }`. An ID the tenant can't see is `CommandNotFound`.
 */
export async function retireCustomField(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RetireCustomFieldInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  // Wait for any earlier retirement to commit before reading. A row lock
  // would assign a transaction ID even for a no-op (invariant 41).
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtextextended(
      'tactus.custom_field.retire:' || ${orgId}::uuid::text || ':' || ${input.fieldId}::uuid::text, 0
    ))
  `);
  const current = await findDefinition(tx, orgId, input.fieldId);
  if (current.retiredAt !== null) return { changed: false };
  await tx
    .update(customFieldDef)
    .set({ retiredAt: ctx.now })
    .where(
      and(eq(customFieldDef.orgId, orgId), eq(customFieldDef.id, current.id)),
    );
  await tx.emit({ type: 'custom_field.retired', fieldId: current.id });
  return { changed: true };
}

export const retireCustomFieldCommand = defineCommand({
  type: 'custom_field.retire',
  scope: 'org',
  input: RetireCustomFieldInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: retireCustomField,
});
