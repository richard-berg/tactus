import {
  isInExpressionGroup,
  lockAudiences,
  type AudienceExecutor,
} from '@tactus/audience';
import { FixedClock, type Temporal } from '@tactus/clock';
import { activeAt, schema, sensitiveColumns } from '@tactus/db';
import {
  createLogger,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import { and, eq, sql } from 'drizzle-orm';
import { AsyncLocalStorage } from 'node:async_hooks';

export interface AudienceResolver {
  /** A negative answer is final. Unknown groups defer to the next resolver. */
  contains(
    tx: AudienceExecutor,
    groupId: string,
    orgPersonId: string,
    at: Temporal.Instant,
    logger?: Logger,
  ): Promise<boolean | undefined>;
}

/** Never pass an exception here. Even its message can contain SQL parameters. */
export function logPermissionFailure(
  at: Temporal.Instant,
  stage: 'actor' | 'target' | 'assignments' | 'scope' | 'expression',
  logger?: Logger,
): void {
  const log =
    logger ??
    createLogger({
      clock: new FixedClock(at),
      policy: redactionPolicy(sensitiveColumns(schema)),
    });
  log.error({ component: 'permissions', stage }, 'Permission check failed');
}

const { personGroup, groupMembership } = schema;
const currentOrg = sql`public.tactus_org_id()`;

async function tenantMatches(tx: AudienceExecutor, lookup: LookupState) {
  if (lookup.failed) return false;
  if (lookup.orgId === undefined) return true;
  const [tenant] = await tx
    .select({ orgId: schema.org.id })
    .from(schema.org)
    .where(eq(schema.org.id, currentOrg));
  if (tenant?.orgId !== lookup.orgId) lookup.failed = true;
  return !lookup.failed;
}

// A writer may change a group from expression to manual. Both probes must
// see the same group kind, including when an external resolver is appended.
async function lockGroup(tx: AudienceExecutor, groupId: string) {
  const lookup = evaluation.getStore();
  if (lookup && !(await tenantMatches(tx, lookup))) return undefined;
  const [group] = await tx
    .select({ orgId: personGroup.orgId })
    .from(personGroup)
    .where(and(eq(personGroup.orgId, currentOrg), eq(personGroup.id, groupId)));
  if (!group) return undefined;
  await lockAudiences(tx, group.orgId);
  return group.orgId;
}

export const manualGroupResolver: AudienceResolver = {
  async contains(tx, groupId, orgPersonId, at) {
    if (!(await lockGroup(tx, groupId))) return undefined;
    const [group] = await tx
      .select({ memberId: groupMembership.id })
      .from(personGroup)
      .leftJoin(
        groupMembership,
        and(
          eq(groupMembership.orgId, personGroup.orgId),
          eq(groupMembership.groupId, personGroup.id),
          eq(groupMembership.orgPersonId, orgPersonId),
          activeAt(groupMembership.validDuring, at),
        ),
      )
      .where(
        and(
          eq(personGroup.orgId, currentOrg),
          eq(personGroup.id, groupId),
          eq(personGroup.kind, 'manual'),
        ),
      );
    return group === undefined ? undefined : group.memberId !== null;
  },
};

type Lookup = Parameters<AudienceResolver['contains']>;
type Resolution = boolean | undefined | 'failed';

// A forwarding resolver can copy the executor or bind its methods. Keep
// failure local to this async call, independent of that object's identity.
interface LookupState {
  failed: boolean;
  orgId?: string;
}

const evaluation = new AsyncLocalStorage<LookupState>();

export function resolveForTenant(
  orgId: string,
  resolver: AudienceResolver,
  ...args: Lookup
): Promise<Resolution> {
  return evaluation.run({ failed: false, orgId }, () =>
    resolveMembership(resolver, ...args),
  );
}

export async function resolveMembership(
  resolver: AudienceResolver,
  ...[tx, ...args]: Lookup
): Promise<Resolution> {
  const lookup = evaluation.getStore() ?? { failed: false };
  // Bound every nested resolver, including custom fallbacks. A forwarding
  // resolver might restore the tenant before returning to the checker.
  if (!(await tenantMatches(tx, lookup))) return 'failed';
  const executor: AudienceExecutor = {
    select: tx.select.bind(tx),
    execute: tx.execute.bind(tx),
  };
  const answer = await evaluation.run(lookup, () =>
    resolver.contains(executor, ...args),
  );
  return (await tenantMatches(tx, lookup)) ? answer : 'failed';
}

/** Only the outermost call logs an evaluation error. Standalone callers
 * still receive undefined, while a chain must stop before its fallback. */
function liveResolver(
  resolve: (...args: Lookup) => Promise<Resolution>,
): AudienceResolver {
  return {
    async contains(...args) {
      const answer = await resolve(...args);
      if (answer !== 'failed') return answer;
      const [, , , at, logger] = args;
      const lookup = evaluation.getStore();
      if (lookup) lookup.failed = true;
      else logPermissionFailure(at, 'expression', logger);
      return undefined;
    },
  };
}

export const expressionGroupResolver = liveResolver(
  async (tx, groupId, orgPersonId, at) => {
    try {
      if (!(await lockGroup(tx, groupId))) return undefined;
      // The live helper also returns false for non-expression groups. Defer those instead.
      const [group] = await tx
        .select({ orgId: personGroup.orgId })
        .from(personGroup)
        .where(
          and(
            eq(personGroup.orgId, currentOrg),
            eq(personGroup.id, groupId),
            eq(personGroup.kind, 'expression'),
          ),
        );
      if (!group) return undefined;
      return await isInExpressionGroup(tx, {
        orgId: group.orgId,
        groupId,
        orgPersonId,
        at,
      });
    } catch {
      return 'failed';
    }
  },
);

export function combineResolvers(
  ...resolvers: AudienceResolver[]
): AudienceResolver {
  return liveResolver(async (...args) => {
    for (const resolver of resolvers) {
      const answer = await resolveMembership(resolver, ...args);
      if (answer !== undefined) return answer;
    }
    return undefined;
  });
}

export const defaultResolver = combineResolvers(
  manualGroupResolver,
  expressionGroupResolver,
);
