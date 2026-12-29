import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { CommandForbidden } from '@tactus/commands';
import { countsForAttendance, schema } from '@tactus/db';
import { and, eq, gt, inArray, lte } from 'drizzle-orm';
import type { AppEnv } from '../context.ts';
import { field } from '../fields.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { PageQuery, page, pageSchema } from '../pagination.ts';
import { attendanceScope } from '../reports.ts';
import { problemResponses } from '../problems.ts';

const { event, eventType, production } = schema;
export const AttendanceReportEventsPage = pageSchema(
  z
    .object({
      id: field(z.uuid(), event.id),
      title: field(z.string(), event.title),
      startsAt: field(z.iso.datetime(), event.startsAt),
      endsAt: field(z.iso.datetime(), event.endsAt),
      timeZone: field(z.string(), event.timeZone),
      productionName: field(z.string(), production.name),
    })
    .openapi('AttendanceReportEvent'),
).openapi('AttendanceReportEventsPage');

const route = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}reports/attendance-events`,
  tags: ['reports'],
  operationId: 'listAttendanceReportEvents',
  summary: 'List counted events readable by the attendance team',
  request: {
    params: OrgParams,
    query: PageQuery.extend({
      period: z.enum(['past', 'upcoming']).optional(),
    }),
  },
  responses: {
    200: {
      description:
        'Event choices in ID order. Defaults to past events. Upcoming includes in-progress events.',
      content: {
        'application/json': { schema: AttendanceReportEventsPage },
      },
    },
    ...problemResponses,
  },
});

export function registerAttendanceEvents(app: OpenAPIHono<AppEnv>) {
  app.openapi(route, async (c) => {
    const ctx = requireOrg(c);
    const orgId = ctx.org.id;
    const { cursor, limit, period } = c.req.valid('query');
    const result = await orgRead(c, null, async (db) => {
      const { productionIds } = await attendanceScope(db, ctx);
      if (productionIds?.length === 0) throw new CommandForbidden();
      const now = ctx.clock.now();
      const rows = await db
        .select({
          id: event.id,
          title: event.title,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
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
            cursor ? gt(event.id, cursor) : undefined,
            productionIds ? inArray(production.id, productionIds) : undefined,
            countsForAttendance(event, eventType, production),
            period === 'upcoming'
              ? gt(event.endsAt, now)
              : lte(event.endsAt, now),
          ),
        )
        .orderBy(event.id)
        .limit(limit + 1);
      return page(
        rows.map((row) => ({
          ...row,
          startsAt: row.startsAt.toString(),
          endsAt: row.endsAt.toString(),
        })),
        limit,
        now.toString(),
      );
    });
    return c.json(AttendanceReportEventsPage.parse(result), 200);
  });
}
