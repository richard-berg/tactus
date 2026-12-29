import { timeContext, type Temporal, type TimeContext } from '@tactus/clock';
import { getOrg, schema, type DbExecutor } from '@tactus/db';
import {
  PreviewMessageTemplateInput,
  TEMPLATE_KINDS,
  type OutboundMail,
  type RenderedPreview,
} from '@tactus/domain';
import {
  buildOutboundMail,
  CATALOGS,
  formatMessage,
  loadMergeData,
  NotificationContentError,
  renderForRecipient,
  senderIdentity,
  TemplateRenderError,
  type MergeField,
  type NotifyConfig,
} from '@tactus/notify';
import { AppError } from '@tactus/observability';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { manageTemplates } from '../permissions/directory.ts';
import { invalidTemplate, validatedTemplate } from './message-template.ts';

const { messageTemplate, orgPerson } = schema;

function sortedFields(fields: readonly MergeField[]) {
  return fields.toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

function fieldInfo({ path, type, description }: MergeField) {
  return { path, type, description };
}

/** Never expose source column metadata to editors. */
export function listMergeFieldCatalogs() {
  return TEMPLATE_KINDS.toSorted().map((kind) => ({
    kind,
    version: CATALOGS[kind].version,
    fields: sortedFields(CATALOGS[kind].fields).map((field) => ({
      ...fieldInfo(field),
      ...(field.skipRecipientIfEmpty && { skipRecipientIfEmpty: true }),
      ...(field.item && { item: sortedFields(field.item).map(fieldInfo) }),
    })),
  }));
}

export async function getMessageTemplate(
  tx: DbExecutor,
  orgId: string,
  id: string,
) {
  const [row] = await tx
    .select()
    .from(messageTemplate)
    .where(and(eq(messageTemplate.orgId, orgId), eq(messageTemplate.id, id)));
  if (!row) throw new CommandNotFound();
  return row;
}

export async function previewMessageTemplate(
  tx: DbExecutor,
  ctx: TimeContext & { orgId: string; appOrigin: string },
  {
    template,
    orgPersonId,
    subject,
    contextProductionId,
  }: PreviewMessageTemplateInput,
): Promise<RenderedPreview> {
  const source =
    'id' in template
      ? await getMessageTemplate(tx, ctx.orgId, template.id)
      : template;
  const { kind } = source;
  if (
    (kind === 'event_relative' && subject?.type !== 'event') ||
    (kind === 'production_start_relative' && subject?.type !== 'production') ||
    (kind === 'recurring'
      ? subject !== undefined
      : contextProductionId !== undefined)
  )
    throw new CommandRejected('invalid_template_subject', { status: 422 });
  const compiled = validatedTemplate(kind, source);
  if (
    'catalogVersion' in source &&
    source.catalogVersion !== compiled.catalog.version
  )
    invalidTemplate([
      { code: 'catalog_version', part: 'body', line: 1, column: 1 },
    ]);
  const data = await loadMergeData(tx, ctx, {
    kind,
    orgPersonIds: [orgPersonId],
    ...(subject && { subject }),
    ...(contextProductionId && { contextProduction: contextProductionId }),
  });
  const recipient = data.get(orgPersonId.toLowerCase());
  if (!recipient) throw new CommandNotFound();
  try {
    return await renderForRecipient(compiled, recipient, await getOrg(tx));
  } catch (error) {
    if (error instanceof TemplateRenderError) invalidTemplate([error.issue]);
    throw error;
  }
}

/** Injected by the API, never supplied by the author. OrgMailer implements this port. */
export interface TemplateTestMail extends NotifyConfig {
  send(
    tx: CommandTx,
    context: {
      orgId: string;
      origin: 'notification';
      originId: string | null;
      idempotencyKey: null;
      replay: null;
    },
    mail: OutboundMail,
  ): Promise<{ capturedMailId: string | null }>;
}

export const TEMPLATE_TEST_SEND_LIMIT = 10;

/** The tenth newest committed send or capture expires exactly one hour later.
 * Count newer timestamps too, since commands can acquire the lock out of order. */
export async function templateTestRetryAfter(
  tx: DbExecutor,
  orgId: string,
  authorId: string,
  now: Temporal.Instant,
): Promise<number> {
  const e = schema.domainEvent;
  const [last] = await tx
    .select({ at: e.occurredAt })
    .from(e)
    .where(
      and(
        eq(e.orgId, orgId),
        eq(e.actorKind, 'person'),
        eq(e.actorId, authorId),
        eq(e.type, 'message_template.test_sent'),
        gt(e.occurredAt, now.subtract({ hours: 1 })),
      ),
    )
    .orderBy(desc(e.occurredAt))
    .offset(TEMPLATE_TEST_SEND_LIMIT - 1)
    .limit(1);
  if (!last) return 0;
  return last.at.add({ hours: 1 }).since(now, {
    smallestUnit: 'second',
    largestUnit: 'second',
    roundingMode: 'ceil',
  }).seconds;
}

export async function testSendMessageTemplate(
  tx: CommandTx,
  ctx: HandlerContext,
  input: PreviewMessageTemplateInput,
): Promise<
  | { outcome: 'sent' | 'captured'; capturedMailId: string | null }
  | { retryAfterSeconds: number }
> {
  const orgId = tenantOf(ctx);
  if (ctx.actor.kind !== 'person') throw new CommandForbidden();
  const mail = ctx.templateTestMail;
  if (!mail) throw new AppError('Missing test mailer');
  // Acquire before the SELECT, in a separate statement. Under READ COMMITTED
  // the next statement sees the previous sender's event after it commits.
  const key =
    'message_template.test_send:' +
    orgId.toLowerCase() +
    ':' +
    ctx.actor.id.toLowerCase();
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  const retryAfterSeconds = await templateTestRetryAfter(
    tx,
    orgId,
    ctx.actor.id,
    ctx.now,
  );
  if (retryAfterSeconds) return { retryAfterSeconds };

  const time = {
    ...timeContext(ctx.clock, null),
    orgId,
    appOrigin: mail.appOrigin,
  };
  const rendered = await previewMessageTemplate(tx, time, input);
  // Resolve only the session actor, holding their link and email stable until the send commits.
  const [author] = await tx
    .select({ email: orgPerson.email })
    .from(orgPerson)
    .where(
      and(eq(orgPerson.orgId, orgId), eq(orgPerson.personId, ctx.actor.id)),
    )
    .for('share');
  if (!author?.email)
    throw new CommandRejected('no_email_address', { status: 422 });
  const sender = await senderIdentity(tx, time, mail, {
    replyToPositionId: null,
  });
  const prefix = formatMessage(
    'notify.testSendPrefix',
    (await getOrg(tx)).locale,
    {},
  );
  const templateId =
    'id' in input.template ? input.template.id.toLowerCase() : null;
  let message: OutboundMail;
  try {
    message = buildOutboundMail({
      orgId,
      category: 'reminders',
      sender,
      to: { address: author.email },
      rendered: { ...rendered, subject: prefix + rendered.subject },
    });
  } catch (error) {
    if (error instanceof NotificationContentError)
      invalidTemplate(error.issues);
    throw error;
  }
  const { capturedMailId } = await mail.send(
    tx,
    {
      orgId,
      origin: 'notification',
      originId: templateId,
      idempotencyKey: null,
      replay: null,
    },
    message,
  );
  const outcome = capturedMailId === null ? 'sent' : 'captured';
  await tx.emit({ type: 'message_template.test_sent', templateId, outcome });
  return { outcome, capturedMailId };
}

export const testSendMessageTemplateCommand = defineCommand({
  type: 'message_template.test_send',
  scope: 'org',
  input: PreviewMessageTemplateInput,
  authorize: manageTemplates,
  handler: testSendMessageTemplate,
});
