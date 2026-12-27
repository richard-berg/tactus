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

/** A forwarding resolver can pass only the four required arguments. Carry
 * failure on this lookup's executor, never on the shared transaction. */
class LookupExecutor implements AudienceExecutor {
  readonly select: AudienceExecutor['select'];
  readonly execute: AudienceExecutor['execute'];
  failed = false;

  constructor(tx: AudienceExecutor) {
    this.select = tx.select.bind(tx);
    this.execute = tx.execute.bind(tx);
  }
}

export async function resolveMembership(
  resolver: AudienceResolver,
  ...[tx, ...args]: Lookup
): Promise<Resolution> {
  const lookup = new LookupExecutor(tx);
  const answer = await resolver.contains(lookup, ...args);
  return lookup.failed ? 'failed' : answer;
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
      const [tx, , , at, logger] = args;
      if (tx instanceof LookupExecutor) tx.failed = true;
      else logPermissionFailure(at, 'expression', logger);
      return undefined;
    },
  };
}

export const expressionGroupResolver = liveResolver(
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
      // Editors hold this lock through commit. Take it before the helper
      // reads the root and follows references in separate statements.
      await lockAudiences(tx, group.orgId);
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
