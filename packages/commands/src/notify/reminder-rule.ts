import {
  AudienceError,
  loadAudienceCatalog,
  validateAudience,
} from '@tactus/audience';
import { schema, uuidv7 } from '@tactus/db';
import { ReminderRuleInput, ReminderTrigger } from '@tactus/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { manageTemplates } from '../permissions/directory.ts';
import { rejectTakenName } from '../structure/shared.ts';
import { lockTemplate } from './message-template.ts';

const {
  reminderRule: r,
  reminderRun: run,
  messageTemplate: t,
  eventType,
} = schema;
export const DeleteReminderRuleInput = z.strictObject({ ruleId: z.uuid() });
export const UpdateReminderRuleInput = ReminderRuleInput.extend(
  DeleteReminderRuleInput.shape,
);

async function validate(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ReminderRuleInput,
) {
  const orgId = tenantOf(ctx);
  const { audience, trigger, templateId, replyToPositionId } = input;
  const [template] = await tx
    .select({ kind: t.kind })
    .from(t)
    .where(await lockTemplate(tx, ctx, templateId));
  if (!template) throw new CommandNotFound();
  const types =
    trigger.kind === 'event_relative'
      ? trigger.eventTypeIds
      : trigger.kind === 'recurring'
        ? trigger.contextEventTypeIds
        : null;
  if (types) {
    const ids = new Set(types.map((id) => id.toLowerCase()));
    const rows = await tx
      .select({ id: eventType.id })
      .from(eventType)
      .where(and(eq(eventType.orgId, orgId), inArray(eventType.id, [...ids])));
    if (rows.length !== ids.size) throw new CommandNotFound();
  }
  try {
    const catalog = await loadAudienceCatalog(tx, { orgId, expr: audience });
    if (
      replyToPositionId &&
      !catalog.positions.some((p) => p.id === replyToPositionId.toLowerCase())
    )
      throw new CommandNotFound();
    const ref = trigger.kind === 'recurring' ? trigger.contextProduction : null;
    const ensembleId =
      trigger.kind === 'production_start_relative'
        ? trigger.ensembleId
        : ref && 'ensemble' in ref
          ? ref.ensemble
          : null;
    if (
      ensembleId &&
      !catalog.ensembles.some((e) => e.id === ensembleId.toLowerCase())
    )
      throw new CommandNotFound();
    if (ref?.kind === 'id' && !catalog.productions.some((p) => p.id === ref.id))
      throw new CommandNotFound();
    const issues = validateAudience(audience, catalog, {
      subjectAllowed:
        trigger.kind === 'event_relative' ||
        trigger.kind === 'production_start_relative',
    });
    if (issues.length)
      throw new CommandRejected('invalid_audience', {
        status: 422,
        problemDetails: {
          issues: issues.map(({ path, code }) => ({
            path: ['audience', ...path],
            code,
          })),
        },
      });
  } catch (error) {
    if (error instanceof AudienceError)
      throw new CommandRejected('invalid_audience', { status: 422 });
    throw error;
  }
  if (template.kind !== trigger.kind)
    throw new CommandRejected('template_kind_mismatch', { status: 422 });
  return {
    ...input,
    templateId: templateId.toLowerCase(),
    replyToPositionId: replyToPositionId?.toLowerCase() ?? null,
    triggerKind: trigger.kind,
  };
}

// A row lock would assign an XID even on a duplicate tick or no-op edit.
export async function lockReminderRule(
  tx: CommandTx,
  orgId: string,
  ruleId: string,
) {
  const key =
    'reminder_rule:' + orgId.toLowerCase() + ':' + ruleId.toLowerCase();
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text,0))`,
  );
  const where = and(eq(r.orgId, orgId), eq(r.id, ruleId));
  const [rule] = await tx.select().from(r).where(where);
  return { rule, where };
}

export async function createReminderRule(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ReminderRuleInput,
) {
  const fields = await validate(tx, ctx, input);
  const row = {
    ...fields,
    orgId: tenantOf(ctx),
    id: uuidv7(ctx.clock),
    revision: uuidv7(ctx.clock),
    updatedAt: ctx.now,
    skippedThrough: null,
  };
  await rejectTakenName('reminder_rule_name_uq', () =>
    tx.insert(r).values(row),
  );
  await tx.emit({ type: 'reminder_rule.created', ruleId: row.id });
  return row;
}

export const createReminderRuleCommand = defineCommand({
  type: 'reminder_rule.create',
  scope: 'org',
  input: ReminderRuleInput,
  authorize: manageTemplates,
  handler: createReminderRule,
});
export const updateReminderRuleCommand = defineCommand({
  type: 'reminder_rule.update',
  scope: 'org',
  input: UpdateReminderRuleInput,
  authorize: manageTemplates,
  async handler(tx, ctx, { ruleId, ...input }) {
    const { rule, where } = await lockReminderRule(tx, tenantOf(ctx), ruleId);
    if (!rule) throw new CommandNotFound();
    const fields = await validate(tx, ctx, input);
    // Older JSONB triggers omit defaults. An unchanged save must preserve pending runs.
    const current = { ...rule, trigger: ReminderTrigger.parse(rule.trigger) };
    if (isDeepStrictEqual(current, { ...current, ...fields })) return current;
    const changes = {
      ...fields,
      revision: uuidv7(ctx.clock),
      updatedAt: ctx.now,
      skippedThrough: null,
    };
    await rejectTakenName('reminder_rule_name_uq', () =>
      tx.update(r).set(changes).where(where),
    );
    await tx.emit({ type: 'reminder_rule.changed', ruleId: rule.id });
    return { ...rule, ...changes };
  },
});
export const deleteReminderRuleCommand = defineCommand({
  type: 'reminder_rule.delete',
  scope: 'org',
  input: DeleteReminderRuleInput,
  authorize: manageTemplates,
  async handler(tx, ctx, { ruleId }) {
    const orgId = tenantOf(ctx);
    const { rule, where } = await lockReminderRule(tx, orgId, ruleId);
    if (!rule) throw new CommandNotFound();
    await tx
      .delete(run)
      .where(and(eq(run.orgId, orgId), eq(run.ruleId, ruleId)));
    const skip = schema.reminderSkip;
    await tx
      .delete(skip)
      .where(and(eq(skip.orgId, orgId), eq(skip.ruleId, ruleId)));
    await tx.delete(r).where(where);
    await tx.emit({ type: 'reminder_rule.deleted', ruleId: rule.id });
  },
});
