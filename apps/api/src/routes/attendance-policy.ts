import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  CommandNotFound,
  configureAttendancePolicyCommand,
  runCommand,
} from '@tactus/commands';
import { getAttendancePolicy, schema } from '@tactus/db';
import {
  AttendancePolicy,
  AttendancePolicyInput,
  normalizeAttendancePolicy,
} from '@tactus/domain';
import { and, eq, gt } from 'drizzle-orm';
import type { AppEnv } from '../context.ts';
import { field } from '../fields.ts';
import {
  createOrgRoute,
  OrgParams,
  ORG_PATH_PREFIX,
  jsonBody,
  okResponses,
} from '../openapi.ts';
import { orgRead, orgWriteContext, requireOrg } from '../org.ts';
import { PageQuery, page, pageSchema } from '../pagination.ts';

const { ensemble } = schema;
const tags = ['attendance'];
const path =
  `${ORG_PATH_PREFIX}ensembles/{ensembleId}/attendance-policy` as const;
const params = OrgParams.extend({ ensembleId: z.uuid() });
const policy = z.object(AttendancePolicy.shape).openapi('AttendancePolicy');

// The picker includes ensembles with no productions and no ladder yet.
export const AttendancePolicyEnsemblesPage = pageSchema(
  z
    .object({
      id: field(z.uuid(), ensemble.id),
      name: field(z.string(), ensemble.name),
      isDefault: field(z.boolean(), ensemble.isDefault),
    })
    .openapi('AttendancePolicyEnsemble'),
).openapi('AttendancePolicyEnsemblesPage');

const list = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}ensembles`,
  operationId: 'listAttendancePolicyEnsembles',
  tags,
  summary: 'List ensembles for policy configuration',
  request: { params: OrgParams, query: PageQuery },
  responses: okResponses(
    AttendancePolicyEnsemblesPage,
    'Ensembles in the current organization, in ID order.',
  ),
});

const get = createOrgRoute({
  method: 'get',
  path,
  tags,
  operationId: 'getAttendancePolicy',
  summary: 'Read the attendance ladder for an ensemble',
  request: { params },
  responses: okResponses(
    z.object({ policy: z.union([policy, z.null()]) }),
    'Attendance policy, or null if not configured.',
  ),
});

const put = createOrgRoute({
  method: 'put',
  path,
  tags,
  operationId: 'putAttendancePolicy',
  summary: 'Create or replace an ensemble’s attendance ladder',
  request: {
    params,
    body: jsonBody(
      z
        .strictObject(AttendancePolicyInput.shape)
        .openapi('AttendancePolicyInput'),
    ),
  },
  responses: okResponses(z.object({ policy }), 'Configured attendance policy.'),
});

export function registerAttendancePolicy(app: OpenAPIHono<AppEnv>) {
  app.openapi(list, async (c) => {
    const { org, clock } = requireOrg(c);
    const { cursor, limit } = c.req.valid('query');
    const result = await orgRead(c, 'admin:write', async (db) => {
      const rows = await db
        .select({
          id: ensemble.id,
          name: ensemble.name,
          isDefault: ensemble.isDefault,
        })
        .from(ensemble)
        .where(
          and(
            eq(ensemble.orgId, org.id),
            cursor ? gt(ensemble.id, cursor) : undefined,
          ),
        )
        .orderBy(ensemble.id)
        .limit(limit + 1);
      return page(rows, limit, clock.now().toString());
    });
    return c.json(AttendancePolicyEnsemblesPage.parse(result), 200);
  });

  app.openapi(get, async (c) => {
    const { org, timeTravel } = requireOrg(c);
    const { ensembleId } = c.req.valid('param');
    const result = await orgRead(c, 'attendance:read', async (db) => {
      const [found] = await db
        .select({ id: ensemble.id })
        .from(ensemble)
        .where(and(eq(ensemble.orgId, org.id), eq(ensemble.id, ensembleId)));
      if (!found) throw new CommandNotFound();
      return getAttendancePolicy(db, ensembleId, timeTravel);
    });
    return c.json({ policy: result }, 200);
  });

  app.openapi(put, async (c) => {
    const ctx = await orgWriteContext(c, 'admin:write');
    const { ensembleId } = c.req.valid('param');
    const input = c.req.valid('json');
    const { ladderId } = await runCommand(
      c.var.pool,
      ctx,
      configureAttendancePolicyCommand,
      { ...input, ensembleId },
    );
    // The command stores the parsed input. A separate post-commit read
    // could return a different admin's concurrent replacement.
    return c.json(
      {
        policy: normalizeAttendancePolicy({
          ...input,
          id: ladderId,
          ensembleId: ensembleId.toLowerCase(),
        }),
      },
      200,
    );
  });
}
