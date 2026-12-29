import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  CommandForbidden,
  CommandNotFound,
  createPermissions,
  defaultResolver,
} from '@tactus/commands';
import { PreRehearsalDashboard } from '@tactus/domain';
import {
  buildPreRehearsalDashboard,
  canViewPreRehearsal,
  InvalidPreRehearsalEvent,
} from '@tactus/notify';
import type { AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { issueCodeMessage, problem, problemResponses } from '../problems.ts';

const route = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}reports/pre-rehearsal`,
  tags: ['reports'],
  operationId: 'getPreRehearsalDashboard',
  summary:
    'Read expected attendance by section for a selected or upcoming event',
  request: {
    params: OrgParams,
    query: z.object({ eventId: z.uuid().optional() }),
  },
  responses: {
    200: {
      description: 'Expected attendance and response lists.',
      content: {
        'application/json': {
          schema: z
            .object(PreRehearsalDashboard.shape)
            .openapi('PreRehearsalDashboard'),
        },
      },
    },
    ...problemResponses,
  },
});

export function registerPreRehearsal(app: OpenAPIHono<AppEnv>) {
  app.openapi(route, async (c) => {
    const ctx = requireOrg(c);
    const { eventId } = c.req.valid('query');
    try {
      const dashboard = await orgRead(c, null, (db) =>
        buildPreRehearsalDashboard(
          db,
          { ...ctx, orgId: ctx.org.id, locale: ctx.org.locale },
          {
            eventId,
            async authorize(id) {
              // Reuse this transaction so the event cannot change production between resolution and authorization.
              const permissions = createPermissions(db, {
                orgPersonId: ctx.orgPersonId,
                at: ctx.wallClock.now(),
                resolver: defaultResolver,
                logger: ctx.log,
              });
              if (
                !(await canViewPreRehearsal(permissions, { type: 'event', id }))
              )
                throw new CommandForbidden();
            },
          },
        ),
      );
      if (!dashboard) throw new CommandNotFound();
      return c.json(dashboard, 200);
    } catch (error) {
      if (!(error instanceof InvalidPreRehearsalEvent)) throw error;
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
