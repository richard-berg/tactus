// `org_person.create` and `org_person.update` (#30): the org's record of a person. Linking an
// account and profile sync are #115's.
import { schema, uuidv7 } from '@tactus/db';
import {
  PROFILE_FIELD_UNITS,
  ProfileFields,
  ProfileFieldsPatch,
  SHARED_PROFILE_FIELDS,
  type ProfileFieldKey,
  type SharedProfileField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound } from '../errors.ts';
import { operatorOnly } from './policies.ts';
import { changedColumns, profileColumns, tenantOf } from './profile.ts';

const { orgPerson } = schema;

/** Inserts an unlinked OrgPerson with the given fields, and emits `org_person.created`. */
export async function createOrgPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ProfileFields,
): Promise<{ orgPersonId: string }> {
  const orgId = tenantOf(ctx);
  const orgPersonId = uuidv7(ctx.clock);
  await tx.insert(orgPerson).values({
    orgId,
    id: orgPersonId,
    personId: null,
    ...profileColumns(input),
    sharedFields: [],
    overriddenFields: [],
  });
  await tx.emit({ type: 'org_person.created', orgPersonId });
  return { orgPersonId };
}

export const createOrgPersonCommand = defineCommand({
  type: 'org_person.create',
  scope: 'org',
  input: ProfileFields,
  system: ['seed.synthetic', 'import.commit'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createOrgPerson,
});

export const UpdateOrgPersonInput = z.object({
  orgPersonId: z.uuid(),
  patch: ProfileFieldsPatch,
});
export type UpdateOrgPersonInput = z.infer<typeof UpdateOrgPersonInput>;

/**
 * Changes the org's copy of an OrgPerson's profile, only in the given fields that differ, and
 * emits `org_person.updated` with the changed shareable fields. An admin's edit (any actor but a
 * `system` one, such as an import) also adds them to `overridden_fields`, linked or not, so the
 * person's later edits don't overwrite them. If nothing differs it writes and emits nothing.
 * An ID the tenant can't see throws `CommandNotFound`.
 */
export async function updateOrgPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateOrgPersonInput,
): Promise<{ changed: SharedProfileField[] }> {
  const orgId = tenantOf(ctx);
  const where = and(
    eq(orgPerson.orgId, orgId),
    eq(orgPerson.id, input.orgPersonId),
  );
  const [current] = await tx.select().from(orgPerson).where(where);
  if (!current) throw new CommandNotFound();
  const set = changedColumns(current, input.patch);
  const units = new Set(
    (Object.keys(set) as ProfileFieldKey[]).map(
      (key) => PROFILE_FIELD_UNITS[key],
    ),
  );
  const changed = SHARED_PROFILE_FIELDS.filter((field) => units.has(field));
  if (changed.length === 0) return { changed };
  const overrides =
    ctx.actor.kind === 'system'
      ? {}
      : {
          // Merged in SQL, so a concurrent edit's overrides aren't lost.
          overriddenFields: sql<string[]>`array(
            select distinct f from unnest(${orgPerson.overriddenFields} || array[${sql.join(
              changed.map((field) => sql`${field}`),
              sql`, `,
            )}]::text[]) as f order by f)`,
        };
  await tx
    .update(orgPerson)
    .set({ ...set, ...overrides })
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
  system: ['import.commit'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateOrgPerson,
});
