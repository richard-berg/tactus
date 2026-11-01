// `org_person.create` and `org_person.update` (#30): the org's record of a person, and its custom
// values (#116). Linking an account and profile sync are #115's.
import { schema, uuidv7 } from '@tactus/db';
import {
  CustomValuesPatch,
  ORG_PERSON_UPDATED_FIELDS,
  PROFILE_FIELD_UNITS,
  ProfileFields,
  ProfileFieldsPatch,
  SHARED_PROFILE_FIELDS,
  type CustomValues,
  type OrgPersonUpdatedField,
  type ProfileFieldKey,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import {
  sameCustomValue,
  validateCustomValues,
} from '../custom-fields/validate.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound } from '../errors.ts';
import { operatorOnly } from './policies.ts';
import { changedColumns, profileColumns, tenantOf } from './profile.ts';

const { orgPerson } = schema;

export const CreateOrgPersonInput = ProfileFields.extend({
  /** Custom values (#116), checked by `validateCustomValues()`. */
  custom: CustomValuesPatch.optional(),
});
export type CreateOrgPersonInput = z.infer<typeof CreateOrgPersonInput>;

/**
 * Inserts an unlinked OrgPerson with the given fields and custom values, and emits
 * `org_person.created`. Invalid custom values are `invalid_custom_field` (422), and nothing is written.
 */
export async function createOrgPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateOrgPersonInput,
): Promise<{ orgPersonId: string }> {
  const orgId = tenantOf(ctx);
  const { custom: patch, ...fields } = input;
  const custom =
    patch === undefined
      ? {}
      : await validateCustomValues(tx, 'org_person', patch);
  const orgPersonId = uuidv7(ctx.clock);
  await tx.insert(orgPerson).values({
    orgId,
    id: orgPersonId,
    personId: null,
    ...profileColumns(fields),
    sharedFields: [],
    overriddenFields: [],
    custom: custom as CustomValues,
  });
  await tx.emit({ type: 'org_person.created', orgPersonId });
  return { orgPersonId };
}

export const createOrgPersonCommand = defineCommand({
  type: 'org_person.create',
  scope: 'org',
  input: CreateOrgPersonInput,
  system: ['seed.synthetic', 'import.commit'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createOrgPerson,
});

export const UpdateOrgPersonInput = z
  .object({
    orgPersonId: z.uuid(),
    patch: ProfileFieldsPatch.optional(),
    /** A patch of custom values (#116); `null` removes a key. */
    custom: CustomValuesPatch.optional(),
  })
  .refine((input) => input.patch !== undefined || input.custom !== undefined, {
    error: 'Expected a patch',
  });
export type UpdateOrgPersonInput = z.infer<typeof UpdateOrgPersonInput>;

/**
 * The SQL that applies the custom keys that differ from `current` to the stored `custom` value, or
 * `undefined` if none differ. Merged in SQL, so a concurrent edit to other keys isn't lost.
 */
function customUpdate(
  current: Record<string, unknown>,
  merged: Record<string, unknown>,
  keys: readonly string[],
) {
  const set: Record<string, unknown> = {};
  const removed: string[] = [];
  for (const key of keys) {
    if (sameCustomValue(current[key], merged[key])) continue;
    if (Object.hasOwn(merged, key)) set[key] = merged[key];
    else removed.push(key);
  }
  if (Object.keys(set).length === 0 && removed.length === 0) return undefined;
  return sql<CustomValues>`(${orgPerson.custom} - array[${sql.join(
    removed.map((key) => sql`${key}`),
    sql`, `,
  )}]::text[]) || ${JSON.stringify(set)}::jsonb`;
}

/**
 * Changes the org's copy of an OrgPerson's profile and its custom values, only where they differ, and
 * emits `org_person.updated` with the changed shareable fields, plus `custom` if any custom value
 * changed (never which). An admin's edit (any actor but a `system` one, such as an import) also adds
 * the changed shareable fields to `overridden_fields`, linked or not, so the person's later edits
 * don't overwrite them. Invalid custom values are `invalid_custom_field` (422), and nothing is
 * written. If nothing differs it writes and emits nothing. An ID the tenant can't see throws
 * `CommandNotFound`.
 */
export async function updateOrgPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateOrgPersonInput,
): Promise<{ changed: OrgPersonUpdatedField[] }> {
  const orgId = tenantOf(ctx);
  const where = and(
    eq(orgPerson.orgId, orgId),
    eq(orgPerson.id, input.orgPersonId),
  );
  const [current] = await tx.select().from(orgPerson).where(where);
  if (!current) throw new CommandNotFound();
  const set = changedColumns(current, input.patch ?? {});
  const units = new Set<OrgPersonUpdatedField>(
    (Object.keys(set) as ProfileFieldKey[]).map(
      (key) => PROFILE_FIELD_UNITS[key],
    ),
  );
  const shared = SHARED_PROFILE_FIELDS.filter((field) => units.has(field));
  let custom: ReturnType<typeof customUpdate>;
  if (input.custom !== undefined) {
    const merged = await validateCustomValues(
      tx,
      'org_person',
      input.custom,
      current.custom,
    );
    custom = customUpdate(current.custom, merged, Object.keys(input.custom));
    if (custom) units.add('custom');
  }
  const changed = ORG_PERSON_UPDATED_FIELDS.filter((field) => units.has(field));
  if (changed.length === 0) return { changed };
  const overrides =
    ctx.actor.kind === 'system' || shared.length === 0
      ? {}
      : {
          // Merged in SQL, so a concurrent edit's overrides aren't lost.
          overriddenFields: sql<string[]>`array(
            select distinct f from unnest(${orgPerson.overriddenFields} || array[${sql.join(
              shared.map((field) => sql`${field}`),
              sql`, `,
            )}]::text[]) as f order by f)`,
        };
  await tx
    .update(orgPerson)
    .set({ ...set, ...overrides, ...(custom ? { custom } : {}) })
    .where(where);
  await tx.emit({
    type: 'org_person.updated',
    orgPersonId: current.id,
    changed,
  });
  return { changed };
}

export const updateOrgPersonCommand = defineCommand({
  type: 'org_person.update',
  scope: 'org',
  input: UpdateOrgPersonInput,
  system: ['seed.synthetic', 'import.commit'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateOrgPerson,
});
