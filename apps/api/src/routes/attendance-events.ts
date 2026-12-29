import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { CommandForbidden } from '@tactus/commands';
import { countsForAttendance, schema } from '@tactus/db';
import { and, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { attendanceScope } from '../reports.ts';
import { problemResponses } from '../problems.ts';

const { event, eventType, production } = schema;
const route = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}reports/attendance-events`,
  tags: ['reports'],
  operationId: 'listAttendanceReportEvents',
  summary:
    'List counted events readable by the attendance team, in report order',
  request: {
    params: OrgParams,
    query: z.object({ period: z.enum(['past', 'upcoming']).optional() }),
  },
  responses: {
    200: {
      description:
        'Event choices, with the default first. Upcoming includes in-progress events.',
      content: {
        'application/json': {
          schema: z.object({
            items: z.array(
              z
                .object({
                  id: z.uuid(),
                  title: z.string(),
                  startsAt: z.iso.datetime(),
                  timeZone: z.string(),
                  productionName: z.string(),
                })
                .openapi('AttendanceReportEvent'),
            ),
          }),
        },
      },
    },
    ...problemResponses,
  },
});

export function registerAttendanceEvents(app: OpenAPIHono<AppEnv>) {
  app.openapi(route, async (c) => {
    const ctx = requireOrg(c);
    const orgId = ctx.org.id;
    const upcoming = c.req.valid('query').period === 'upcoming';
    const items = await orgRead(c, null, async (db) => {
      const { productionIds } = await attendanceScope(db, ctx);
      if (productionIds?.length === 0) throw new CommandForbidden();
      const now = ctx.clock.now();
      return db
        .select({
          id: event.id,
          title: event.title,
          startsAt: event.startsAt,
          timeZone: event.timeZone,
          productionName: production.name,
        })
        .from(event)
        .innerJoin(
          eventType,
          and(eq(eventType.orgId, orgId), eq(eventType.id, event.eventTypeId)),
        )
        .innerJoin(
          production,
          and(
            eq(production.orgId, orgId),
            eq(production.id, event.productionId),
          ),
        )
        .where(
          and(
            eq(event.orgId, orgId),
            productionIds ? inArray(production.id, productionIds) : undefined,
            countsForAttendance(event, eventType, production),
            upcoming ? gt(event.endsAt, now) : lte(event.endsAt, now),
          ),
        )
        .orderBy(
          ...(upcoming
            ? [event.startsAt, event.id]
            : [desc(event.endsAt), desc(event.id)]),
        );
    });
    return c.json(
      {
        items: items.map((item) => ({
          ...item,
          startsAt: item.startsAt.toString(),
        })),
      },
      200,
    );
  });
}
