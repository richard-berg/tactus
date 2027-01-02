import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  CommandNotFound,
  ConfigureAttendancePolicyInput,
  configureAttendancePolicyCommand,
  runCommand,
} from '@tactus/commands';
import { schema } from '@tactus/db';
import { AttendancePolicy, normalizeAttendancePolicy } from '@tactus/domain';
import { and, eq, gt, lte } from 'drizzle-orm';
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

const { ensemble, escalationLadder, attendancePolicyVersion: version } = schema;
const path =
  `${ORG_PATH_PREFIX}ensembles/{ensembleId}/attendance-policy/versions` as const;
const params = OrgParams.extend({ ensembleId: z.uuid() });
const tags = ['attendance'];

export const AttendancePolicyVersionsPage = pageSchema(
  z
    .object({
      id: field(z.uuid(), version.id),
      revision: field(z.int().positive(), version.revision),
      recordedAt: field(z.iso.datetime(), version.recordedAt),
      effectiveAt: field(z.iso.datetime(), version.effectiveAt),
      baseline: field(z.boolean(), version.baseline),
      policy: field(
        z.object(AttendancePolicy.shape).openapi('AttendancePolicy'),
        version.definition,
      ),
    })
    .openapi('AttendancePolicyVersion'),
).openapi('AttendancePolicyVersionsPage');

const list = createOrgRoute({
  method: 'get',
  path,
  tags,
  operationId: 'listAttendancePolicyVersions',
  summary: 'List attendance policy versions recorded by the browsing instant',
  request: { params, query: PageQuery },
  responses: okResponses(
    AttendancePolicyVersionsPage,
    'Versions in ID order, including scheduled definitions. Effective rules may differ by production.',
  ),
});

const configure = createOrgRoute({
  method: 'post',
  path,
  tags,
  operationId: 'configureAttendancePolicyVersion',
  summary:
    'Save an attendance policy with optional scheduling and production adoption',
  request: {
    params,
    body: jsonBody(
      ConfigureAttendancePolicyInput.omit({ ensembleId: true })
        .strict()
        .openapi('AttendancePolicyVersionInput'),
    ),
  },
  responses: okResponses(
    z.object({ ladderId: z.uuid(), changed: z.boolean() }),
    'Configuration result. A scheduled version may not be active yet.',
  ),
});

export function registerAttendancePolicyVersions(app: OpenAPIHono<AppEnv>) {
  app.openapi(list, async (c) => {
    const { org, clock } = requireOrg(c);
    const { ensembleId } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const asOf = clock.now();
    const result = await orgRead(c, 'admin:read', async (db) => {
      const [found] = await db
        .select({ id: ensemble.id })
        .from(ensemble)
        .where(and(eq(ensemble.orgId, org.id), eq(ensemble.id, ensembleId)));
      if (!found) throw new CommandNotFound();
      // Discovery lists what had been recorded, even if activation is later.
      // Effective-time and production selection belong to the evaluator.
      const rows = await db
        .select({
          id: version.id,
          revision: version.revision,
          recordedAt: version.recordedAt,
          effectiveAt: version.effectiveAt,
          baseline: version.baseline,
          definition: version.definition,
        })
        .from(version)
        .innerJoin(
          escalationLadder,
          and(
            eq(escalationLadder.orgId, org.id),
            eq(escalationLadder.id, version.ladderId),
            eq(escalationLadder.ensembleId, ensembleId),
          ),
        )
        .where(
          and(
            eq(version.orgId, org.id),
            lte(version.recordedAt, asOf),
            cursor ? gt(version.id, cursor) : undefined,
          ),
        )
        .orderBy(version.id)
        .limit(limit + 1);
      return page(
        rows.map(({ definition, recordedAt, effectiveAt, ...row }) => ({
          ...row,
          recordedAt: recordedAt.toString(),
          effectiveAt: effectiveAt.toString(),
          policy: normalizeAttendancePolicy(AttendancePolicy.parse(definition)),
        })),
        limit,
        asOf.toString(),
      );
    });
    return c.json(AttendancePolicyVersionsPage.parse(result), 200);
  });

  app.openapi(configure, async (c) => {
    const ctx = await orgWriteContext(c, 'admin:write');
    const { ensembleId } = c.req.valid('param');
    const result = await runCommand(
      c.var.pool,
      ctx,
      configureAttendancePolicyCommand,
      { ...c.req.valid('json'), ensembleId },
    );
    return c.json(result, 200);
  });
}
