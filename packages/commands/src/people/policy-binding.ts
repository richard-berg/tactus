import {
  AudienceError,
  loadAudienceCatalog,
  validateAudience,
} from '@tactus/audience';
import { getOrg, schema, uuidv7 } from '@tactus/db';
import {
  parseAudienceExpression,
  POLICY_KINDS,
  REQUIRED_POLICIES,
  type AudienceExpression,
  type AudienceIssue,
  type Expr,
} from '@tactus/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { operatorOnly } from './policies.ts';
import { tenantOf } from './profile.ts';

function invalidAudience(
  issues: readonly { path: AudienceIssue['path']; code: string }[],
): never {
  throw new CommandRejected('invalid_audience', {
    status: 422,
    problemDetails: {
      issues: issues.map((issue) => ({ path: issue.path, code: issue.code })),
    },
  });
}

export async function validatePolicyAudience(
  tx: CommandTx,
  input: unknown,
): Promise<AudienceExpression> {
  const parsed = parseAudienceExpression(input);
  if (!parsed.ok) invalidAudience(parsed.issues);
  const org = await getOrg(tx);
  const ids = new Set<string>();
  const pending: Expr[] = [parsed.value.root];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    if (node.kind === 'inGroup') ids.add(node.group);
    else if (node.kind === 'and' || node.kind === 'or')
      pending.push(...node.of);
    else if (node.kind === 'not') pending.push(node.of);
    else if (node.kind === 'performed' && node.where) pending.push(node.where);
  }
  if (ids.size) {
    const groups = await tx
      .select({ id: schema.personGroup.id })
      .from(schema.personGroup)
      .where(
        and(
          eq(schema.personGroup.orgId, org.id),
          inArray(schema.personGroup.id, [...ids]),
        ),
      );
    const found = new Set(groups.map((group) => group.id));
    for (const groupId of ids)
      if (!found.has(groupId))
        throw new CommandRejected('unknown_group', {
          status: 422,
          problemDetails: { groupId },
        });
  }
  try {
    const catalog = await loadAudienceCatalog(tx, {
      orgId: org.id,
      expr: parsed.value,
    });
    const issues = validateAudience(parsed.value, catalog);
    if (issues.length) invalidAudience(issues);
  } catch (error) {
    if (!(error instanceof AudienceError)) throw error;
    invalidAudience([{ code: error.code, path: error.path }]);
  }
  return parsed.value;
}

export const SetPolicyBindingInput = z.object({
  policy: z.enum(POLICY_KINDS),
  audience: z.unknown(),
});
export type SetPolicyBindingInput = z.infer<typeof SetPolicyBindingInput>;
export async function setPolicyBinding(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetPolicyBindingInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  const audience = await validatePolicyAudience(tx, input.audience);
  const where = and(
    eq(schema.policyBinding.orgId, orgId),
    eq(schema.policyBinding.policy, input.policy),
  );
  const [current] = await tx.select().from(schema.policyBinding).where(where);
  if (current && isDeepStrictEqual(current.audience, audience))
    return { changed: false };
  if (current)
    await tx.update(schema.policyBinding).set({ audience }).where(where);
  else
    await tx
      .insert(schema.policyBinding)
      .values({ orgId, id: uuidv7(ctx.clock), policy: input.policy, audience });
  await tx.emit({ type: 'policy_binding.set', policy: input.policy });
  return { changed: true };
}
export const setPolicyBindingCommand = defineCommand({
  type: 'policy_binding.set',
  scope: 'org',
  input: SetPolicyBindingInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  system: ['seed.synthetic', 'import.commit'],
  handler: setPolicyBinding,
});

export const ClearPolicyBindingInput = z.object({
  policy: z.enum(POLICY_KINDS),
});
export type ClearPolicyBindingInput = z.infer<typeof ClearPolicyBindingInput>;
export async function clearPolicyBinding(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ClearPolicyBindingInput,
): Promise<{ cleared: boolean }> {
  const orgId = tenantOf(ctx);
  if (REQUIRED_POLICIES.some((policy) => policy === input.policy))
    throw new CommandRejected('required_policy', { status: 409 });
  const rows = await tx
    .delete(schema.policyBinding)
    .where(
      and(
        eq(schema.policyBinding.orgId, orgId),
        eq(schema.policyBinding.policy, input.policy),
      ),
    )
    .returning({ id: schema.policyBinding.id });
  if (!rows.length) return { cleared: false };
  await tx.emit({ type: 'policy_binding.cleared', policy: input.policy });
  return { cleared: true };
}
export const clearPolicyBindingCommand = defineCommand({
  type: 'policy_binding.clear',
  scope: 'org',
  input: ClearPolicyBindingInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  system: ['seed.synthetic'],
  handler: clearPolicyBinding,
});
