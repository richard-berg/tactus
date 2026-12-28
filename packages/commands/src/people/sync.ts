// Account linking, shared-profile sync, and account deletion (#115, C11). A linked person's edits to
// the fields they share with an org flow into that org's copy, org by org through `forOrg()` in the
// same transaction, except for fields the org has overridden (invariant 47). Unsharing a field keeps
// the org's last copy, and deleting the account unlinks every OrgPerson without touching any copy
// (invariant 12). Event payloads hold IDs and field names only.
import {
  IanaTimeZone,
  LocaleTag,
  PROFILE_FIELD_UNITS,
  ProfileFieldsPatch,
  SHARED_PROFILE_FIELDS,
  type ProfileFieldKey,
  type SharedProfileField,
} from '@tactus/domain';
import { orgsOfPerson, schema, type Actor } from '@tactus/db';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { isUniqueViolation } from '../pg-error.ts';
import { operatorOnly } from './policies.ts';
import { managePerson } from '../permissions/directory.ts';
import {
  changedColumns,
  differingColumns,
  tenantOf,
  type ProfileColumns,
} from './profile.ts';

const { orgPerson, person, platformOperator } = schema;

type OrgPersonRow = typeof orgPerson.$inferSelect;
type PersonRow = typeof person.$inferSelect;

/** The profile columns of each shareable unit; `name` covers the three name parts. */
const UNIT_COLUMNS = Object.fromEntries(
  SHARED_PROFILE_FIELDS.map((unit) => [
    unit,
    (Object.keys(PROFILE_FIELD_UNITS) as ProfileFieldKey[]).filter(
      (key) => PROFILE_FIELD_UNITS[key] === unit,
    ),
  ]),
) as Record<SharedProfileField, ProfileFieldKey[]>;

const SharedFields = z
  .array(z.enum(SHARED_PROFILE_FIELDS))
  .transform((fields) => inOrder(fields));

/** `fields` without duplicates, in `SHARED_PROFILE_FIELDS` order. */
function inOrder(fields: Iterable<string>): SharedProfileField[] {
  const set = new Set(fields);
  return SHARED_PROFILE_FIELDS.filter((field) => set.has(field));
}

/** Refuses with `CommandForbidden` unless the actor is the person `personId`. */
export function selfOnly(ctx: { actor: Actor }, personId: string | null): void {
  if (
    personId === null ||
    ctx.actor.kind !== 'person' ||
    ctx.actor.id !== personId
  ) {
    throw new CommandForbidden();
  }
}

async function findPerson(tx: CommandTx, personId: string): Promise<PersonRow> {
  const [row] = await tx.select().from(person).where(eq(person.id, personId));
  if (!row) throw new CommandNotFound();
  return row;
}

async function findOrgPerson(
  tx: CommandTx,
  orgId: string,
  orgPersonId: string,
): Promise<OrgPersonRow> {
  const [row] = await tx
    .select()
    .from(orgPerson)
    .where(and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, orgPersonId)));
  if (!row) throw new CommandNotFound();
  return row;
}

/**
 * The person's values for `units` that the org's copy doesn't have yet, skipping overridden units;
 * and the units that actually change.
 */
function copyFrom(
  from: PersonRow,
  to: OrgPersonRow,
  units: readonly SharedProfileField[],
): { set: Partial<ProfileColumns>; changed: SharedProfileField[] } {
  const overridden = new Set(to.overriddenFields);
  const values: Partial<ProfileColumns> = {};
  for (const unit of units) {
    if (overridden.has(unit)) continue;
    for (const key of UNIT_COLUMNS[unit]) {
      Object.assign(values, { [key]: from[key] });
    }
  }
  const set = differingColumns(to, values);
  const changed = inOrder(
    (Object.keys(set) as ProfileFieldKey[]).map(
      (key) => PROFILE_FIELD_UNITS[key],
    ),
  );
  return { set, changed };
}

const byId = (row: OrgPersonRow) =>
  and(eq(orgPerson.orgId, row.orgId), eq(orgPerson.id, row.id));

export interface LinkPersonArgs {
  orgPersonId: string;
  personId: string;
  sharedFields: SharedProfileField[];
}

/**
 * Links `personId` to the tenant's OrgPerson and records what the person shares (C11): sets
 * `person_id` and `shared_fields`, copies the person's current value of each shared field the org
 * hasn't overridden, and emits `org_person.linked`. An OrgPerson that already has an account, or a
 * person already linked in this org, is `already_linked` (409). For #41's personas and Phase 1's
 * invite and claim flows.
 */
