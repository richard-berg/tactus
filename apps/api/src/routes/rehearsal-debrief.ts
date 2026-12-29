import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { CommandNotFound } from '@tactus/commands';
import { RehearsalDebrief, AttendancePolicyOverride } from '@tactus/domain';
import { buildRehearsalDebrief, InvalidDebriefEvent } from '@tactus/notify';
import { authorizeAttendanceReport } from '../reports.ts';
import type { AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { issueCodeMessage, problem, problemResponses } from '../problems.ts';

const route = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}reports/rehearsal-debrief`,
  tags: ['reports'],
  operationId: 'getRehearsalDebrief',
  summary:
    'Read attendance and policy guidance for a selected or recently ended event',
  request: {
    params: OrgParams,
    query: z.object({
      eventId: z.uuid().optional(),
      atRiskThreshold: AttendancePolicyOverride.shape.atRiskThreshold
        .unwrap()
        .unwrap()
        .optional(),
      countProjected: z.enum(['true', 'false']).optional(),
    }),
  },
  responses: {
    200: {
      description: 'Rehearsal attendance and production risk.',
      content: {
        'application/json': {
          schema: z.object(RehearsalDebrief.shape).openapi('RehearsalDebrief'),
        },
      },
    },
    ...problemResponses,
  },
});

export function registerRehearsalDebrief(app: OpenAPIHono<AppEnv>) {
  app.openapi(route, async (c) => {
    const ctx = requireOrg(c);
    const { eventId, atRiskThreshold, countProjected } = c.req.valid('query');
    try {
      const debrief = await orgRead(c, null, (db) =>
        buildRehearsalDebrief(
          db,
          { ...ctx, orgId: ctx.org.id, locale: ctx.org.locale },
          {
            eventId,
            override: {
              ...(atRiskThreshold !== undefined && { atRiskThreshold }),
              ...(countProjected !== undefined && {
                atRiskCountsProjected: countProjected === 'true',
              }),
            },
            authorize: authorizeAttendanceReport(db, ctx),
          },
        ),
      );
      if (!debrief) throw new CommandNotFound();
      return c.json(debrief, 200);
    } catch (error) {
      if (!(error instanceof InvalidDebriefEvent)) throw error;
      return problem(c, 'validation-failed', {
        errors: [
          {
            pointer: '/query/eventId',
            code: 'invalid_value',
            message: issueCodeMessage('invalid_value'),
          },
        ],
      });
    }
  });
}
