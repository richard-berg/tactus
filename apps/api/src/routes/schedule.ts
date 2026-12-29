import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { Temporal } from '@tactus/clock';
import { CommandNotFound } from '@tactus/commands';
import {
  decodeInstant,
  effectiveWeight,
  productionAnchors,
  productionSpans,
  schema,
  type DbExecutor,
} from '@tactus/db';
import {
  EVENT_STATUSES,
  PRODUCTION_STATES,
  IsoInstant,
  EVENT_WINDOW_HOURS,
} from '@tactus/domain';
import { and, eq, gt, isNull, lt, sql, type SQL } from 'drizzle-orm';
import type { AppEnv } from '../context.ts';
import { field } from '../fields.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { PageQuery, page, pageSchema } from '../pagination.ts';
import { problemResponses } from '../problems.ts';

const { season, production, event, eventType } = schema;

const Season = z
  .object({
    id: field(z.uuid(), season.id),
    name: field(z.string(), season.name),
    startsOn: field(z.iso.date(), season.startsOn),
    endsOn: field(z.iso.date(), season.endsOn),
  })
  .openapi('Season');

const productionRef = z.object({
  id: field(z.uuid(), production.id),
  name: field(z.string(), production.name),
});
const ProductionSummary = productionRef
  .extend({
    state: field(z.enum(PRODUCTION_STATES), production.state),
    seasonId: field(z.uuid(), production.seasonId),
    ensembleId: field(z.uuid(), production.ensembleId),
    span: z
      .object({
        from: field(z.iso.datetime(), event.startsAt),
        to: field(z.iso.datetime(), event.endsAt),
      })
      .nullable(),
    anchorAt: field(
      z.iso.datetime().nullable(),
      event.startsAt,
      event.status,
      event.id,
    ),
    eventCount: field(z.int().nonnegative(), event.productionId),
  })
  .openapi('ProductionSummary');