export async function linkPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  args: LinkPersonArgs,
): Promise<void> {
  const orgId = tenantOf(ctx);
  const target = await findOrgPerson(tx, orgId, args.orgPersonId);
  if (target.personId !== null) {
    throw new CommandRejected('already_linked', { status: 409 });
  }
  const from = await findPerson(tx, args.personId);
  const sharedFields = inOrder(args.sharedFields);
  const { set } = copyFrom(from, target, sharedFields);
  try {
    await tx
      .update(orgPerson)
      .set({ ...set, personId: args.personId, sharedFields })
      .where(byId(target));
  } catch (error) {
    if (isUniqueViolation(error, 'org_person_person_key')) {
      throw new CommandRejected('already_linked', { status: 409 });
    }
    throw error;
  }
  await tx.emit({
    type: 'org_person.linked',
    orgPersonId: target.id,
    personId: args.personId,
    sharedFields,
  });
}

export const LinkOrgPersonInput = z.object({
  orgPersonId: z.uuid(),
  personId: z.uuid(),
  sharedFields: SharedFields,
});
export type LinkOrgPersonInput = z.infer<typeof LinkOrgPersonInput>;

export const linkOrgPersonCommand = defineCommand({
  type: 'org_person.link',
  scope: 'org',
  input: LinkOrgPersonInput,
  system: ['seed.synthetic'],
  // This operation can copy profile fields before the account holder has confirmed sharing.
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: (tx, ctx, input) => linkPerson(tx, ctx, input),
});

export const SetSharingInput = z.object({
  orgPersonId: z.uuid(),
  sharedFields: SharedFields,
});
export type SetSharingInput = z.infer<typeof SetSharingInput>;

/**
 * Replaces what the linked person shares with the org. Newly shared fields are copied from the person
 * unless overridden; unshared ones keep the org's last copy (the org keeps what it was given). Emits
 * `org_person.sharing_changed`. The same set is a no-op.
 */
export async function setSharing(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetSharingInput,
): Promise<{ shared: SharedProfileField[]; unshared: SharedProfileField[] }> {
  const target = await findOrgPerson(tx, tenantOf(ctx), input.orgPersonId);
  if (target.personId === null) throw new CommandNotFound();
  const before = new Set(target.sharedFields);
  const after = new Set<string>(input.sharedFields);
  const shared = input.sharedFields.filter((f) => !before.has(f));
  const unshared = inOrder(target.sharedFields).filter((f) => !after.has(f));
  if (shared.length === 0 && unshared.length === 0) {
    return { shared, unshared };
  }
  const from = await findPerson(tx, target.personId);
  const { set } = copyFrom(from, target, shared);
  await tx
    .update(orgPerson)
    .set({ ...set, sharedFields: input.sharedFields })
    .where(byId(target));
  await tx.emit({
    type: 'org_person.sharing_changed',
    orgPersonId: target.id,
    shared,
    unshared,
  });
  return { shared, unshared };
}

export const setSharingCommand = defineCommand({
  type: 'org_person.set_sharing',
  scope: 'org',
  input: SetSharingInput,
  async authorize(tx, ctx, input) {
    const [row] = await tx
      .select({ personId: orgPerson.personId })
      .from(orgPerson)
      .where(
        and(
          eq(orgPerson.orgId, tenantOf(ctx)),
          eq(orgPerson.id, input.orgPersonId),
        ),
      );
    selfOnly(ctx, row?.personId ?? null);
  },
  handler: setSharing,
});

export const ClearOverrideInput = z.object({
  orgPersonId: z.uuid(),
  fields: SharedFields.refine((fields) => fields.length > 0, {
    error: 'Expected at least one field',
  }),
});
export type ClearOverrideInput = z.infer<typeof ClearOverrideInput>;

/**
 * Removes `fields` from the OrgPerson's `overridden_fields`, and re-copies the linked person's values
 * for those the person shares. Emits `org_person.override_cleared` with the fields that were
 * overridden; none of them is a no-op.
 */
export async function clearOverride(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ClearOverrideInput,
): Promise<{ fields: SharedProfileField[] }> {
  const target = await findOrgPerson(tx, tenantOf(ctx), input.orgPersonId);
  const overridden = new Set(target.overriddenFields);
  const fields = input.fields.filter((f) => overridden.has(f));
  if (fields.length === 0) return { fields };
  const cleared = new Set<string>(fields);
  const overriddenFields = target.overriddenFields.filter(
    (f) => !cleared.has(f),
  );
  let set: Partial<ProfileColumns> = {};
  if (target.personId !== null) {
    const shared = new Set(target.sharedFields);
    const from = await findPerson(tx, target.personId);
    ({ set } = copyFrom(
      from,
      { ...target, overriddenFields },
      fields.filter((f) => shared.has(f)),
    ));
  }
  await tx
    .update(orgPerson)
    .set({ ...set, overriddenFields })
    .where(byId(target));
  await tx.emit({
    type: 'org_person.override_cleared',
    orgPersonId: target.id,
    fields,
  });
  return { fields };
}

export const clearOverrideCommand = defineCommand({
  type: 'org_person.clear_override',
  scope: 'org',
  input: ClearOverrideInput,
  authorize: managePerson,
  handler: clearOverride,
});

