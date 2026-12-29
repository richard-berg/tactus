import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  createMessageTemplateCommand,
  deleteMessageTemplateCommand,
  getMessageTemplate,
  invalidTemplate,
  listMergeFieldCatalogs,
  previewMessageTemplate,
  runCommand,
  TEMPLATE_TEST_SEND_LIMIT,
  templateTestRetryAfter,
  testSendMessageTemplateCommand,
  updateMessageTemplateCommand,
} from '@tactus/commands';
import type { schema } from '@tactus/db';
import {
  MailSendError,
  OutboundMailSchema,
  type OutboundMail,
} from '@tactus/mail';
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
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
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
const template = z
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
    fields: z.array(field.extend({ item: z.array(field).optional() })),
  })
  .openapi('MergeFieldCatalog');

function json<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}
const previewRequest = {
  params: OrgParams,
  body: {
    required: true,
    content: json(
      z
        .strictObject(PreviewMessageTemplateInput.shape)
        .openapi('PreviewMessageTemplateInput'),
    ),
  },
};
const list = createOrgRoute({
  method: 'get',
  path,
  operationId: 'listMessageTemplates',
  tags,
  summary: 'List up to 500 message templates by name',
  request: { params: OrgParams },
  responses: {
    200: {
      description: 'Message templates.',
      content: json(z.object({ items: z.array(template).max(500) })),
    },
    ...problemResponses,
  },
});
const get = createOrgRoute({
  method: 'get',
  path: item,
  operationId: 'getMessageTemplate',
  tags,
  summary: 'Read a message template',
  request: { params },
  responses: {
    200: { description: 'Message template.', content: json(template) },
    ...problemResponses,
  },
});
const create = createOrgRoute({
  method: 'post',
  path,
  operationId: 'createMessageTemplate',
  tags,
  summary: 'Create a message template',
  request: {
    params: OrgParams,
    body: {
      required: true,
      content: json(
        z
          .strictObject(MessageTemplateInput.shape)
          .openapi('MessageTemplateInput'),
      ),
    },
  },
  responses: {
    201: { description: 'Created message template.', content: json(template) },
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
    body: {
      required: true,
      content: json(MessageTemplateInput.omit({ kind: true })),
    },
  },
  responses: {
    200: { description: 'Updated message template.', content: json(template) },
    ...problemResponses,
  },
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
  responses: {
    200: {
      description: 'Catalogs for editor autocomplete.',
      content: json(z.object({ items: z.array(catalog) })),
    },
    ...problemResponses,
  },
});
const preview = createOrgRoute({
  method: 'post',
  path: `${path}/preview`,
  operationId: 'previewMessageTemplate',
  tags,
  'x-tactus-time-travel-read': true,
  summary: 'Preview a saved template or draft for one member',
  request: previewRequest,
  responses: {
    200: {
      description: 'Rendered message.',
      content: json(
        z.strictObject(RenderedPreview.shape).openapi('RenderedPreview'),
      ),
    },
    ...problemResponses,
  },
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
      content: json(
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

function show({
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

// Check rendered content before capture or delivery. The transport can reject a
// valid message for unrelated reasons, so never translate its exceptions here.
function validateTestMessage(mail: OutboundMail) {
  const result = OutboundMailSchema.safeParse(mail);
  if (result.success) return;
  // Neither Zod diagnostics nor rendered text belong in a public problem.
  invalidTemplate(
    result.error.issues.map(({ path, code }): TemplateIssue => {
      const [field] = path;
      if (
        field === 'subject' &&
        (code === 'custom' || code === 'invalid_format' || code === 'too_big')
      )
        return {
          part: 'subject',
          code: code === 'too_big' ? 'too_large' : 'syntax',
          line: 1,
          column: 1,
        };
      if (field === 'text' && (code === 'custom' || code === 'too_small'))
        return {
          part: 'body',
          code: code === 'custom' ? 'too_large' : 'syntax',
          line: 1,
          column: 1,
        };
      throw new MailSendError('invalid_message');
    }),
  );
}

function adminContext(ctx: ReturnType<typeof requireOrg>) {
  return { ...commandContext(ctx, ctx.org.id), source: 'admin' as const };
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
    const ctx = requireOrg(c);
    await ctx.permissions.assert('comms:write');
    const result = await runCommand(
      c.var.pool,
      adminContext(ctx),
      createMessageTemplateCommand,
      c.req.valid('json'),
    );
    return c.json(show(result.template), 201);
  });
  app.openapi(update, async (c) => {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('comms:write');
    const result = await runCommand(
      c.var.pool,
      adminContext(ctx),
      updateMessageTemplateCommand,
      {
        ...c.req.valid('json'),
        templateId: c.req.valid('param').templateId,
      },
    );
    return c.json(show(result.template), 200);
  });
  app.openapi(remove, async (c) => {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('comms:write');
    await runCommand(
      c.var.pool,
      adminContext(ctx),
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
    const attempt = await limiter.consume(
      testSendPolicy,
      ctx.org.id + ':' + ctx.actor.personId,
    );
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
      return hourlyLimitResponse(c, testSendPolicy, {
        ...attempt,
        retryAfterSeconds: Math.max(attempt.retryAfterSeconds, wait),
      });
    }
    const from = deps.auth.mailFrom.address;
    const result = await runCommand(
      c.var.pool,
      adminContext(ctx),
      testSendMessageTemplateCommand,
      c.req.valid('json'),
      {
        templateTestMail: {
          appOrigin: deps.appOrigin,
          // Config validation requires the auth sender to use a listed domain.
          mailDomain: from.slice(from.lastIndexOf('@') + 1).toLowerCase(),
          send(tx, context, message) {
            validateTestMessage(message);
            return deps.orgMailer.send(tx, context, message);
          },
        },
      },
    );
    if ('retryAfterSeconds' in result) {
      return hourlyLimitResponse(c, testSendPolicy, {
        limit: TEMPLATE_TEST_SEND_LIMIT,
        remaining: 0,
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }
    return c.json(result, 202);
  });
}
