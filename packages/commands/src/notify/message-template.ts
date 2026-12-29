import { schema, uuidv7 } from '@tactus/db';
import {
  MessageTemplateInput,
  type TemplateIssue,
  type TemplateKind,
} from '@tactus/domain';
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
export const CreateMessageTemplateInput = MessageTemplateInput;
export type CreateMessageTemplateInput = z.infer<
  typeof CreateMessageTemplateInput
>;
export const DeleteMessageTemplateInput = z.strictObject({
  templateId: z.uuid(),
});
export type DeleteMessageTemplateInput = z.infer<
  typeof DeleteMessageTemplateInput
>;
export const UpdateMessageTemplateInput = MessageTemplateInput.omit({
  kind: true,
})
  .partial()
  .extend(DeleteMessageTemplateInput.shape);
export type UpdateMessageTemplateInput = z.infer<
  typeof UpdateMessageTemplateInput
>;

export function invalidTemplate(issues: TemplateIssue[]): never {
  throw new CommandRejected('invalid_template', {
    status: 422,
    problemDetails: {
      // Compiler paths can be arbitrary author-supplied identifiers and quoted keys.
      issues: issues.map(({ code, part, line, column }) => ({
        code,
        part,
        line,
        column,
      })),
    },
  });
}

export function validatedTemplate(kind: TemplateKind, source: TemplateSource) {
  const compiled = compileTemplate(source, CATALOGS[kind]);
  if ('issues' in compiled) invalidTemplate(compiled.issues);
  return compiled;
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
  const catalogVersion = validatedTemplate(input.kind, input).catalog.version;
  const [template] = await tx
    .insert(messageTemplate)
    .values({
      ...input,
      id: templateId,
      orgId,
      catalogVersion,
      updatedAt: ctx.clock.now(),
    })
    .returning()
    .catch(nameConflict);
  if (!template) throw new CommandNotFound();
  await tx.emit({
    type: 'message_template.created',
    templateId,
    kind: input.kind,
  });
  return { templateId, template };
}

// Serialize edits and deletion. SELECT FOR UPDATE would give even an
// unchanged update a transaction ID, violating invariant 41.
export async function lockTemplate(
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
  const where = await lockTemplate(tx, ctx, input.templateId);
  const [current] = await tx.select().from(messageTemplate).where(where);
  if (!current) throw new CommandNotFound();
  const next = {
    name: input.name ?? current.name,
    subject: input.subject ?? current.subject,
    body: input.body ?? current.body,
  };
  const catalogVersion = validatedTemplate(current.kind, next).catalog.version;
  if (
    next.name === current.name &&
    next.body === current.body &&
    next.subject === current.subject &&
    catalogVersion === current.catalogVersion
  )
    return { changed: false, template: current };
  const [template] = await tx
    .update(messageTemplate)
    .set({ ...next, catalogVersion, updatedAt: ctx.clock.now() })
    .where(where)
    .returning()
    .catch(nameConflict);
  if (!template) throw new CommandNotFound();
  await tx.emit({
    type: 'message_template.changed',
    templateId: input.templateId,
  });
  return { changed: true, template };
}

export async function deleteMessageTemplate(
  tx: CommandTx,
  ctx: HandlerContext,
  { templateId }: DeleteMessageTemplateInput,
) {
  const where = await lockTemplate(tx, ctx, templateId);
  const r = schema.reminderRule;
  const [reference] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.orgId, tenantOf(ctx)), eq(r.templateId, templateId)))
    .limit(1);
  if (reference) throw new CommandRejected('template_in_use');
  const rows = await tx
    .delete(messageTemplate)
    .where(where)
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
