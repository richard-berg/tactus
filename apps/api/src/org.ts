import {
  CommandNotFound,
  hasLoginAccess,
  withReadTransaction,
  type Permissions,
  type Target,
} from '@tactus/commands';
import { actorOrgPersonId, getOrg, NoCurrentOrgError } from '@tactus/db';
import type { Capability } from '@tactus/domain';
import type { Context, MiddlewareHandler } from 'hono';
import {
  commandContext,
  type Actor,
  type AppDeps,
  type AppEnv,
  type OrgContext,
  type RequestContext,
} from './context.ts';
import { OrgParams } from './openapi.ts';
import { livePermissions, requestPermissions } from './permissions.ts';
import { problem, toValidationErrors } from './problems.ts';

interface Membership {
  readonly org: OrgContext;
  readonly orgPersonId: string;
}

/** The same live gate applies to an explicit org UUID and to each link in listMyOrgs. */
export async function accessibleOrg(
  pool: AppDeps['pool'],
  ctx: RequestContext,
  orgId: string,
): Promise<Membership | null> {
  const live = commandContext(ctx, orgId);
  return withReadTransaction(pool, live, async (db) => {
    try {
      const { id, slug, name, status, locale, timeZone } = await getOrg(db);
      const orgPersonId = await actorOrgPersonId(db, live);
      if (
        !orgPersonId ||
        !(await hasLoginAccess(db, {
          orgId: id,
          orgPersonId,
          at: live.wallClock.now(),
        }))
      )
        return null;
      return { org: { id, slug, name, status, locale, timeZone }, orgPersonId };
    } catch (error) {
      if (error instanceof NoCurrentOrgError) return null;
      throw error;
    }
  });
}

export function orgContext(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const { ctx } = c.var;
    if (ctx.actor.kind !== 'person') return problem(c, 'unauthenticated');
    const params = OrgParams.safeParse({ orgId: c.req.param('orgId') });
    if (!params.success)
      return problem(c, 'validation-failed', {
        errors: toValidationErrors('param', params.error),
      });
    const access = await accessibleOrg(deps.pool, ctx, params.data.orgId);
    if (!access) return problem(c, 'not-found');
    const member = { ...ctx, ...access };
    c.set('ctx', { ...member, permissions: requestPermissions(deps, member) });
    return next();
  };
}

export function requireOrg(c: Context<AppEnv>): RequestContext &
  Membership & {
    actor: Extract<Actor, { kind: 'person' }>;
    permissions: Permissions;
  } {
  const { ctx } = c.var;
  const { actor, org, orgPersonId, permissions } = ctx;
  if (actor.kind !== 'person' || !org || !orgPersonId || !permissions)
    throw new CommandNotFound();
  return { ...ctx, actor, org, orgPersonId, permissions };
}

/** Check the route capability before handing off to the command's own authorization. */
export async function orgWriteContext(
  c: Context<AppEnv>,
  capability: 'admin:write' | 'comms:write',
) {
  const ctx = requireOrg(c);
  await ctx.permissions.assert(capability);
  return { ...commandContext(ctx, ctx.org.id), source: 'admin' as const };
}

/** Authorize at the wall clock before running the domain query. */
export async function orgRead<T>(
  c: Context<AppEnv>,
  capability: Capability | null,
  fn: Parameters<typeof withReadTransaction<T>>[2],
  requested?: Target,
): Promise<T> {
  const ctx = requireOrg(c);
  const target = requested && { ...requested };
  if (capability !== null && !target) await ctx.permissions.assert(capability);
  return withReadTransaction(
    c.var.pool,
    commandContext(ctx, ctx.org.id),
    async (db) => {
      // An event can move between productions. Resolve its scope in the same
      // repeatable-read snapshot as the data, even after a prior request check.
      if (capability !== null && target)
        await livePermissions(db, ctx).assert(capability, target);
      return fn(db);
    },
  );
}
