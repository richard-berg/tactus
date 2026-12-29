import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  addMailAllowlistEntryCommand,
  CommandNotFound,
  removeMailAllowlistEntryCommand,
  runCommand,
} from '@tactus/commands';
import type { schema } from '@tactus/db';
import {
  CAPTURED_MAIL_ORIGINS,
  CAPTURED_MAIL_REASONS,
  MAIL_ALLOWLIST_LIMIT,
} from '@tactus/domain';
import { commandContext, type AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';

const address = z.email().max(254);
const note = z.string().max(200);
const MailAllowlistEntry = z
  .object({
    id: z.uuid(),
    address,
    note: note.nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi('MailAllowlistEntry');

const origin = z.enum(CAPTURED_MAIL_ORIGINS);
const reason = z.enum(CAPTURED_MAIL_REASONS);
const common = {
  id: z.uuid(),
  origin,
  originId: z.uuid().nullable(),
  reason,
  asOf: z.iso.datetime().nullable(),
  capturedAt: z.iso.datetime(),
  subject: z.string(),
};
const CapturedMailSummary = z
  .object({ ...common, recipientCount: z.int().positive() })
  .openapi('CapturedMailSummary');
const CapturedMail = z
  .object({
    ...common,
    orgId: z.uuid(),
    intendedRecipients: z.array(z.string()),
    fromHeader: z.string(),
    replyTo: z.array(z.string()),
    textBody: z.string(),
    htmlBody: z.string().nullable(),
    headers: z.record(z.string(), z.string()),
    idempotencyKey: z.string().nullable(),
  })
  .openapi('CapturedMail');

function json<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}

const allowlistPath = `${ORG_PATH_PREFIX}mail-allowlist` as const;
const outboxPath = `${ORG_PATH_PREFIX}captured-mail` as const;
const tags = ['evaluation'];

const listMailAllowlist = createOrgRoute({
  method: 'get',
  path: allowlistPath,
  operationId: 'listMailAllowlist',
  tags,
  summary: 'List addresses allowed to receive evaluation mail',
  request: { params: OrgParams },
  responses: {
    200: {
      description: 'Allowed addresses.',
      content: json(
        z.object({
          items: z.array(MailAllowlistEntry).max(MAIL_ALLOWLIST_LIMIT),
        }),
      ),
    },
    ...problemResponses,
  },
});
const addMailAllowlistEntry = createOrgRoute({
  method: 'post',
  path: allowlistPath,
  operationId: 'addMailAllowlistEntry',
  tags,
  summary: 'Allow an address to receive evaluation mail',
  request: {
    params: OrgParams,
    body: {
      required: true,
      content: json(z.object({ address, note: note.optional() })),
    },
  },
  responses: {
    201: { description: 'Address added.', content: json(MailAllowlistEntry) },
    200: {
      description: 'Address already listed.',
      content: json(MailAllowlistEntry),
    },
    ...problemResponses,
  },
});
const removeMailAllowlistEntry = createOrgRoute({
  method: 'delete',
  path: `${allowlistPath}/{mailAllowlistEntryId}`,
  operationId: 'removeMailAllowlistEntry',
  tags,
  summary: 'Remove an address from the evaluation mail allowlist',
  request: { params: OrgParams.extend({ mailAllowlistEntryId: z.uuid() }) },
  responses: { 204: { description: 'Address removed.' }, ...problemResponses },
});
const listCapturedMail = createOrgRoute({
  method: 'get',
  path: outboxPath,
  operationId: 'listCapturedMail',
  tags,
  summary: 'List captured messages, newest first',
  request: {
    params: OrgParams,
    query: z.object({
      cursor: z.uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      origin: origin.optional(),
      originId: z.uuid().optional(),
      reason: reason.optional(),
    }),
  },
  responses: {
    200: {
      description: 'Captured messages, including replay output.',
      content: json(
        z.object({
          items: z.array(CapturedMailSummary),
          nextCursor: z.uuid().nullable(),
        }),
      ),
    },
    ...problemResponses,
  },
});
const getCapturedMail = createOrgRoute({
  method: 'get',
  path: `${outboxPath}/{capturedMailId}`,
  operationId: 'getCapturedMail',
  tags,
  summary: 'Read a captured message',
  request: { params: OrgParams.extend({ capturedMailId: z.uuid() }) },
  responses: {
    200: { description: 'Captured message.', content: json(CapturedMail) },
    ...problemResponses,
  },
});

function showEntry({
  id,
  address,
  note,
  createdAt,
}: typeof schema.mailAllowlistEntry.$inferSelect) {
  return { id, address, note, createdAt: createdAt.toString() };
}

export function registerEvaluation(app: OpenAPIHono<AppEnv>) {
  app.openapi(listMailAllowlist, async (c) => {
    const { org } = requireOrg(c);
    const entries = await orgRead(c, 'admin:read', (db) =>
      db.query.mailAllowlistEntry.findMany({
        where: (t, { eq }) => eq(t.orgId, org.id),
        orderBy: (t, { asc }) => asc(t.address),
      }),
    );
    return c.json({ items: entries.map(showEntry) }, 200);
  });
  app.openapi(addMailAllowlistEntry, async (c) => {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('admin:write');
    const result = await runCommand(
      c.var.pool,
      { ...commandContext(ctx, ctx.org.id), source: 'admin' },
      addMailAllowlistEntryCommand,
      c.req.valid('json'),
    );
    return c.json(showEntry(result.entry), result.created ? 201 : 200);
  });
  app.openapi(removeMailAllowlistEntry, async (c) => {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('admin:write');
    await runCommand(
      c.var.pool,
      { ...commandContext(ctx, ctx.org.id), source: 'admin' },
      removeMailAllowlistEntryCommand,
      { entryId: c.req.valid('param').mailAllowlistEntryId },
    );
    return c.body(null, 204);
  });
  // Replay output remains visible while viewing its pretend instant. Never filter by the read clock.
  app.openapi(listCapturedMail, async (c) => {
    const { org } = requireOrg(c);
    const query = c.req.valid('query');
    const rows = await orgRead(c, 'admin:read', async (db) => {
      // Check origin visibility independently of the page and its other filters.
      const { originId } = query;
      if (originId) {
        const found = await db.query.capturedMail.findFirst({
          columns: { id: true },
          where: (t, { and, eq }) =>
            and(eq(t.orgId, org.id), eq(t.originId, originId)),
        });
        if (!found) throw new CommandNotFound();
      }
      return db.query.capturedMail.findMany({
        columns: {
          id: true,
          origin: true,
          originId: true,
          reason: true,
          asOf: true,
          capturedAt: true,
          subject: true,
        },
        extras: (t, { sql }) => ({
          recipientCount: sql<number>`cardinality(${t.intendedRecipients})`.as(
            'recipient_count',
          ),
        }),
        where: (t, { and, eq, lt }) =>
          and(
            eq(t.orgId, org.id),
            query.cursor ? lt(t.id, query.cursor) : undefined,
            query.origin ? eq(t.origin, query.origin) : undefined,
            query.originId ? eq(t.originId, query.originId) : undefined,
            query.reason ? eq(t.reason, query.reason) : undefined,
          ),
        orderBy: (t, { desc }) => desc(t.id),
        limit: query.limit + 1,
      });
    });
    const items = rows.slice(0, query.limit).map((row) => ({
      ...row,
      asOf: row.asOf?.toString() ?? null,
      capturedAt: row.capturedAt.toString(),
    }));
    const nextCursor =
      rows.length > query.limit ? (items.at(-1)?.id ?? null) : null;
    return c.json({ items, nextCursor }, 200);
  });
  app.openapi(getCapturedMail, async (c) => {
    const { org } = requireOrg(c);
    const { capturedMailId } = c.req.valid('param');
    const row = await orgRead(c, 'admin:read', (db) =>
      db.query.capturedMail.findFirst({
        where: (t, { and, eq }) =>
          and(eq(t.orgId, org.id), eq(t.id, capturedMailId)),
      }),
    );
    if (!row) throw new CommandNotFound();
    return c.json(
      {
        ...row,
        asOf: row.asOf?.toString() ?? null,
        capturedAt: row.capturedAt.toString(),
      },
      200,
    );
  });
}
