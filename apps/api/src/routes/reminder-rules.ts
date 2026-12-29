import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  createReminderRuleCommand,
  installReminderPresetCommand,
  deleteReminderRuleCommand,
  updateReminderRuleCommand,
  CommandNotFound,
  runCommand,
  type CommandTx,
} from '@tactus/commands';
import {
  InstallReminderPresetInput,
  NOTIFICATION_SUBJECTS,
  REMINDER_OUTCOMES,
  ReminderRuleInput,
} from '@tactus/domain';
import type { Context } from 'hono';
import { commandContext, type AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';
import { template, show as showTemplate } from './message-templates.ts';

const input = z
  .strictObject(ReminderRuleInput.shape)
  .openapi('ReminderRuleInput');
// All rule and trigger fields are present after parsing, including defaults.
// Keep the domain defaults when reading older rows with missing fields.
const [event, production, recurring] = ReminderRuleInput.shape.trigger.options;
const ruleShape = {
  ...ReminderRuleInput.shape,
  trigger: z.discriminatedUnion('kind', [
    event,
    production,
    z.strictObject(recurring.shape).openapi({
      required: Object.keys(recurring.shape),
    }),
  ]),
  id: z.uuid(),
};
const rule = z.strictObject(ruleShape).openapi('ReminderRule', {
  required: Object.keys(ruleShape),
});
const run = z
  .object({
    occurrenceKey: z.string(),
    firesAt: z.iso.datetime(),
    subject: z
      .strictObject({ type: z.enum(NOTIFICATION_SUBJECTS), id: z.uuid() })
      .nullable(),
    outcome: z.enum(REMINDER_OUTCOMES),
    recipientCount: z.int(),
    suppressedLeave: z.int(),
    suppressedCap: z.int(),
    suppressedEmpty: z.int(),
    noAddress: z.int(),
  })
  .openapi('ReminderRun');
const params = OrgParams.extend({ ruleId: z.uuid() });
const tags = ['notify'];
const path = `${ORG_PATH_PREFIX}reminder-rules` as const;
const item = `${path}/{ruleId}` as const;
function json<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}
const body = { required: true, content: json(input) };
const install = createOrgRoute({
  method: 'post',
  path: `${path}/presets`,
  tags,
  operationId: 'installReminderPreset',
  summary: 'Install a reminder preset as an editable rule and template',
  request: {
    params: OrgParams,
    body: { required: true, content: json(InstallReminderPresetInput) },
  },
  responses: {
    201: {
      description: 'Installed preset.',
      content: json(z.object({ rule, template })),
    },
    ...problemResponses,
  },
});
const list = createOrgRoute({
  method: 'get',
  path,
  tags,
  operationId: 'listReminderRules',
  summary: 'List reminder rules',
  request: { params: OrgParams },
  responses: {
    200: {
      description: 'Rules.',
      content: json(z.object({ items: z.array(rule) })),
    },
    ...problemResponses,
  },
});
const get = createOrgRoute({
  method: 'get',
  path: item,
  tags,
  operationId: 'getReminderRule',
  summary: 'Read a reminder rule',
  request: { params },
  responses: {
    200: { description: 'Rule.', content: json(rule) },
    ...problemResponses,
  },
});
const create = createOrgRoute({
  method: 'post',
  path,
  tags,
  operationId: 'createReminderRule',
  summary: 'Create a reminder rule',
  request: { params: OrgParams, body },
  responses: {
    201: { description: 'Created rule.', content: json(rule) },
    ...problemResponses,
  },
});
const update = createOrgRoute({
  method: 'put',
  path: item,
  tags,
  operationId: 'updateReminderRule',
  summary: 'Replace a reminder rule',
  request: { params, body },
  responses: {
    200: { description: 'Updated rule.', content: json(rule) },
    ...problemResponses,
  },
});
const remove = createOrgRoute({
  method: 'delete',
  path: item,
  tags,
  operationId: 'deleteReminderRule',
  summary: 'Delete a reminder rule and its runs',
  request: { params },
  responses: { 204: { description: 'Deleted rule.' }, ...problemResponses },
});
const runs = createOrgRoute({
  method: 'get',
  path: `${item}/runs`,
  tags,
  operationId: 'listReminderRuns',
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

type Read = Pick<CommandTx, 'query'>;
const show = rule.strip();
export async function requireRule(db: Read, orgId: string, ruleId: string) {
  const row = await db.query.reminderRule.findFirst({
    where: (r, { and, eq }) => and(eq(r.orgId, orgId), eq(r.id, ruleId)),
  });
  if (!row) throw new CommandNotFound();
  return row;
}
async function writeContext(c: Context<AppEnv>) {
  const ctx = requireOrg(c);
  await ctx.permissions.assert('comms:write');
  return { ...commandContext(ctx, ctx.org.id), source: 'admin' as const };
}

export function registerReminderRules(app: OpenAPIHono<AppEnv>) {
  app.openapi(install, async (c) => {
    const result = await runCommand(
      c.var.pool,
      await writeContext(c),
      installReminderPresetCommand,
      c.req.valid('json'),
    );
    return c.json(
      {
        rule: show.parse(result.rule),
        template: showTemplate(result.template),
      },
      201,
    );
  });
  app.openapi(list, async (c) => {
    const { org } = requireOrg(c);
    const rows = await orgRead(c, 'comms:read', (db) =>
      db.query.reminderRule.findMany({
        where: (r, { eq }) => eq(r.orgId, org.id),
        orderBy: (r, { asc }) => asc(r.name),
      }),
    );
    return c.json({ items: rows.map((row) => show.parse(row)) }, 200);
  });
  app.openapi(get, async (c) => {
    const { org } = requireOrg(c);
    const { ruleId } = c.req.valid('param');
    const row = await orgRead(c, 'comms:read', (db) =>
      requireRule(db, org.id, ruleId),
    );
    return c.json(show.parse(row), 200);
  });
  app.openapi(create, async (c) => {
    const row = await runCommand(
      c.var.pool,
      await writeContext(c),
      createReminderRuleCommand,
      c.req.valid('json'),
    );
    return c.json(show.parse(row), 201);
  });
  app.openapi(update, async (c) => {
    const { ruleId } = c.req.valid('param');
    const row = await runCommand(
      c.var.pool,
      await writeContext(c),
      updateReminderRuleCommand,
      { ...c.req.valid('json'), ruleId },
    );
    return c.json(show.parse(row), 200);
  });
  app.openapi(remove, async (c) => {
    const { ruleId } = c.req.valid('param');
    await runCommand(
      c.var.pool,
      await writeContext(c),
      deleteReminderRuleCommand,
      { ruleId },
    );
    return c.body(null, 204);
  });

  app.openapi(runs, async (c) => {
    const { org, timeTravel, clock } = requireOrg(c);
    const { ruleId } = c.req.valid('param');
    const { cursor, limit } = c.req.valid('query');
    const rows = await orgRead(c, 'comms:read', async (db) => {
      await requireRule(db, org.id, ruleId);
      const asOf = timeTravel ? clock.now() : null;
      const anchor = cursor
        ? await db.query.reminderRun.findFirst({
            where: (r, { and, eq, lte }) =>
              and(
                eq(r.orgId, org.id),
                eq(r.ruleId, ruleId),
                eq(r.id, cursor),
                asOf ? lte(r.committedAt, asOf) : undefined,
              ),
          })
        : undefined;
      if (cursor && !anchor) throw new CommandNotFound();
      return db.query.reminderRun.findMany({
        where: (r, { and, eq, or, lt, lte }) =>
          and(
            eq(r.orgId, org.id),
            eq(r.ruleId, ruleId),
            asOf ? lte(r.committedAt, asOf) : undefined,
            anchor
              ? or(
                  lt(r.firesAt, anchor.firesAt),
                  and(eq(r.firesAt, anchor.firesAt), lt(r.id, anchor.id)),
                )
              : undefined,
          ),
        orderBy: (r, { desc }) => [desc(r.firesAt), desc(r.id)],
        limit: limit + 1,
      });
    });
    const items = rows.slice(0, limit).map((row) =>
      run.parse({
        ...row,
        firesAt: row.firesAt.toString(),
        subject: row.subjectType
          ? { type: row.subjectType, id: row.subjectId }
          : null,
      }),
    );
    return c.json(
      {
        items,
        nextCursor: rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
      },
      200,
    );
  });
}
