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
  /** Only undefined defers to the next resolver. A negative answer is final. */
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

export const expressionGroupResolver: AudienceResolver = {
  async contains(tx, groupId, orgPersonId, at, logger) {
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
      logPermissionFailure(at, 'expression', logger);
      return undefined;
    }
  },
};

export function combineResolvers(
  ...resolvers: AudienceResolver[]
): AudienceResolver {
  return {
    async contains(tx, groupId, orgPersonId, at, logger) {
      for (const resolver of resolvers) {
        const answer = await resolver.contains(
          tx,
          groupId,
          orgPersonId,
          at,
          logger,
        );
        if (answer !== undefined) return answer;
      }
      return undefined;
    },
  };
}

export const defaultResolver = combineResolvers(
  manualGroupResolver,
  expressionGroupResolver,
);