export const EventSummary = z
  .object({
    id: field(z.uuid(), event.id),
    productionId: field(z.uuid().nullable(), event.productionId),
    title: field(z.string(), event.title),
    eventType: z.object({
      id: field(z.uuid(), eventType.id),
      name: field(z.string(), eventType.name),
      color: field(z.string().regex(/^#[0-9a-f]{6}$/), eventType.color),
      tracksAttendance: field(z.boolean(), eventType.tracksAttendance),
    }),
    status: field(z.enum(EVENT_STATUSES), event.status),
    startsAt: field(z.iso.datetime(), event.startsAt),
    endsAt: field(z.iso.datetime(), event.endsAt),
    timeZone: field(z.string(), event.timeZone),
    allDay: field(z.boolean(), event.allDay),
    startDate: field(z.iso.date().nullable(), event.startDate),
    endDate: field(z.iso.date().nullable(), event.endDate),
    callAt: field(z.iso.datetime().nullable(), event.callAt),
    location: field(z.string().nullable(), event.location),
    public: field(z.boolean(), event.public),
    weight: field(
      z.string().regex(/^\d{1,3}\.\d{2}$/),
      event.weightOverride,
      eventType.defaultWeight,
    ),
  })
  .openapi('EventSummary');

export const SeasonsPage = pageSchema(Season).openapi('SeasonsPage');
export const ProductionsPage =
  pageSchema(ProductionSummary).openapi('ProductionsPage');
export const EventsPage = pageSchema(EventSummary).openapi('EventsPage');
// Only ordinary reads on this production, checked against the live role grants.
const productionAccess = () =>
  field(
    z.boolean(),
    schema.roleAssignment.orgPersonId,
    schema.roleAssignment.role,
    schema.roleAssignment.scopeGroupId,
    schema.roleAssignment.productionId,
    schema.roleAssignment.validDuring,
  );
export const ProductionDetail = z
  .object({
    ...ProductionSummary.shape,
    canReadRoster: productionAccess(),
    canReadAttendance: productionAccess(),
    asOf: z.iso.datetime(),
    events: z.array(EventSummary),
  })
  .openapi('ProductionDetail');
export const EventDetail = z
  .object({
    ...EventSummary.shape,
    asOf: z.iso.datetime(),
    production: productionRef.nullable(),
    scheduleChangedAt: field(
      z.iso.datetime().nullable(),
      event.scheduleChangedAt,
    ),
  })
  .openapi('EventDetail');

const boundary = IsoInstant.regex(/T\d{2}:\d{2}:\d{2}/).openapi({
  format: 'date-time',
});
const EventQuery = PageQuery.extend({
  from: boundary,
  to: boundary,
  standalone: z.enum(['true', 'false']).optional(),
}).refine(
  ({ from, to }) => {
    const start = Temporal.Instant.from(from);
    const end = Temporal.Instant.from(to);
    return (
      Temporal.Instant.compare(start, end) < 0 &&
      Temporal.Instant.compare(start.add({ hours: EVENT_WINDOW_HOURS }), end) >=
        0
    );
  },
  {
    path: ['to'],
    error: 'Expected a positive range of at most 400 days',
    when: ({ issues }) => issues.length === 0,
  },
);

function responses<T extends z.ZodType>(schema: T, description: string) {
  return {
    200: { description, content: { 'application/json': { schema } } },
    ...problemResponses,
  };
}

const listSeasons = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}seasons`,
  operationId: 'listSeasons',
  tags: ['schedule'],
  summary: 'List seasons with inclusive local dates',
  request: { params: OrgParams, query: PageQuery },
  responses: responses(SeasonsPage, 'Seasons in ID order.'),
});
const listProductions = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}productions`,
  operationId: 'listProductions',
  tags: ['schedule'],
  summary: 'List productions, optionally filtered by season',
  request: {
    params: OrgParams,
    query: PageQuery.extend({ seasonId: z.uuid().optional() }),
  },
  responses: responses(ProductionsPage, 'Productions in ID order.'),
});
const getProduction = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}productions/{productionId}`,
  operationId: 'getProduction',
  tags: ['schedule'],
  summary: 'Show a production and its events',
  request: { params: OrgParams.extend({ productionId: z.uuid() }) },
  responses: responses(
    ProductionDetail,
    'Production with events in start time and ID order.',
  ),
});
const listEvents = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}events`,
  operationId: 'listEvents',
  tags: ['schedule'],
  summary:
    'List events overlapping [from, to) within a window of at most 400 days',
  request: { params: OrgParams, query: EventQuery },
  responses: responses(EventsPage, 'Events in ID order.'),
});
const getEvent = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}events/{eventId}`,
  operationId: 'getEvent',
  tags: ['schedule'],
  summary: 'Show an event with its production and last schedule change',
  request: { params: OrgParams.extend({ eventId: z.uuid() }) },
  responses: responses(EventDetail, 'Event details.'),
});

// A left join produces NULL for an empty span or a missing anchor.
const nullableInstant = (value: string | null) =>
  value === null ? null : decodeInstant(value);

async function productions(
  db: DbExecutor,
  orgId: string,
  where: SQL | undefined,
  limit: number,
) {
  const tenant = sql`${orgId}::uuid`;
  const rows = await db
    .select({
      id: production.id,
      name: production.name,
      state: production.state,
      seasonId: production.seasonId,
      ensembleId: production.ensembleId,
      spanFrom: sql`span.starts_at`.mapWith(nullableInstant),
      spanTo: sql`span.ends_at`.mapWith(nullableInstant),
      anchorAt: sql`anchor.starts_at`.mapWith(nullableInstant),
      eventCount: sql<number>`(select count(*)::int from ${event} e where e.org_id = ${tenant} and e.production_id = ${production.id})`,
    })
    .from(production)
    .leftJoin(
      sql`${productionSpans(tenant)} span`,
      sql`span.production_id = ${production.id}`,
    )
    .leftJoin(
      sql`${productionAnchors(tenant)} anchor`,
      sql`anchor.production_id = ${production.id}`,
    )
    .where(and(eq(production.orgId, orgId), where))
    .orderBy(production.id)
    .limit(limit);
  return rows.map(({ spanFrom, spanTo, anchorAt, ...row }) => ({
    ...row,
    span:
      spanFrom && spanTo
        ? { from: spanFrom.toString(), to: spanTo.toString() }
        : null,
    anchorAt: anchorAt?.toString() ?? null,
  }));
}

const eventColumns = {
  id: event.id,
  productionId: event.productionId,
  title: event.title,
  eventType: {
    id: eventType.id,
    name: eventType.name,
    color: eventType.color,
    tracksAttendance: eventType.tracksAttendance,
  },
  status: event.status,
  startsAt: event.startsAt,
  endsAt: event.endsAt,
  timeZone: event.timeZone,
  allDay: event.allDay,
  startDate: event.startDate,
  endDate: event.endDate,
  callAt: event.callAt,
  location: event.location,
  public: event.public,
  weight: effectiveWeight(event, eventType),
};

function events(db: DbExecutor, orgId: string, where: SQL | undefined) {
  return db
    .select(eventColumns)
    .from(event)
    .innerJoin(
      eventType,
      and(eq(eventType.orgId, orgId), eq(eventType.id, event.eventTypeId)),
    )
    .where(and(eq(event.orgId, orgId), where));
}

function summary(row: Awaited<ReturnType<typeof events>>[number]) {
  return {
    ...row,
    startsAt: row.startsAt.toString(),
    endsAt: row.endsAt.toString(),
    startDate: row.startDate?.toString() ?? null,
    endDate: row.endDate?.toString() ?? null,
    callAt: row.callAt?.toString() ?? null,
  };
}

export async function productionEvents(
  db: DbExecutor,
  orgId: string,
  productionId: string,
  limit?: number,
) {
  const query = events(db, orgId, eq(event.productionId, productionId)).orderBy(
    event.startsAt,
    event.id,
  );
  const rows = await (limit === undefined ? query : query.limit(limit));
  return rows.map(summary);
}

export function registerSchedule(app: OpenAPIHono<AppEnv>) {
  app.openapi(listSeasons, async (c) => {
    const { org, clock } = requireOrg(c);
    const { cursor, limit } = c.req.valid('query');
    const result = await orgRead(c, 'schedule:read', async (db) => {
      const rows = await db
        .select({
          id: season.id,
          name: season.name,
          startsOn: season.startsOn,
          endsOn: season.endsOn,
        })
        .from(season)
        .where(
          and(
            eq(season.orgId, org.id),
            cursor ? gt(season.id, cursor) : undefined,
          ),
        )
        .orderBy(season.id)
        .limit(limit + 1);
      return page(
        rows.map((row) => ({
          ...row,
          startsOn: row.startsOn.toString(),
          endsOn: row.endsOn.toString(),
        })),
        limit,
        clock.now().toString(),
      );
    });
    return c.json(SeasonsPage.parse(result), 200);
  });
  app.openapi(listProductions, async (c) => {
    const { org, clock } = requireOrg(c);
    const { cursor, limit, seasonId } = c.req.valid('query');
    const result = await orgRead(c, 'schedule:read', async (db) => {
      if (seasonId) {
        const [found] = await db
          .select({ id: season.id })
          .from(season)
          .where(and(eq(season.orgId, org.id), eq(season.id, seasonId)));
        if (!found) throw new CommandNotFound();
      }
      const rows = await productions(
        db,
        org.id,
        and(
          seasonId ? eq(production.seasonId, seasonId) : undefined,
          cursor ? gt(production.id, cursor) : undefined,
        ),
        limit + 1,
      );
      return page(rows, limit, clock.now().toString());
    });
    return c.json(ProductionsPage.parse(result), 200);
  });
  app.openapi(getProduction, async (c) => {
    const { org, clock, permissions } = requireOrg(c);
    const { productionId } = c.req.valid('param');
    const target = { kind: 'production', productionId } as const;
    const result = await orgRead(
      c,
      'schedule:read',
      async (db) => {
        const [found] = await productions(
          db,
          org.id,
          eq(production.id, productionId),
          1,
        );
        if (!found) throw new CommandNotFound();
        const rows = await productionEvents(db, org.id, productionId);
        return {
          ...found,
          asOf: clock.now().toString(),
          events: rows,
        };
      },
      target,
    );
    return c.json(
      ProductionDetail.parse({
        ...result,
        canReadRoster: await permissions.can('rosters:read', target),
        canReadAttendance: await permissions.can('attendance:read', target),
      }),
      200,
    );
  });
  app.openapi(listEvents, async (c) => {
    const { org, clock } = requireOrg(c);
    const { cursor, limit, from, to, standalone } = c.req.valid('query');
    const result = await orgRead(c, 'schedule:read', async (db) => {
      // Stored instants are discrete microseconds. Round the exclusive upper
      // bound up so an event one nanosecond before it remains visible.
      const end = Temporal.Instant.from(to).round({
        smallestUnit: 'microsecond',
        roundingMode: 'ceil',
      });
      const rows = await events(
        db,
        org.id,
        and(
          gt(event.endsAt, Temporal.Instant.from(from)),
          lt(event.startsAt, end),
          standalone === 'true' ? isNull(event.productionId) : undefined,
          cursor ? gt(event.id, cursor) : undefined,
        ),
      )
        .orderBy(event.id)
        .limit(limit + 1);
      return page(rows.map(summary), limit, clock.now().toString());
    });
    return c.json(EventsPage.parse(result), 200);
  });
  app.openapi(getEvent, async (c) => {
    const { org, clock } = requireOrg(c);
    const { eventId } = c.req.valid('param');
    const result = await orgRead(
      c,
      'schedule:read',
      async (db) => {
        const [row] = await db
          .select({
            ...eventColumns,
            scheduleChangedAt: event.scheduleChangedAt,
            production: { id: production.id, name: production.name },
          })
          .from(event)
          .innerJoin(
            eventType,
            and(
              eq(eventType.orgId, org.id),
              eq(eventType.id, event.eventTypeId),
            ),
          )
          .leftJoin(
            production,
            and(
              eq(production.orgId, org.id),
              eq(production.id, event.productionId),
            ),
          )
          .where(and(eq(event.orgId, org.id), eq(event.id, eventId)));
        if (!row) throw new CommandNotFound();
        return {
          ...summary(row),
          production: row.production,
          asOf: clock.now().toString(),
          scheduleChangedAt: row.scheduleChangedAt?.toString() ?? null,
        };
      },
      { kind: 'event', eventId },
    );
    return c.json(EventDetail.parse(result), 200);
  });
}
