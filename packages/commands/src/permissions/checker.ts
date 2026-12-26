import type { AudienceExecutor } from '@tactus/audience';
import type { Temporal } from '@tactus/clock';
import { activeAt, schema } from '@tactus/db';
import {
  isValidRoleScope,
  ORG_ROLES,
  ROLE_CAPABILITIES,
  type Capability,
} from '@tactus/domain';
import type { Logger } from '@tactus/observability';
import { and, eq, sql } from 'drizzle-orm';
import { CommandForbidden, CommandNotFound } from '../errors.ts';
import {
  logPermissionFailure,
  resolveMembership,
  type AudienceResolver,
} from './resolvers.ts';

export type Target =
  | { kind: 'org' }
  | { kind: 'person'; orgPersonId: string }
  | { kind: 'production'; productionId: string }
  | { kind: 'event'; eventId: string };

export interface Permissions {
  can(capability: Capability, target?: Target): Promise<boolean>;
  orgCapabilities(): Promise<ReadonlySet<Capability>>;
  assert(capability: Capability, target?: Target): Promise<void>;
  isSelf(orgPersonId: string): boolean;
}

const { org, orgPerson, production, event, roleAssignment } = schema;
const currentOrg = sql`public.tactus_org_id()`;

async function loadAssignments(
  tx: AudienceExecutor,
  orgPersonId: string,
  at: Temporal.Instant,
) {
  const rows = await tx
    .select({
      role: roleAssignment.role,
      scopeGroupId: roleAssignment.scopeGroupId,
      productionId: roleAssignment.productionId,
    })
    .from(roleAssignment)
    .where(
      and(
        eq(roleAssignment.orgId, currentOrg),
        eq(roleAssignment.orgPersonId, orgPersonId),
        activeAt(roleAssignment.validDuring, at),
      ),
    );
  return rows.map((row) => {
    const role = ORG_ROLES.find((role) => role === row.role);
    if (!role || !isValidRoleScope(role, row))
      throw new Error('Invalid role assignment');
    return { ...row, role };
  });
}

function targetKey(target: Target): string {
  switch (target.kind) {
    case 'org':
      return 'org';
    case 'person':
      return `person:${target.orgPersonId}`;
    case 'production':
      return `production:${target.productionId}`;
    case 'event':
      return `event:${target.eventId}`;
  }
}

/** Only use scope information from a visible row. A standalone event has a
 * null production, while an invisible event has no row. */
async function visibleTarget(tx: AudienceExecutor, target: Target) {
  switch (target.kind) {
    case 'org': {
      const [row] = await tx
        .select({ orgId: org.id })
        .from(org)
        .where(eq(org.id, currentOrg));
      return row;
    }
    case 'person': {
      const [row] = await tx
        .select({ orgPersonId: orgPerson.id })
        .from(orgPerson)
        .where(
          and(
            eq(orgPerson.orgId, currentOrg),
            eq(orgPerson.id, target.orgPersonId),
          ),
        );
      return row;
    }
    case 'production': {
      const [row] = await tx
        .select({ productionId: production.id })
        .from(production)
        .where(
          and(
            eq(production.orgId, currentOrg),
            eq(production.id, target.productionId),
          ),
        );
      return row;
    }
    case 'event': {
      const [row] = await tx
        .select({ productionId: event.productionId })
        .from(event)
        .where(and(eq(event.orgId, currentOrg), eq(event.id, target.eventId)));
      return row;
    }
  }
}

/** One actor, tenant transaction and wall-clock instant. Cache promises so even
 * concurrent checks share the same assignment load and live scope answers. */
export function createPermissions(
  tx: AudienceExecutor,
  {
    orgPersonId,
    at,
    resolver,
    logger,
  }: {
    orgPersonId: string | null;
    at: Temporal.Instant;
    resolver: AudienceResolver;
    logger?: Logger;
  },
): Permissions {
  let assignments: ReturnType<typeof loadAssignments> | undefined;
  const answers = new Map<string, Promise<Set<Capability> | undefined>>();

  async function evaluate(
    target: Target,
  ): Promise<Set<Capability> | undefined> {
    let stage: 'target' | 'assignments' | 'scope' = 'target';
    try {
      const visible = await visibleTarget(tx, target);
      if (!visible) return undefined;
      const grants = new Set<Capability>();
      if (orgPersonId === null) return grants;

      stage = 'assignments';
      assignments ??= loadAssignments(tx, orgPersonId, at);
      const roles = await assignments;
      stage = 'scope';
      const memberships = new Map<string, boolean>();
      for (const { role, productionId, scopeGroupId } of roles) {
        if (
          productionId !== null &&
          (!('productionId' in visible) ||
            visible.productionId !== productionId)
        )
          continue;

        if (scopeGroupId !== null && 'orgPersonId' in visible) {
          if (!memberships.has(scopeGroupId)) {
            const answer = await resolveMembership(
              resolver,
              tx,
              scopeGroupId,
              visible.orgPersonId,
              at,
              logger,
            );
            if (answer === 'failed') {
              logPermissionFailure(at, 'expression', logger);
              return new Set();
            }
            memberships.set(scopeGroupId, answer === true);
          }
          if (!memberships.get(scopeGroupId)) continue;
        }

        // Group reads extend to the org, productions and events. Writes and
        // sensitive access always need an in-scope person for these roles.
        const readOnly = scopeGroupId !== null && !('orgPersonId' in visible);
        for (const grant of ROLE_CAPABILITIES[role]) {
          if (!readOnly || grant.endsWith(':read')) grants.add(grant);
        }
      }
      return grants;
    } catch {
      logPermissionFailure(at, stage, logger);
      // Discard partial grants. A failed target lookup cannot establish visibility.
      return stage === 'target' ? undefined : new Set();
    }
  }

  function capabilities(target: Target = { kind: 'org' }) {
    const key = targetKey(target);
    const cached = answers.get(key);
    if (cached) return cached;
    const answer = evaluate(target);
    answers.set(key, answer);
    return answer;
  }

  return {
    async can(capability, target) {
      return (await capabilities(target))?.has(capability) ?? false;
    },
    async orgCapabilities() {
      return new Set(await capabilities());
    },
    async assert(capability, target) {
      const grants = await capabilities(target);
      if (!grants) throw new CommandNotFound();
      if (!grants.has(capability)) throw new CommandForbidden();
    },
    isSelf(id) {
      return orgPersonId !== null && orgPersonId === id;
    },
  };
}
