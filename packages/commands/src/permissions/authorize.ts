import {
  actorOrgPersonId,
  isPlatformOperator,
  type DbExecutor,
} from '@tactus/db';
import type { Capability } from '@tactus/domain';
import type { HandlerContext } from '../context.ts';
import { CommandForbidden } from '../errors.ts';
import { createPermissions, type Target } from './checker.ts';
import { defaultResolver, logPermissionFailure } from './resolvers.ts';

/** For org commands. Only runCommand may admit an opted-in system purpose. */
export function operatorOr(capability: Capability, target?: Target) {
  return async (tx: DbExecutor, ctx: HandlerContext): Promise<void> => {
    if (ctx.actor.kind !== 'person') throw new CommandForbidden();
    let orgPersonId: string | null;
    try {
      if (await isPlatformOperator(tx, ctx.actor)) return;
      orgPersonId = await actorOrgPersonId(tx, ctx);
    } catch {
      logPermissionFailure(ctx.now, 'actor');
      throw new CommandForbidden();
    }
    await createPermissions(tx, {
      orgPersonId,
      at: ctx.now,
      resolver: defaultResolver,
    }).assert(capability, target);
  };
}
