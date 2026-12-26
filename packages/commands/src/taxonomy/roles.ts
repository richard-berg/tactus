// `role.grant` and `role.revoke` (#35). Role assignments are time-ranged facts (#29) keyed by
// (person, role, scope); they're the source of authorization, which #118 checks. Only these commands
// write them. An org that has an org-wide `org_admin` always keeps one (decision 9).
import { Temporal } from '@tactus/clock';
import { closeFact, replaceFact, schema, uuidv7 } from '@tactus/db';
import {
  GrantRoleInput,
  isValidRoleScope,
  RevokeRoleInput,
  type OrgRole,
} from '@tactus/domain';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { findProduction } from '../schedule/shared.ts';
import { requireOrgPerson } from '../structure/shared.ts';
import { atOf, findGroup, openOf, inEffectBy } from './shared.ts';

const { roleAssignment } = schema;

/**
 * Grants `role` to the person from `at` (default: the command's instant) onward, scoped to a group
 * (manual or expression, X2), a production (`production_manager`), or the whole org. A scope that
 * breaks decision 8 is `invalid_role_scope` (422). The same grant already open since `at` or earlier is a
 * no-op that returns its ID. Otherwise `replaceFact()` (splicing a later grant of the same key, C6);
 * `at` inside a closed past grant is `fact_overlap`. Another org's person, group, or production is
 * `CommandNotFound`.
 */
export async function grantRole(
  tx: CommandTx,
  ctx: HandlerContext,
  input: GrantRoleInput,
): Promise<{ changed: boolean; roleAssignmentId: string | null }> {
  const orgId = tenantOf(ctx);
  const scope = {
    scopeGroupId: input.scopeGroupId ?? null,
    productionId: input.productionId ?? null,
  };
  if (!isValidRoleScope(input.role, scope)) {
    throw new CommandRejected('invalid_role_scope', { status: 422 });
  }
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  if (scope.scopeGroupId !== null) {
    await findGroup(tx, orgId, scope.scopeGroupId);
  }
  if (scope.productionId !== null) {
    await findProduction(tx, orgId, scope.productionId);
  }
  const at = atOf(ctx, input.at);
  const key = {
    orgId,
    orgPersonId: input.orgPersonId,
    role: input.role,
    ...scope,
  };
  // Found before any lock: a lock assigns a transaction ID (invariant 41).
  const rows = await tx
    .select({ id: roleAssignment.id, validDuring: roleAssignment.validDuring })
    .from(roleAssignment)
    .where(
      and(
        eq(roleAssignment.orgId, orgId),
        eq(roleAssignment.orgPersonId, input.orgPersonId),
        eq(roleAssignment.role, input.role),
        scope.scopeGroupId === null
          ? isNull(roleAssignment.scopeGroupId)
          : eq(roleAssignment.scopeGroupId, scope.scopeGroupId),
        scope.productionId === null
          ? isNull(roleAssignment.productionId)
          : eq(roleAssignment.productionId, scope.productionId),
      ),
    );
  const open = openOf(rows);
  if (open && inEffectBy(open, at)) {
    return { changed: false, roleAssignmentId: open.id };
  }
  const roleAssignmentId = uuidv7(ctx.clock);
  const { changed } = await replaceFact(tx, roleAssignment, {
    key,
    at,
    id: roleAssignmentId,
    values: {},
  });
  if (!changed) return { changed: false, roleAssignmentId: null };
  await tx.emit({
    type: 'role_assignment.granted',
    roleAssignmentId,
    orgPersonId: input.orgPersonId,
    role: input.role,
    ...scope,
    at: at.toString(),
  });
  return { changed: true, roleAssignmentId };
}

export const grantRoleCommand = defineCommand({
  type: 'role.grant',
  scope: 'org',
  input: GrantRoleInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: grantRole,
});

/**
 * Whether another org-wide `org_admin` grant is open and in effect by `at`. Locks the org-wide admin
 * grants first, so two admins can't revoke each other at once and leave none.
 */
async function anotherAdmin(
  tx: CommandTx,
  orgId: string,
  except: string,
  at: Temporal.Instant,
): Promise<boolean> {
  const admins = await tx
    .select({ id: roleAssignment.id, validDuring: roleAssignment.validDuring })
    .from(roleAssignment)
    .where(
      and(
        eq(roleAssignment.orgId, orgId),
        eq(roleAssignment.role, 'org_admin'),
        isNull(roleAssignment.scopeGroupId),
        sql`upper_inf(${roleAssignment.validDuring})`,
      ),
    )
    .for('update');
  return admins.some(
    (row) =>
      row.id !== except &&
      Temporal.Instant.compare(row.validDuring.from, at) <= 0,
  );
}

/**
 * Ends a role assignment at `at` (default: the command's instant) with `closeFact()`; one that starts
 * at or after `at` never took effect and is deleted. Emits `role_assignment.revoked`. Ending the last
 * open org-wide `org_admin` is `last_org_admin` (409): another must be in effect by `at`. An already
 * closed assignment is a no-op.
 */
export async function revokeRole(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RevokeRoleInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  // Wait before reading so a competing revocation sees the committed range. A row
  // lock would assign a transaction ID even to a no-op (invariant 41).
  const lockKey =
    `tactus.role.revoke:${orgId}:${input.roleAssignmentId}`.toLowerCase();
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`,
  );
  const [current] = await tx
    .select()
    .from(roleAssignment)
    .where(
      and(
        eq(roleAssignment.orgId, orgId),
        eq(roleAssignment.id, input.roleAssignmentId),
      ),
    );
  if (!current) throw new CommandNotFound();
  if (current.validDuring.to !== null) return { changed: false };
  const at = atOf(ctx, input.at);
  if (
    current.role === 'org_admin' &&
    current.scopeGroupId === null &&
    !(await anotherAdmin(tx, orgId, current.id, at))
  ) {
    throw new CommandRejected('last_org_admin', { status: 409 });
  }
  const { closedId, deletedIds } = await closeFact(tx, roleAssignment, {
    key: { orgId, id: current.id },
    at,
  });
  if (closedId === null && deletedIds.length === 0) return { changed: false };
  await tx.emit({
    type: 'role_assignment.revoked',
    roleAssignmentId: current.id,
    orgPersonId: current.orgPersonId,
    role: current.role as OrgRole,
    at: at.toString(),
  });
  return { changed: true };
}

export const revokeRoleCommand = defineCommand({
  type: 'role.revoke',
  scope: 'org',
  input: RevokeRoleInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: revokeRole,
});
