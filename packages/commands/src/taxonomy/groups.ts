// `group.create`, `group.update`, `group.add_member`, and `group.remove_member` (#35), and the
// operation `recordGroupMembershipHistory()`. `group.create` also makes expression groups (#40);
// `group.set_expression` (../audience/) edits them. Memberships are time-ranged facts (#29) with the two write shapes of #31: *set*
// (`replaceFact()` at an instant, splicing later facts, C6) and *record history* (`openFact()` with a
// given range, for imports).
import { lockAudiences, refreshGroup } from '@tactus/audience';
import {
  closeFact,
  openFact,
  replaceFact,
  schema,
  truncateInstant,
  uuidv7,
  type InstantRange,
} from '@tactus/db';
import {
  CreateGroupInput,
  GroupMemberInput,
  UpdateGroupInput,
  type GroupField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { checkExpression } from '../audience/expression.ts';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { manageDirectory } from '../permissions/directory.ts';
import { prepareCorrection } from '../import/history.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName, requireOrgPerson } from '../structure/shared.ts';
import {
  atOf,
  findGroup,
  findManualGroup,
  openOf,
  inEffectBy,
} from './shared.ts';

const { groupMembership, personGroup } = schema;

/**
 * Inserts a group and emits `group.defined`. A taken name is `name_taken`. An expression group's
 * expression is checked as `group.set_expression` checks it, and its members are materialized.
 */
export async function createGroup(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateGroupInput,
): Promise<{ groupId: string }> {
  const orgId = tenantOf(ctx);
  const groupId = uuidv7(ctx.clock);
  const kind = input.kind ?? 'manual';
  let expression = null;
  if (kind === 'expression') {
    await lockAudiences(tx, orgId);
    ({ expression } = await checkExpression(
      tx,
      ctx,
      groupId,
      input.expression,
    ));
  }
  await rejectTakenName('person_group_name_idx', () =>
    tx.insert(personGroup).values({
      orgId,
      id: groupId,
      name: input.name,
      kind,
      expression,
    }),
  );
  await tx.emit({
    type: 'group.defined',
    groupId,
    name: input.name,
    kind,
  });
  if (kind === 'expression') await refreshGroup(tx, ctx, groupId);
  return { groupId };
}

export const createGroupCommand = defineCommand({
  type: 'group.create',
  scope: 'org',
  input: CreateGroupInput,
  system: ['seed.synthetic'],
  authorize: manageDirectory,
  handler: createGroup,
});

/** Renames a group and emits `group.changed`. The same name is a no-op; a taken one is `name_taken`. */
export async function updateGroup(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateGroupInput,
): Promise<{ changed: GroupField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findGroup(tx, orgId, input.groupId);
  if (current.name === input.name) return { changed: [] };
  await rejectTakenName('person_group_name_idx', () =>
    tx
      .update(personGroup)
      .set({ name: input.name })
      .where(and(eq(personGroup.orgId, orgId), eq(personGroup.id, current.id))),
  );
  await tx.emit({
    type: 'group.changed',
    groupId: current.id,
    changedFields: ['name'],
  });
  return { changed: ['name'] };
}

export const updateGroupCommand = defineCommand({
  type: 'group.update',
  scope: 'org',
  input: UpdateGroupInput,
  authorize: manageDirectory,
  handler: updateGroup,
});

type Key = { orgId: string; groupId: string; orgPersonId: string };

// Share the existing removal lock with additions, even when there's no row to lock.
// A separate read sees the previous commit without assigning a transaction ID to a no-op
// (invariant 41).
async function openMembershipForChange(tx: CommandTx, key: Key) {
  const lockKey =
    `tactus.group.remove_member:${key.orgId}:${key.groupId}:${key.orgPersonId}`.toLowerCase();
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`,
  );
  const rows = await tx
    .select({
      id: groupMembership.id,
      validDuring: groupMembership.validDuring,
    })
    .from(groupMembership)
    .where(
      and(
        eq(groupMembership.orgId, key.orgId),
        eq(groupMembership.groupId, key.groupId),
        eq(groupMembership.orgPersonId, key.orgPersonId),
      ),
    );
  return openOf(rows);
}

/**
 * Makes the person a member of the manual group from `at` (default: the command's instant) onward,
 * with `replaceFact()`: it deletes the key's memberships that start at or after `at` (C6) and opens
 * `[at, )`. An open membership that started at or before `at` makes it a no-op (no event), returning that
 * membership's ID. `at` inside a closed past membership fails with `fact_overlap`. An expression group
 * is `group_not_manual`.
 */
export async function addGroupMember(
  tx: CommandTx,
  ctx: HandlerContext,
  input: GroupMemberInput,
): Promise<{ changed: boolean; groupMembershipId: string | null }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    groupId: input.groupId,
    orgPersonId: input.orgPersonId,
  };
  await findManualGroup(tx, key.orgId, key.groupId);
  await requireOrgPerson(tx, key.orgId, key.orgPersonId);
  const at = atOf(ctx, input.at);
  const open = await openMembershipForChange(tx, key);
  if (open && inEffectBy(open, at)) {
    return { changed: false, groupMembershipId: open.id };
  }
  const groupMembershipId = uuidv7(ctx.clock);
  const { changed } = await replaceFact(tx, groupMembership, {
    key,
    at,
    id: groupMembershipId,
    values: {},
  });
  // History imports use openFact() directly. Emit only if replaceFact() inserted a row.
  if (!changed) return { changed: false, groupMembershipId: null };
  await tx.emit({
    type: 'group.member_added',
    groupId: key.groupId,
    orgPersonId: key.orgPersonId,
    at: at.toString(),
  });
  return { changed: true, groupMembershipId };
}

export const addGroupMemberCommand = defineCommand({
  type: 'group.add_member',
  scope: 'org',
  input: GroupMemberInput,
  system: ['seed.synthetic'],
  authorize: manageDirectory,
  handler: addGroupMember,
});

/**
 * Ends the person's open membership at `at` (default: the command's instant) with `closeFact()`; one
 * that starts at or after `at` never took effect and is deleted. Emits `group.member_removed`. With
 * no open membership it's a no-op.
 */
export async function removeGroupMember(
  tx: CommandTx,
  ctx: HandlerContext,
  input: GroupMemberInput,
): Promise<{ changed: boolean }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    groupId: input.groupId,
    orgPersonId: input.orgPersonId,
  };
  await findGroup(tx, key.orgId, key.groupId);
  await requireOrgPerson(tx, key.orgId, key.orgPersonId);
  const at = atOf(ctx, input.at);
  if (!(await openMembershipForChange(tx, key))) return { changed: false };
  const { closedId, deletedIds } = await closeFact(tx, groupMembership, {
    key,
    at,
  });
  if (closedId === null && deletedIds.length === 0) return { changed: false };
  await tx.emit({
    type: 'group.member_removed',
    groupId: key.groupId,
    orgPersonId: key.orgPersonId,
    at: at.toString(),
  });
  return { changed: true };
}

export const removeGroupMemberCommand = defineCommand({
  type: 'group.remove_member',
  scope: 'org',
  input: GroupMemberInput,
  authorize: manageDirectory,
  handler: removeGroupMember,
});

export interface RecordGroupMembershipHistoryInput {
  groupId: string;
  orgPersonId: string;
  /** Such as `seasonRange()` of an imported season. */
  validDuring: InstantRange;
  /** Already bound by import.commit_batch for a retry or C6 correction. */
  existingId?: string | undefined;
}

/**
 * Inserts a membership with the given, possibly closed, range (`openFact()`), for imports (#56) and
 * #121; there's no command. Checks as `group.add_member` does. An overlap fails with `23P01`, which
 * `runCommand()` reports as `fact_overlap`. Emits `group.member_added` at the start, and
 * `group.member_removed` at the end if the range is closed.
 */
export async function recordGroupMembershipHistory(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordGroupMembershipHistoryInput,
): Promise<{ groupMembershipId: string; unchanged?: true }> {
  const orgId = tenantOf(ctx);
  await findManualGroup(tx, orgId, input.groupId);
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  if (
    input.existingId !== undefined &&
    (await prepareCorrection(
      tx,
      ctx,
      groupMembership,
      input.existingId,
      input.validDuring,
      eq(groupMembership.orgPersonId, input.orgPersonId),
      eq(groupMembership.groupId, input.groupId),
    )) === 'unchanged'
  ) {
    return { groupMembershipId: input.existingId, unchanged: true };
  }
  const groupMembershipId = input.existingId ?? uuidv7(ctx.clock);
  const validDuring = {
    from: truncateInstant(input.validDuring.from),
    to: input.validDuring.to && truncateInstant(input.validDuring.to),
  };
  await openFact(tx, groupMembership, {
    orgId,
    id: groupMembershipId,
    groupId: input.groupId,
    orgPersonId: input.orgPersonId,
    validDuring,
  });
  const ids = { groupId: input.groupId, orgPersonId: input.orgPersonId };
  await tx.emit({
    type: 'group.member_added',
    ...ids,
    at: validDuring.from.toString(),
  });
  if (validDuring.to !== null) {
    await tx.emit({
      type: 'group.member_removed',
      ...ids,
      at: validDuring.to.toString(),
    });
  }
  return { groupMembershipId };
}
