// `validateCustomValues()` (#116): checks a patch of custom-field values against the tenant's
// definitions, in the command's transaction. Its rejections carry the key and a reason code, never
// the value, which may be `sensitive`.
import { schema } from '@tactus/db';
import {
  CUSTOM_FIELD_KEY_PATTERN,
  IsoDate,
  MAX_CUSTOM_TEXT_LENGTH,
  type CustomFieldEntity,
  type CustomFieldOption,
  type CustomValue,
  type CustomValues,
} from '@tactus/domain';
import { and, eq, inArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import type { CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';

const { customFieldDef, orgPerson } = schema;

/** Why `validateCustomValues()` refused a key, in `CommandRejected.problemDetails.reason`. */
export const CUSTOM_VALUE_REJECTIONS = [
  'unknown_key',
  'retired',
  'wrong_type',
  'unknown_option',
  'missing_person',
] as const;
export type CustomValueRejection = (typeof CUSTOM_VALUE_REJECTIONS)[number];

/** `CommandRejected('invalid_custom_field', 422)` with `{ key, reason }`: never the value. */
export function invalidCustomField(
  key: string,
  reason: CustomValueRejection,
): CommandRejected {
  return new CommandRejected('invalid_custom_field', {
    status: 422,
    problemDetails: { key, reason },
  });
}

interface Definition {
  key: string;
  type: string;
  options: CustomFieldOption[] | null;
  retiredAt: unknown;
}

const Uuid = z.uuid();

function isActiveOption(def: Definition, value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (def.options ?? []).some(
      (option) => option.value === value && option.retired !== true,
    )
  );
}

/**
 * The stored form of `value` for `def` after the caller has handled removals.
 * Throws `invalid_custom_field` with `wrong_type` or `unknown_option`. A `person_ref` is only checked
 * for shape here; the caller checks that the OrgPerson exists.
 */
function normalize(def: Definition, value: unknown): CustomValue {
  const wrongType = () => invalidCustomField(def.key, 'wrong_type');
  switch (def.type) {
    case 'text':
      if (typeof value !== 'string' || value.length > MAX_CUSTOM_TEXT_LENGTH) {
        throw wrongType();
      }
      return value;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw wrongType();
      }
      return value;
    case 'date':
      if (typeof value !== 'string' || !IsoDate.safeParse(value).success) {
        throw wrongType();
      }
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') throw wrongType();
      return value;
    case 'select':
      if (typeof value !== 'string') throw wrongType();
      if (!isActiveOption(def, value)) {
        throw invalidCustomField(def.key, 'unknown_option');
      }
      return value;
    case 'multi_select': {
      if (
        !Array.isArray(value) ||
        !value.every((item) => typeof item === 'string') ||
        new Set(value).size !== value.length
      ) {
        throw wrongType();
      }
      if (!value.every((item) => isActiveOption(def, item))) {
        throw invalidCustomField(def.key, 'unknown_option');
      }
      return [...value].sort();
    }
    case 'person_ref':
      if (typeof value !== 'string' || !Uuid.safeParse(value).success) {
        throw wrongType();
      }
      return value.toLowerCase();
    default:
      // A type this code doesn't know yet (from a newer migration) takes no writes.
      throw wrongType();
  }
}

function sortedKeys(values: Map<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    [...values].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/**
 * Applies `patch` to `current` (default `{}`) for an `entity`'s `custom` column, checking each patched
 * key against the tenant's definitions, and returns the merged values with keys sorted. `null` removes
 * a key, as does an empty `multi_select`; a `multi_select` is stored sorted and a `person_ref` in lower
 * case. Keys the patch doesn't name are kept as they are, retired fields' values included.
 *
 * Rejects with `CommandRejected('invalid_custom_field', { status: 422, problemDetails: { key, reason } })`:
 * first for the first bad key in key order, with `unknown_key` (no definition for the entity),
 * `retired` (writing a retired field; clearing one is allowed), `wrong_type`, or `unknown_option`
 * (unknown or retired); then, once every value has a valid shape, with `missing_person` (no OrgPerson
 * visible in the tenant). `problemDetails` never holds a value.
 */
export async function validateCustomValues(
  tx: CommandTx,
  entity: CustomFieldEntity,
  patch: Record<string, unknown>,
  current: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const keys = Object.keys(patch).sort();
  const merged = new Map(Object.entries(current));
  if (keys.length === 0) return sortedKeys(merged);
  const rows = await tx
    .select({
      key: customFieldDef.key,
      type: customFieldDef.type,
      options: customFieldDef.options,
      retiredAt: customFieldDef.retiredAt,
    })
    .from(customFieldDef)
    .where(
      and(
        eq(customFieldDef.orgId, sql`tactus_org_id()`),
        eq(customFieldDef.entity, entity),
        inArray(customFieldDef.key, keys),
      ),
    );
  const definitions = new Map<string, Definition>(
    rows.map((row) => [row.key, row]),
  );
  const people = new Map<string, string>();
  for (const key of keys) {
    const def = CUSTOM_FIELD_KEY_PATTERN.test(key)
      ? definitions.get(key)
      : undefined;
    if (!def) throw invalidCustomField(key, 'unknown_key');
    const value = patch[key];
    if (
      value === null ||
      (def.type === 'multi_select' &&
        Array.isArray(value) &&
        value.length === 0)
    ) {
      merged.delete(key);
      continue;
    }
    if (def.retiredAt !== null) throw invalidCustomField(key, 'retired');
    const stored = normalize(def, value);
    merged.set(key, stored);
    if (def.type === 'person_ref') people.set(key, stored as string);
  }
  if (people.size > 0) {
    // Bound only after the shape check, so Postgres never sees (or echoes) a malformed value.
    const found = await tx
      .select({ id: orgPerson.id })
      .from(orgPerson)
      .where(
        and(
          eq(orgPerson.orgId, sql`tactus_org_id()`),
          inArray(orgPerson.id, [...new Set(people.values())]),
        ),
      );
    const visible = new Set(found.map((row) => row.id));
    for (const [key, id] of people) {
      if (!visible.has(id)) throw invalidCustomField(key, 'missing_person');
    }
  }
  return sortedKeys(merged);
}

/** Whether two stored custom values are equal. */
export function sameCustomValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
  }
  return a === b;
}

/**
 * The SQL that applies the patched `keys` whose merged value differs from `current` to a `custom`
 * column, or `undefined` if none differ. `merged` is `validateCustomValues()`'s result. Merged in SQL,
 * so a concurrent edit to other keys isn't lost.
 */
export function customPatch(
  column: SQLWrapper,
  current: Record<string, unknown>,
  merged: Record<string, unknown>,
  keys: readonly string[],
): SQL<CustomValues> | undefined {
  const set: Record<string, unknown> = {};
  const removed: string[] = [];
  for (const key of keys) {
    if (sameCustomValue(current[key], merged[key])) continue;
    if (Object.hasOwn(merged, key)) set[key] = merged[key];
    else removed.push(key);
  }
  if (Object.keys(set).length === 0 && removed.length === 0) return undefined;
  return sql<CustomValues>`(${column} - array[${sql.join(
    removed.map((key) => sql`${key}`),
    sql`, `,
  )}]::text[]) || ${JSON.stringify(set)}::jsonb`;
}
