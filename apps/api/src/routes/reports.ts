import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  createReportScheduleCommand,
  deleteReportScheduleCommand,
  updateReportScheduleCommand,
  CommandNotFound,
  ReportScheduleInput,
  runCommand,
  type CommandTx,
} from '@tactus/commands';
import { Temporal } from '@tactus/clock';
import { REPORT_ERROR_KINDS, REPORT_OUTCOMES } from '@tactus/domain';
import type { ReportKindRegistry } from '@tactus/notify';
import type { Context } from 'hono';
import { commandContext, type AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';

const input = z
  .strictObject(ReportScheduleInput.shape)
  .openapi('ReportScheduleInput');
const schedule = z
  .strictObject(ReportScheduleInput.shape)
  .required()
  .extend({
    id: z.uuid(),
    replyToPositionId: z.uuid().nullable(),
  })
  .openapi('ReportSchedule');
const run = z
  .object({
    id: z.uuid(),
    scheduleId: z.uuid(),
    firesAt: z.iso.datetime(),
    committedAt: z.iso.datetime(),
    outcome: z.enum(REPORT_OUTCOMES),
    recipientCount: z.int(),
    errorKind: z.enum(REPORT_ERROR_KINDS).nullable(),
    excludedCount: z
      .int()
      .nonnegative()
      .describe(
        'Warning when positive. Recipients excluded at planning or delivery because access could not be verified.',
      ),
  })
  .openapi('ReportRun');
const params = OrgParams.extend({ scheduleId: z.uuid() });
const tags = ['reports'];
const path = `${ORG_PATH_PREFIX}report-schedules` as const;
const item = `${path}/{scheduleId}` as const;
function json<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}
const body = { required: true, content: json(input) };
const list = createOrgRoute({
  method: 'get',
  path,
  tags,
  operationId: 'listReportSchedules',
  summary: 'List report schedules',
  request: { params: OrgParams },
  responses: {
    200: {
      description: 'Schedules.',
      content: json(z.object({ items: z.array(schedule) })),
    },
    ...problemResponses,
  },
});
const get = createOrgRoute({
  method: 'get',
  path: item,
  tags,
  operationId: 'getReportSchedule',
  summary: 'Read a report schedule',
  request: { params },
  responses: {
    200: { description: 'Schedule.', content: json(schedule) },
    ...problemResponses,
  },
});
const create = createOrgRoute({
  method: 'post',
  path,
  tags,
  operationId: 'createReportSchedule',
  summary: 'Schedule a report',
  request: { params: OrgParams, body },
  responses: {
    201: { description: 'Created schedule.', content: json(schedule) },
    ...problemResponses,
  },
});
const update = createOrgRoute({
  method: 'put',
  path: item,
  tags,
  operationId: 'updateReportSchedule',
  summary: 'Replace a report schedule',
  request: { params, body },
  responses: {
    200: { description: 'Updated schedule.', content: json(schedule) },
    ...problemResponses,
  },
});
const remove = createOrgRoute({
  method: 'delete',
  path: item,
  tags,
  operationId: 'deleteReportSchedule',
  summary: 'Delete a report schedule and its runs',
  request: { params },
  responses: { 204: { description: 'Deleted schedule.' }, ...problemResponses },
});
const runs = createOrgRoute({
  method: 'get',
  path: `${item}/runs`,
  tags,
  operationId: 'listReportRuns',
  summary: 'List runs, newest occurrence first',
  request: {
    params,
    query: z.object({
      cursor: z.uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
  },
  responses: {
    200: {
      description: 'Runs.',
      content: json(
        z.object({ items: z.array(run), nextCursor: z.uuid().nullable() }),
      ),
    },
    ...problemResponses,
  },
});
const kinds = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}report-kinds`,
  tags,
  operationId: 'listReportKinds',
  summary: 'List registered reports and parameter schemas',
  request: { params: OrgParams },
  responses: {
    200: {
      description: 'Registered kinds.',
      content: json(
        z.object({
          items: z.array(
            z.object({
              kind: z.string(),
              parametersSchema: z.record(z.string(), z.unknown()),
            }),
          ),
        }),
      ),
    },
    ...problemResponses,
  },
});

type Read = Pick<CommandTx, 'query'>;
type Ctx = ReturnType<typeof requireOrg>;
const show = schedule.strip();

// Each permission probe can borrow a connection. Finish both before opening the read.
async function readReports<T>(
  c: Context<AppEnv>,
  read: (db: Read, ctx: Ctx) => Promise<T>,
) {
  const ctx = requireOrg(c);
  await ctx.permissions.assert('admin:read');
  if (ctx.timeTravel) await ctx.permissions.assert('admin:read_sensitive');
  return orgRead(c, null, (db) => read(db, ctx));
}

// History is tenant-scoped. Project only the public schedule fields, never return raw audit rows.
async function schedules(db: Read, ctx: Ctx, id?: string) {
  const orgId = ctx.org.id;
  if (!ctx.timeTravel) {
    const rows = await db.query.reportSchedule.findMany({
      where: (s, { and, eq }) =>
        and(eq(s.orgId, orgId), id ? eq(s.id, id) : undefined),
      orderBy: (s, { asc }) => asc(s.name),
    });
    return rows.map((row) => show.parse(row));
  }
  const state = await history(db, ctx, 'report_schedule', id);
  return [...state.values()]
    .map((raw) =>
      show.parse({ ...raw, replyToPositionId: raw['reply_to_position_id'] }),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Reconstruct only this tenant's schedule or run snapshots, including deleted rows.
async function history(
  db: Read,
  ctx: Ctx,
  table: 'report_schedule' | 'report_run',
  id?: string,
) {
  const rows = await db.query.auditLog.findMany({
    columns: { rowId: true, newRow: true },
    where: (a, { and, eq, lte, sql }) =>
      and(
        eq(a.orgId, ctx.org.id),
        eq(a.tableName, table),
        lte(a.recordedAt, ctx.clock.now()),
        table === 'report_run'
          ? sql`coalesce(${a.newRow},${a.oldRow})->>'schedule_id'=${id?.toLowerCase()}`
          : id
            ? eq(a.rowId, id)
            : undefined,
      ),
    orderBy: (a, { asc }) => [asc(a.recordedAt), asc(a.xactId), asc(a.xactSeq)],
  });
  const state = new Map<string, Record<string, unknown>>();
  for (const { rowId, newRow } of rows) {
    if (!newRow) state.delete(rowId);
    else state.set(rowId, z.record(z.string(), z.unknown()).parse(newRow));
  }
  return state;
}

async function historicalRuns(
  db: Read,
  ctx: Ctx,
  scheduleId: string,
  cursor: string | undefined,
  limit: number,
) {
  const state = await history(db, ctx, 'report_run', scheduleId);
  const rows = [...state.values()]
    .map((row) =>
      run.parse({
        id: row['id'],
        scheduleId: row['schedule_id'],
        outcome: row['outcome'],
        recipientCount: row['recipient_count'],
        errorKind: row['error_kind'],
        excludedCount: row['excluded_count'],
        firesAt: Temporal.Instant.from(
          z.string().parse(row['fires_at']),
        ).toString(),
        committedAt: Temporal.Instant.from(
          z.string().parse(row['committed_at']),
        ).toString(),
      }),
    )
    .sort((a, b) => Temporal.Instant.compare(b.firesAt, a.firesAt));
  const start = cursor
    ? rows.findIndex((row) => row.id === cursor.toLowerCase()) + 1
    : 0;
  if (cursor && !start) throw new CommandNotFound();
  return rows.slice(start, start + limit + 1);
}

async function requireSchedule(db: Read, ctx: Ctx, scheduleId: string) {
  const [row] = await schedules(db, ctx, scheduleId);
  if (!row) throw new CommandNotFound();
  return row;
}

async function writeContext(c: Context<AppEnv>) {
  const ctx = requireOrg(c);
  await ctx.permissions.assert('admin:write');
  return { ...commandContext(ctx, ctx.org.id), source: 'admin' as const };
}

export function registerReports(
  app: OpenAPIHono<AppEnv>,
  reports: ReportKindRegistry,
) {
  app.openapi(list, async (c) => {
    const items = await readReports(c, schedules);
    return c.json({ items }, 200);
  });
  app.openapi(get, async (c) => {
    const { scheduleId } = c.req.valid('param');
    return c.json(
      await readReports(c, (db, ctx) => requireSchedule(db, ctx, scheduleId)),
      200,
    );
  });
  app.openapi(create, async (c) => {
    const row = await runCommand(
      c.var.pool,
      await writeContext(c),
      createReportScheduleCommand,
      c.req.valid('json'),
      { reports },
    );
    return c.json(show.parse(row), 201);
  });
  app.openapi(update, async (c) => {
    const { scheduleId } = c.req.valid('param');
    const row = await runCommand(
      c.var.pool,
      await writeContext(c),
      updateReportScheduleCommand,
      { ...c.req.valid('json'), scheduleId },
      { reports },
    );
    return c.json(show.parse(row), 200);
  });
  app.openapi(remove, async (c) => {
    const { scheduleId } = c.req.valid('param');
    await runCommand(
      c.var.pool,
      await writeContext(c),
      deleteReportScheduleCommand,
      { scheduleId },
    );
    return c.body(null, 204);
  });
  app.openapi(kinds, async (c) => {
    await requireOrg(c).permissions.assert('admin:read');
    const items = reports.kinds().map((kind) => ({
      kind,
      parametersSchema: reports.get(kind)?.parametersSchema ?? {},
    }));
    return c.json({ items }, 200);
  });
  app.openapi(runs, async (c) => {
    const { scheduleId } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const rows = await readReports(c, async (db, ctx) => {
      const orgId = ctx.org.id;
      await requireSchedule(db, ctx, scheduleId);
      if (ctx.timeTravel)
        return historicalRuns(db, ctx, scheduleId, cursor, limit);
      const anchor = cursor
        ? await db.query.reportRun.findFirst({
            where: (r, { and, eq }) =>
              and(
                eq(r.orgId, orgId),
                eq(r.scheduleId, scheduleId),
                eq(r.id, cursor),
              ),
          })
        : undefined;
      if (cursor && !anchor) throw new CommandNotFound();
      return db.query.reportRun.findMany({
        where: (r, { and, eq, lt }) =>
          and(
            eq(r.orgId, orgId),
            eq(r.scheduleId, scheduleId),
            anchor ? lt(r.firesAt, anchor.firesAt) : undefined,
          ),
        orderBy: (r, { desc }) => desc(r.firesAt),
        limit: limit + 1,
      });
    });
    const items = rows.slice(0, limit).map((row) =>
      run.parse({
        ...row,
        firesAt: row.firesAt.toString(),
        committedAt: row.committedAt.toString(),
      }),
    );
    return c.json(
      {
        items,
        nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      },
      200,
    );
  });
}
