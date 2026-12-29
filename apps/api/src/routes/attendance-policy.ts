import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  CommandNotFound,
  configureAttendancePolicyCommand,
  runCommand,
} from '@tactus/commands';
import { getAttendancePolicy, schema } from '@tactus/db';
import { AttendancePolicy, AttendancePolicyInput } from '@tactus/domain';
import { and, desc, eq } from 'drizzle-orm';
import { commandContext, type AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';

const { ensemble } = schema;
const tags = ['attendance'];
const path =
  `${ORG_PATH_PREFIX}ensembles/{ensembleId}/attendance-policy` as const;
const params = OrgParams.extend({ ensembleId: z.uuid() });
const policy = z.object(AttendancePolicy.shape).openapi('AttendancePolicy');

function responses<T extends z.ZodType>(schema: T, description: string) {
  return {
    200: { description, content: { 'application/json': { schema } } },
    ...problemResponses,
  };
}

// The picker includes ensembles with no productions and no ladder yet.
const list = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}ensembles`,
  operationId: 'listAttendancePolicyEnsembles',
  tags,
  summary: 'List ensembles for policy configuration, default first',
  request: { params: OrgParams },
  responses: responses(
    z.object({ items: z.array(z.object({ id: z.uuid(), name: z.string() })) }),
    'Ensembles in the current organization.',
  ),
});

const get = createOrgRoute({
  method: 'get',
  path,
  tags,
  operationId: 'getAttendancePolicy',
  summary: 'Read the attendance ladder for an ensemble',
  request: { params },
  responses: responses(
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
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z
            .strictObject(AttendancePolicyInput.shape)
            .openapi('AttendancePolicyInput'),
        },
      },
    },
  },
  responses: responses(z.object({ policy }), 'Configured attendance policy.'),
});

export function registerAttendancePolicy(app: OpenAPIHono<AppEnv>) {
  app.openapi(list, async (c) => {
    const { org } = requireOrg(c);
    const items = await orgRead(c, 'admin:write', (db) =>
      db
        .select({ id: ensemble.id, name: ensemble.name })
        .from(ensemble)
        .where(eq(ensemble.orgId, org.id))
        .orderBy(desc(ensemble.isDefault), ensemble.name, ensemble.id),
    );
    return c.json({ items }, 200);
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
    const ctx = requireOrg(c);
    const { ensembleId } = c.req.valid('param');
    await ctx.permissions.assert('admin:write');
    const input = c.req.valid('json');
    const { ladderId } = await runCommand(
      c.var.pool,
      { ...commandContext(ctx, ctx.org.id), source: 'admin' },
      configureAttendancePolicyCommand,
      { ...input, ensembleId },
    );
    // The command stores the parsed input. A separate post-commit read
    // could return a different admin's concurrent replacement.
    return c.json(
      {
        policy: {
          ...input,
          id: ladderId,
          ensembleId: ensembleId.toLowerCase(),
        },
      },
      200,
    );
  });
}
