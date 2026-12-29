import { schema, uuidv7 } from '@tactus/db';
import { TEMPLATE_KINDS, type TemplateKind } from '@tactus/domain';
import { CATALOGS, compileTemplate, type TemplateSource } from '@tactus/notify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { manageTemplates } from '../permissions/directory.ts';
import { isUniqueViolation } from '../pg-error.ts';

const { messageTemplate } = schema;
// PostgreSQL text cannot contain NUL. Reject it before Drizzle builds a query.
const sourceText = z.string().refine((value) => !value.includes('\u0000'));
const content = {
  name: sourceText.min(1).max(120),
  subject: sourceText.min(1).max(500),
  body: sourceText,
};
export const CreateMessageTemplateInput = z.strictObject({
  ...content,
  kind: z.enum(TEMPLATE_KINDS),
});
export type CreateMessageTemplateInput = z.infer<
  typeof CreateMessageTemplateInput
>;
export const DeleteMessageTemplateInput = z.strictObject({
  templateId: z.uuid(),
});
export type DeleteMessageTemplateInput = z.infer<
  typeof DeleteMessageTemplateInput
>;
export const UpdateMessageTemplateInput = z
  .strictObject(content)
  .partial()
  .extend(DeleteMessageTemplateInput.shape);
export type UpdateMessageTemplateInput = z.infer<
  typeof UpdateMessageTemplateInput
>;

function validate(kind: TemplateKind, source: TemplateSource): number {
  const catalog = CATALOGS[kind];
  const compiled = compileTemplate(source, catalog);
  if ('issues' in compiled)
    throw new CommandRejected('invalid_template', {
      status: 422,
      problemDetails: {
        issues: compiled.issues.map((issue) => ({ ...issue })),
      },
    });
  return catalog.version;
}

function nameConflict(error: unknown): never {
  if (isUniqueViolation(error, 'message_template_name_idx'))
    throw new CommandRejected('name_taken');
  throw error;
}

export async function createMessageTemplate(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateMessageTemplateInput,
) {
  const orgId = tenantOf(ctx);
  const templateId = uuidv7(ctx.clock);
  const catalogVersion = validate(input.kind, input);
  await tx
    .insert(messageTemplate)
    .values({
      ...input,
      id: templateId,
      orgId,
      catalogVersion,
      updatedAt: ctx.clock.now(),
    })
    .catch(nameConflict);
  await tx.emit({
    type: 'message_template.created',
    templateId,
    kind: input.kind,
  });
  return { templateId };
}

// Serialize edits and deletion. SELECT FOR UPDATE would give even an
// unchanged update a transaction ID, violating invariant 41.
async function lockTarget(
  tx: CommandTx,
  ctx: HandlerContext,
  templateId: string,
) {
  const key = `message_template:${tenantOf(ctx).toLowerCase()}:${templateId.toLowerCase()}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  return and(
    eq(messageTemplate.orgId, tenantOf(ctx)),
    eq(messageTemplate.id, templateId),
  );
}

export async function updateMessageTemplate(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateMessageTemplateInput,
) {
  const where = await lockTarget(tx, ctx, input.templateId);
  const [current] = await tx.select().from(messageTemplate).where(where);
  if (!current) throw new CommandNotFound();
  const next = {
    name: input.name ?? current.name,
    subject: input.subject ?? current.subject,
    body: input.body ?? current.body,
  };
  const catalogVersion = validate(current.kind, next);
  if (
    next.name === current.name &&
    next.body === current.body &&
    next.subject === current.subject &&
    catalogVersion === current.catalogVersion
  )
    return { changed: false };
  await tx
    .update(messageTemplate)
    .set({ ...next, catalogVersion, updatedAt: ctx.clock.now() })
    .where(where)
    .catch(nameConflict);
  await tx.emit({
    type: 'message_template.changed',
    templateId: input.templateId,
  });
  return { changed: true };
}

export async function deleteMessageTemplate(
  tx: CommandTx,
  ctx: HandlerContext,
  { templateId }: DeleteMessageTemplateInput,
) {
  const rows = await tx
    .delete(messageTemplate)
    .where(await lockTarget(tx, ctx, templateId))
    .returning({ id: messageTemplate.id });
  if (!rows.length) throw new CommandNotFound();
  await tx.emit({ type: 'message_template.deleted', templateId });
  return { deleted: true };
}

export const createMessageTemplateCommand = defineCommand({
  type: 'message_template.create',
  scope: 'org',
  input: CreateMessageTemplateInput,
  authorize: manageTemplates,
  handler: createMessageTemplate,
});
export const updateMessageTemplateCommand = defineCommand({
  type: 'message_template.update',
  scope: 'org',
  input: UpdateMessageTemplateInput,
  authorize: manageTemplates,
  handler: updateMessageTemplate,
});
export const deleteMessageTemplateCommand = defineCommand({
  type: 'message_template.delete',
  scope: 'org',
  input: DeleteMessageTemplateInput,
  authorize: manageTemplates,
  handler: deleteMessageTemplate,
});