export const UpdateProfileInput = z
  .object({
    /** The actor's own person (self only). */
    personId: z.uuid(),
    patch: ProfileFieldsPatch.optional(),
    /** `null` means the device's zone. */
    timeZone: IanaTimeZone.nullable().optional(),
    /** `null` means the org's. */
    locale: LocaleTag.nullable().optional(),
    hideDeclinedEvents: z.boolean().optional(),
  })
  .refine(
    (input) =>
      input.patch !== undefined ||
      input.timeZone !== undefined ||
      input.locale !== undefined ||
      input.hideDeclinedEvents !== undefined,
    { error: 'Expected a change' },
  );
export type UpdateProfileInput = z.infer<typeof UpdateProfileInput>;

/**
 * Updates the person's own profile and preferences, then, for each linked org (`orgsOfPerson()`) in
 * `forOrg()`, the org's copy of every changed field the person shares there and the org hasn't
 * overridden, emitting `org_person.profile_synced` where something changed. All in one transaction:
 * a failure in any org rolls back the person row too (C11). With no change it writes nothing.
 */
export async function updateProfile(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateProfileInput,
): Promise<{ changed: SharedProfileField[]; synced: number }> {
  const current = await findPerson(tx, input.personId);
  const set: Partial<PersonRow> = changedColumns(current, input.patch ?? {});
  const changed = inOrder(
    (Object.keys(set) as ProfileFieldKey[]).map(
      (key) => PROFILE_FIELD_UNITS[key],
    ),
  );
  if (input.timeZone !== undefined && input.timeZone !== current.timeZone) {
    set.timeZone = input.timeZone;
  }
  if (input.locale !== undefined && input.locale !== current.locale) {
    set.locale = input.locale;
  }
  if (
    input.hideDeclinedEvents !== undefined &&
    input.hideDeclinedEvents !== current.hideDeclinedEvents
  ) {
    set.hideDeclinedEvents = input.hideDeclinedEvents;
  }
  if (Object.keys(set).length === 0) return { changed, synced: 0 };
  // Another edit can change a different part of the shared name while this update waits.
  const [updated] = await tx
    .update(person)
    .set(set)
    .where(eq(person.id, current.id))
    .returning();
  if (!updated) throw new CommandNotFound();
  if (changed.length === 0) return { changed, synced: 0 };
  let synced = 0;
  for (const { orgId, orgPersonId } of await orgsOfPerson(tx, updated.id)) {
    synced += await tx.forOrg(orgId, async (otx) => {
      const target = await findOrgPerson(otx, orgId, orgPersonId);
      const shared = new Set(target.sharedFields);
      const copy = copyFrom(
        updated,
        target,
        changed.filter((unit) => shared.has(unit)),
      );
      if (copy.changed.length === 0) return 0;
      await otx.update(orgPerson).set(copy.set).where(byId(target));
      await otx.emit({
        type: 'org_person.profile_synced',
        orgPersonId: target.id,
        changed: copy.changed,
      });
      return 1;
    });
  }
  return { changed, synced };
}

export const updateProfileCommand = defineCommand({
  type: 'person.update_profile',
  scope: 'platform',
  input: UpdateProfileInput,
  authorize: (_tx, ctx, input) => {
    selfOnly(ctx, input.personId);
    return Promise.resolve();
  },
  handler: updateProfile,
});

export const DeletePersonInput = z.object({ personId: z.uuid() });
export type DeletePersonInput = z.infer<typeof DeletePersonInput>;

/**
 * Deletes a person's account (invariant 12): for each linked org, in `forOrg()`, sets the OrgPerson's
 * `person_id` to NULL and `shared_fields` to `{}`, keeping every copied value and
 * `overridden_fields`, and emits `org_person.unlinked`; then deletes the `person` row (the link
 * mirror empties through #30's trigger). A platform operator's account is `operator_account` (409).
 * The person's old values stay in `global_audit_log` until a person purge (C11).
 */
export async function deletePerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: DeletePersonInput,
): Promise<{ unlinked: number }> {
  const target = await findPerson(tx, input.personId);
  const [operator] = await tx
    .select({ personId: platformOperator.personId })
    .from(platformOperator)
    .where(eq(platformOperator.personId, target.id));
  if (operator) {
    throw new CommandRejected('operator_account', { status: 409 });
  }
  const links = await orgsOfPerson(tx, target.id);
  for (const { orgId, orgPersonId } of links) {
    await tx.forOrg(orgId, async (otx) => {
      await otx
        .update(orgPerson)
        .set({ personId: null, sharedFields: [] })
        .where(and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, orgPersonId)));
      await otx.emit({
        type: 'org_person.unlinked',
        orgPersonId,
        reason: 'account_deleted',
      });
    });
  }
  await tx.delete(person).where(eq(person.id, target.id));
  return { unlinked: links.length };
}

export const deletePersonCommand = defineCommand({
  type: 'person.delete',
  scope: 'platform',
  input: DeletePersonInput,
  async authorize(tx, ctx, input) {
    if (ctx.actor.kind === 'person' && ctx.actor.id === input.personId) return;
    await operatorOnly(tx, ctx);
  },
  handler: deletePerson,
});
