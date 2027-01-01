import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  createMessageTemplateCommand,
  deleteMessageTemplateCommand,
  getMessageTemplate,
  listMergeFieldCatalogs,
  previewMessageTemplate,
  runCommand,
  TEMPLATE_TEST_SEND_LIMIT,
  templateTestRetryAfter,
  testSendMessageTemplateCommand,
  updateMessageTemplateCommand,
} from '@tactus/commands';
import type { schema } from '@tactus/db';
import { MailSendError } from '@tactus/mail';
import {
  MessageTemplate,
  MessageTemplateInput,
  PreviewMessageTemplateInput,
  RenderedPreview,
  TemplateIssue,
  TemplateTestOutcome,
  TEMPLATE_KINDS,
} from '@tactus/domain';
import { commandContext, type AppDeps, type AppEnv } from '../context.ts';
import {
  createOrgRoute,
  OrgParams,
  ORG_PATH_PREFIX,
  jsonContent,
  jsonBody,
  okResponses,
} from '../openapi.ts';
import { orgRead, orgWriteContext, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';
import { hourlyLimitResponse } from '../rate-limit/http.ts';
import { createPostgresRateLimiter } from '../rate-limit/index.ts';
import { rateLimited } from './auth.ts';

const testSendPolicy = {
  name: 'message-template-test-send',
  capacity: TEMPLATE_TEST_SEND_LIMIT,
  refillPerHour: TEMPLATE_TEST_SEND_LIMIT,
};
const tags = ['notify'];
const path = `${ORG_PATH_PREFIX}message-templates` as const;
const item = `${path}/{templateId}` as const;
const params = OrgParams.extend({ templateId: z.uuid() });
// Domain schemas may be constructed before Hono extends Zod with openapi().
export const template = z
  .strictObject(MessageTemplate.shape)
  .openapi('MessageTemplate');
const field = z.object({
  path: z.string(),
  type: z.enum(['string', 'instant', 'number', 'boolean', 'list']),
  description: z.string(),
});
const catalog = z
  .object({
    kind: z.enum(TEMPLATE_KINDS),
    version: z.int().positive(),
    fields: z.array(
      field.extend({
        item: z.array(field).optional(),
        skipRecipientIfEmpty: z.boolean().optional(),
      }),
    ),
  })
  .openapi('MergeFieldCatalog');

const previewRequest = {
  params: OrgParams,
  body: jsonBody(
    z
      .strictObject(PreviewMessageTemplateInput.shape)
      .openapi('PreviewMessageTemplateInput'),
  ),
};
const list = createOrgRoute({
  method: 'get',
  path,
  operationId: 'listMessageTemplates',
  tags,
  summary: 'List up to 500 message templates by name',
  request: { params: OrgParams },
  responses: okResponses(
    z.object({ items: z.array(template).max(500) }),
    'Message templates.',
  ),
});
const get = createOrgRoute({
  method: 'get',
  path: item,
  operationId: 'getMessageTemplate',
  tags,
  summary: 'Read a message template',
  request: { params },
  responses: okResponses(template, 'Message template.'),
});
const create = createOrgRoute({
  method: 'post',
  path,
  operationId: 'createMessageTemplate',
  tags,
  summary: 'Create a message template',
  request: {
    params: OrgParams,
    body: jsonBody(
      z
        .strictObject(MessageTemplateInput.shape)
        .openapi('MessageTemplateInput'),
    ),
  },
  responses: {
    201: {
      description: 'Created message template.',
      content: jsonContent(template),
    },
    ...problemResponses,
  },
});
const update = createOrgRoute({
  method: 'put',
  path: item,
  operationId: 'updateMessageTemplate',
  tags,
  summary: 'Replace a template name and content, keeping its kind',
  request: {
    params,
    body: jsonBody(MessageTemplateInput.omit({ kind: true })),
  },
  responses: okResponses(template, 'Updated message template.'),
});
const remove = createOrgRoute({
  method: 'delete',
  path: item,
  operationId: 'deleteMessageTemplate',
  tags,
  summary: 'Delete a message template',
  request: { params },
  responses: {
    204: { description: 'Deleted message template.' },
    ...problemResponses,
  },
});
const catalogs = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}message-template-catalogs`,
  operationId: 'listMergeFieldCatalogs',
  tags,
  summary: 'List merge field catalogs by kind and field path',
  request: { params: OrgParams },
  responses: okResponses(
    z.object({ items: z.array(catalog) }),
    'Catalogs for editor autocomplete.',
  ),
});
const preview = createOrgRoute({
  method: 'post',
  path: `${path}/preview`,
  operationId: 'previewMessageTemplate',
  tags,
  'x-tactus-time-travel-read': true,
  summary: 'Preview a saved template or draft for one member',
  request: previewRequest,
  responses: okResponses(
    z.strictObject(RenderedPreview.shape).openapi('RenderedPreview'),
    'Rendered message.',
  ),
});
const testSend = createOrgRoute({
  method: 'post',
  path: `${path}/test-send`,
  operationId: 'testSendMessageTemplate',
  tags,
  summary: 'Send a test copy to the signed-in author only',
  request: previewRequest,
  responses: {
    202: {
      description: 'Sent to the author or captured for evaluation.',
      content: jsonContent(
        z.object({
          outcome: TemplateTestOutcome,
          capturedMailId: z.uuid().nullable(),
        }),
      ),
    },
    429: rateLimited,
    ...problemResponses,
  },
});

export function show({
  id,
  name,
  kind,
  catalogVersion,
  subject,
  body,
  updatedAt,
}: typeof schema.messageTemplate.$inferSelect): MessageTemplate {
  return {
    id,
    name,
    kind,
    catalogVersion,
    subject,
    body,
    updatedAt: updatedAt.toString(),
  };
}

export function registerMessageTemplates(
  app: OpenAPIHono<AppEnv>,
  deps: AppDeps,
  secret: Uint8Array,
) {
  app.openAPIRegistry.register(
    'TemplateIssue',
    z.strictObject(TemplateIssue.shape),
  );
  app.openapi(list, async (c) => {
    const { org } = requireOrg(c);
    const rows = await orgRead(c, 'comms:read', (db) =>
      db.query.messageTemplate.findMany({
        where: (t, { eq }) => eq(t.orgId, org.id),
        orderBy: (t, { asc }) => [asc(t.name), asc(t.id)],
        limit: 500,
      }),
    );
    return c.json({ items: rows.map(show) }, 200);
  });
  app.openapi(get, async (c) => {
    const { org } = requireOrg(c);
    const { templateId } = c.req.valid('param');
    const row = await orgRead(c, 'comms:read', (db) =>
      getMessageTemplate(db, org.id, templateId),
    );
    return c.json(show(row), 200);
  });
  app.openapi(create, async (c) => {
    const result = await runCommand(
      c.var.pool,
      await orgWriteContext(c, 'comms:write'),
      createMessageTemplateCommand,
      c.req.valid('json'),
    );
    return c.json(show(result.template), 201);
  });
  app.openapi(update, async (c) => {
    const result = await runCommand(
      c.var.pool,
      await orgWriteContext(c, 'comms:write'),
      updateMessageTemplateCommand,
      {
        ...c.req.valid('json'),
        templateId: c.req.valid('param').templateId,
      },
    );
    return c.json(show(result.template), 200);
  });
  app.openapi(remove, async (c) => {
    await runCommand(
      c.var.pool,
      await orgWriteContext(c, 'comms:write'),
      deleteMessageTemplateCommand,
      { templateId: c.req.valid('param').templateId },
    );
    return c.body(null, 204);
  });
  app.openapi(catalogs, async (c) => {
    await requireOrg(c).permissions.assert('comms:read');
    return c.json({ items: listMergeFieldCatalogs() }, 200);
  });
  app.openapi(preview, async (c) => {
    const ctx = requireOrg(c);
    const input = c.req.valid('json');
    const result = await orgRead(c, 'comms:write', (db) =>
      previewMessageTemplate(
        db,
        {
          ...ctx,
          orgId: ctx.org.id,
          appOrigin: deps.appOrigin,
        },
        input,
      ),
    );
    return c.json(result, 200);
  });
  app.openapi(testSend, async (c) => {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('comms:write');
    const limiter = createPostgresRateLimiter({
      pool: c.var.pool,
      wallClock: ctx.wallClock,
      secret,
      requestId: ctx.requestId,
    });
    const attempt = await limiter.consumeWithRefill(
      testSendPolicy,
      ctx.org.id + ':' + ctx.actor.personId,
    );
    // The bucket can be empty before this request or after it spends a token.
    const limited = (windowWait: number) =>
      hourlyLimitResponse(c, testSendPolicy, {
        limit: attempt.limit,
        remaining: 0,
        retryAfterSeconds: Math.max(attempt.nextChargeSeconds, windowWait),
      });
    if (!attempt.allowed) {
      // A refill alone may not free a slot in the rolling send window.
      const wait = await orgRead(c, 'comms:write', (db) =>
        templateTestRetryAfter(
          db,
          ctx.org.id,
          ctx.actor.personId,
          ctx.wallClock.now(),
        ),
      );
      return limited(wait);
    }
    const mailDomain = deps.notifyMailDomain;
    if (!mailDomain) throw new MailSendError('config');
    const result = await runCommand(
      c.var.pool,
      { ...commandContext(ctx, ctx.org.id), source: 'admin' },
      testSendMessageTemplateCommand,
      c.req.valid('json'),
      {
        templateTestMail: {
          appOrigin: deps.appOrigin,
          mailDomain,
          send(tx, context, message) {
            return deps.orgMailer.send(tx, context, message);
          },
        },
      },
    );
    if ('retryAfterSeconds' in result) return limited(result.retryAfterSeconds);
    return c.json(result, 202);
  });
}
