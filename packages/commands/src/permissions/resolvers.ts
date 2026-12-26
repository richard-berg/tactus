import { isInExpressionGroup, type AudienceExecutor } from '@tactus/audience';
import { FixedClock, type Temporal } from '@tactus/clock';
import { activeAt, schema, sensitiveColumns } from '@tactus/db';
import {
  createLogger,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import { and, eq, sql } from 'drizzle-orm';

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

export const manualGroupResolver: AudienceResolver = {
  async contains(tx, groupId, orgPersonId, at) {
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

/** Only a standalone caller sees an evaluation failure as undefined. Keep it
 * distinct from deferral through every nested chain and up to the checker. */
class LiveResolver implements AudienceResolver {
  readonly resolve: (...args: Lookup) => Promise<Resolution>;

  constructor(resolve: (...args: Lookup) => Promise<Resolution>) {
    this.resolve = resolve;
  }

  async contains(...args: Lookup): Promise<boolean | undefined> {
    const answer = await this.resolve(...args);
    if (answer !== 'failed') return answer;
    const [, , , at, logger] = args;
    logPermissionFailure(at, 'expression', logger);
    return undefined;
  }
}

export function resolveMembership(
  resolver: AudienceResolver,
  ...args: Lookup
): Promise<Resolution> {
  return resolver instanceof LiveResolver
    ? resolver.resolve(...args)
    : resolver.contains(...args);
}

export const expressionGroupResolver: AudienceResolver = new LiveResolver(
  async (tx, groupId, orgPersonId, at) => {
    try {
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
  return new LiveResolver(async (...args) => {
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
