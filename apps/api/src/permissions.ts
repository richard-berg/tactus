import {
  CommandForbidden,
  CommandNotFound,
  createPermissions,
  defaultResolver,
  isSelfOrgPerson,
  permissionTargetKey,
  withReadTransaction,
  type Permissions,
  type Target,
} from '@tactus/commands';
import type { DbExecutor } from '@tactus/db';
import type { Capability } from '@tactus/domain';
import {
  commandContext,
  type AppDeps,
  type OrgContext,
  type RequestContext,
} from './context.ts';

export function livePermissions(
  db: DbExecutor,
  ctx: RequestContext & { orgPersonId: string },
): Permissions {
  return createPermissions(db, {
    orgPersonId: ctx.orgPersonId,
    at: ctx.wallClock.now(),
    resolver: defaultResolver,
    logger: ctx.log,
  });
}

/** Share in-flight answers within this request. Never retain a transaction or a checker. */
export function requestPermissions(
  deps: AppDeps,
  ctx: RequestContext & { org: OrgContext; orgPersonId: string },
): Permissions {
  // Capture the access-time context before any as-of middleware replaces the domain clock.
  const live = commandContext(ctx, ctx.org.id);
  const answers = new Map<string, Promise<void>>();
  let orgGrants: Promise<ReadonlySet<Capability>> | undefined;

  function check<T>(fn: (permissions: Permissions) => Promise<T>) {
    return withReadTransaction(deps.pool, live, (db) =>
      fn(livePermissions(db, ctx)),
    );
  }

  function assert(capability: Capability, requested: Target = { kind: 'org' }) {
    // Bind both the key and the asynchronous lookup to the same target.
    const target = { ...requested };
    const key = `${capability}:${permissionTargetKey(target)}`;
    const cached = answers.get(key);
    if (cached) return cached;
    const answer = check((permissions) =>
      permissions.assert(capability, target),
    );
    answers.set(key, answer);
    return answer;
  }

  return {
    assert,
    async can(capability, target) {
      try {
        await assert(capability, target);
        return true;
      } catch (error) {
        if (
          error instanceof CommandForbidden ||
          error instanceof CommandNotFound
        )
          return false;
        throw error;
      }
    },
    async orgCapabilities() {
      orgGrants ??= check((permissions) => permissions.orgCapabilities());
      return new Set(await orgGrants);
    },
    isSelf: (id) => isSelfOrgPerson(ctx.orgPersonId, id),
  };
}
