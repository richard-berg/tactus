import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { CommandNotFound, withReadTransaction } from '@tactus/commands';
import { orgsOfPerson } from '@tactus/db';
import {
  displayName,
  ORG_STATUSES,
  OrgSlug,
  ROLE_CAPABILITIES,
} from '@tactus/domain';
import { commandContext, type AppEnv, type OrgContext } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { accessibleOrg, orgRead, requireOrg } from '../org.ts';
import { attendanceScope } from '../reports.ts';
import { problem, problemResponses } from '../problems.ts';

const OrgSummary = z
  .object({
    id: z.uuid(),
    slug: OrgSlug,
    name: z.string(),
    status: z.enum(ORG_STATUSES),
    locale: z.string(),
    timeZone: z.string(),
  })
  .openapi('OrgSummary');

export const listMyOrgs = createRoute({
  method: 'get',
  path: '/api/v1/me/orgs',
  operationId: 'listMyOrgs',
  tags: ['orgs'],
  summary: 'List the organizations the signed-in person can access',
  responses: {
    200: {
      description: 'Accessible organizations sorted by name.',
      content: {
        'application/json': {
          schema: z.object({ items: z.array(OrgSummary) }),
        },
      },
    },
    ...problemResponses,
  },
});

export const getMyOrgMembership = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}me`,
  operationId: 'getMyOrgMembership',
  tags: ['orgs'],
  summary: 'Get my membership and organization-wide capabilities',
  request: { params: OrgParams },
  responses: {
    200: {
      description: 'Membership in this organization.',
      content: {
        'application/json': {
          schema: z
            .object({
              org: OrgSummary,
              orgPersonId: z.uuid(),
              displayName: z.string(),
              // A navigation hint only. The report operations check each event.
              productionAttendance: z.boolean().optional(),
              capabilities: z.array(
                z.enum(ROLE_CAPABILITIES.org_admin).openapi('Capability'),
              ),
            })
            .openapi('OrgMembership'),
        },
      },
    },
    ...problemResponses,
  },
});

const byName = new Intl.Collator('en', { sensitivity: 'base' });

export function registerOrgs(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listMyOrgs, async (c) => {
    const { ctx, pool } = c.var;
    const { actor } = ctx;
    if (actor.kind !== 'person') return problem(c, 'unauthenticated');
    const links = await withReadTransaction(
      pool,
      commandContext(ctx, null),
      (db) => orgsOfPerson(db, actor.personId),
    );
    // Finish the global read before checking each link in its own tenant snapshot.
    const items: OrgContext[] = [];
    for (const { orgId } of links) {
      const access = await accessibleOrg(pool, ctx, orgId);
      if (access) items.push(access.org);
    }
    items.sort((a, b) => byName.compare(a.name, b.name));
    return c.json({ items }, 200);
  });

  app.openapi(getMyOrgMembership, async (c) => {
    const ctx = requireOrg(c);
    const { actor, org, orgPersonId } = ctx;
    const result = await orgRead(c, null, async (db) => {
      const profile = await db.query.orgPerson.findFirst({
        columns: { givenName: true, familyName: true, preferredName: true },
        where: (person, { and, eq }) =>
          and(
            eq(person.orgId, org.id),
            eq(person.id, orgPersonId),
            eq(person.personId, actor.personId),
          ),
      });
      if (!profile) throw new CommandNotFound();
      const { capabilities, productionIds } = await attendanceScope(db, ctx);
      return {
        org,
        orgPersonId,
        displayName: displayName(profile),
        capabilities: [...capabilities].sort(),
        ...(productionIds?.length && { productionAttendance: true }),
      };
    });
    return c.json(result, 200);
  });
}
