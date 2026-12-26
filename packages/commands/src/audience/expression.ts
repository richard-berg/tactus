// Saving an expression group (#40): validation, the DAG check, and `group.set_expression`. An
// expression is validated against the org's catalog, checked for cycles under the org's audience
// lock, and materialized in the same transaction. It never enters an event, an error, or a log.
import {
  assertAcyclicGroups,
  AudienceError,
  GroupCycleError,
  loadAudienceCatalog,
  lockAudiences,
  refreshGroup,
  validateAudience,
} from '@tactus/audience';
import { schema } from '@tactus/db';
import {
  parseAudienceExpression,
  SetGroupExpressionInput,
  type AudienceExpression,
  type AudienceIssue,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { findGroup } from '../taxonomy/shared.ts';

const { audienceMember, audienceRefresh, groupMembership, personGroup } =
  schema;

/** `invalid_audience` (422), with each issue's path and code and never a value. */
function invalidAudience(
  issues: readonly { code: string; path: AudienceIssue['path'] }[],
): CommandRejected {
  return new CommandRejected('invalid_audience', {
    status: 422,
    problemDetails: {
      issues: issues.map(({ code, path }) => ({ code, path })),
    },
  });
}

/**
 * The parsed expression, if it may be saved as `groupId`'s: it validates against the org's catalog
 * (`invalid_audience` otherwise) and keeps the groups acyclic (`group_cycle`). The caller holds the
 * audience lock.
 */
export async function checkExpression(
  tx: CommandTx,
  ctx: HandlerContext,
  groupId: string,
  input: unknown,
): Promise<AudienceExpression> {
  const orgId = tenantOf(ctx);
  const parsed = parseAudienceExpression(input);
  if (!parsed.ok) throw invalidAudience(parsed.issues);
  const expression = parsed.value;
  try {
    const catalog = await loadAudienceCatalog(tx, { orgId, expr: expression });
    const issues = validateAudience(expression, catalog);
    if (issues.length > 0) throw invalidAudience(issues);
    await assertAcyclicGroups(tx, ctx, { groupId, expression });
  } catch (error) {
    if (error instanceof GroupCycleError) {
      throw new CommandRejected('group_cycle', {
        status: 409,
        problemDetails: { cycle: error.cycle },
      });
    }
    if (error instanceof AudienceError) throw invalidAudience([error]);
    throw error;
  }
  return expression;
}

/**
 * Changes a group's expression, and with it the group's kind: `null` makes it manual and deletes
 * its materialized rows. Emits `group.expression_changed`. The same expression is a no-op. A manual
 * group that has ever had a member can't take one (`group_has_members`).
 */
export async function setGroupExpression(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetGroupExpressionInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  await lockAudiences(tx, orgId);
  const group = await findGroup(tx, orgId, input.groupId);
  // The stored ID: the input's may be upper case, which Postgres matches and strings don't.
  const groupId = group.id;
  const unchanged =
    input.expression === null
      ? group.kind === 'manual'
      : isDeepStrictEqual(group.expression, input.expression);
  if (unchanged) return { changed: false };

  const ofGroup = and(
    eq(personGroup.orgId, orgId),
    eq(personGroup.id, groupId),
  );
  const kind = input.expression === null ? 'manual' : 'expression';
  if (input.expression === null) {
    await tx
      .delete(audienceMember)
      .where(
        and(
          eq(audienceMember.orgId, orgId),
          eq(audienceMember.groupId, groupId),
        ),
      );
    await tx
      .delete(audienceRefresh)
      .where(
        and(
          eq(audienceRefresh.orgId, orgId),
          eq(audienceRefresh.groupId, groupId),
        ),
      );
    await tx.update(personGroup).set({ kind, expression: null }).where(ofGroup);
  } else {
    const expression = await checkExpression(
      tx,
      ctx,
      groupId,
      input.expression,
    );
    if (group.kind === 'manual') {
      // Locks out a concurrent `group.add_member`, whose foreign key locks this row.
      await tx.select().from(personGroup).where(ofGroup).for('update');
      const [member] = await tx
        .select({ id: groupMembership.id })
        .from(groupMembership)
        .where(
          and(
            eq(groupMembership.orgId, orgId),
            eq(groupMembership.groupId, groupId),
          ),
        )
        .limit(1);
      if (member) {
        throw new CommandRejected('group_has_members', { status: 409 });
      }
    }
    await tx.update(personGroup).set({ kind, expression }).where(ofGroup);
  }
  await tx.emit({ type: 'group.expression_changed', groupId, kind });
  if (kind === 'expression') await refreshGroup(tx, ctx, groupId);
  return { changed: true };
}

export const setGroupExpressionCommand = defineCommand({
  type: 'group.set_expression',
  scope: 'org',
  input: SetGroupExpressionInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: setGroupExpression,
});
