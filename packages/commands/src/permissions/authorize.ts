import {
  actorOrgPersonId,
  isPlatformOperator,
  type DbExecutor,
} from '@tactus/db';
import type { Capability } from '@tactus/domain';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandForbidden } from '../errors.ts';
import { createPermissions, type Permissions, type Target } from './checker.ts';
import { defaultResolver, logPermissionFailure } from './resolvers.ts';

/** Bind a shared policy to each full input so defineCommand keeps the schema's
 * type even when authorization only needs a few fields. */
export type Policy<Input> = (
  tx: CommandTx,
  ctx: HandlerContext,
  input: Input,
) => Promise<void>;

/** One checker for all targets, self-service and sensitive inputs in a command.
 * Only runCommand may admit an opted-in system purpose. */
export async function operatorOrCheck(
  tx: DbExecutor,
  ctx: HandlerContext,
  check: (permissions: Permissions) => Promise<void>,
): Promise<void> {
  if (ctx.actor.kind !== 'person') throw new CommandForbidden();
  let orgPersonId: string | null;
  try {
    if (await isPlatformOperator(tx, ctx.actor)) return;
    orgPersonId = await actorOrgPersonId(tx, ctx);
  } catch {
    logPermissionFailure(ctx.now, 'actor');
    throw new CommandForbidden();
  }
  await check(
    createPermissions(tx, {
      orgPersonId,
      at: ctx.now,
      resolver: defaultResolver,
    }),
  );
}

export function operatorOr(capability: Capability, target?: Target) {
  return (tx: DbExecutor, ctx: HandlerContext) =>
    operatorOrCheck(tx, ctx, (permissions) =>
      permissions.assert(capability, target),
    );
}
