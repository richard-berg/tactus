import {
  AudienceError,
  loadAudienceCatalog,
  validateAudience,
} from '@tactus/audience';
import { schema, uuidv7 } from '@tactus/db';
import {
  parseAudienceExpression,
  WeeklyCadence,
  type ReportRecipient,
} from '@tactus/domain';
import { ReportKindName, type ReportPermissionLookup } from '@tactus/notify';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import {
  createPermissions,
  defaultResolver,
  hasLoginAccess,
} from '../permissions/index.ts';
import { administerOrg } from '../permissions/directory.ts';
import { findEnsemble } from '../structure/shared.ts';
import { isUniqueViolation } from '../pg-error.ts';

const { reportSchedule: s, reportRun: r, position, orgPerson } = schema;

export const reportPermissions: ReportPermissionLookup = async (tx, input) => {
  const { orgId, orgPersonId, at } = input;
  const { person } = schema;
  const [member] = await tx
    .select({ personId: person.id })
    .from(orgPerson)
    .innerJoin(
      person,
      and(
        eq(person.id, orgPerson.personId),
        isNotNull(person.loginEmail),
        eq(person.emailVerified, true),
      ),
    )
    .where(and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, orgPersonId)));
  if (!member?.personId || !(await hasLoginAccess(tx, input))) return null;
  return createPermissions(tx, { orgPersonId, at, resolver: defaultResolver });
};

export const ReportScheduleInput = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(120)
    .refine((v) => !v.includes('\0')),
  kind: ReportKindName,
  cadence: WeeklyCadence,
  recipients: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('position'), positionId: z.uuid() }),
        // Run the bounded parser before recursive validation, including for a command caller.
        z.strictObject({
          kind: z.literal('audience'),
          expression: z.record(z.string(), z.unknown()),
        }),
      ]),
    )
    .min(1)
    .max(10),
  replyToPositionId: z.uuid().nullish(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  active: z.boolean().optional(),
});
export type ReportScheduleInput = z.infer<typeof ReportScheduleInput>;
export const DeleteReportScheduleInput = z.strictObject({
  scheduleId: z.uuid(),
});
export const UpdateReportScheduleInput = ReportScheduleInput.extend(
  DeleteReportScheduleInput.shape,
);

function invalidAudience(
  index: number,
  issues: readonly { path: readonly (string | number)[]; code: string }[],
): never {
  throw new CommandRejected('invalid_audience', {
    status: 422,
    problemDetails: {
      issues: issues.map(({ path, code }) => ({
        path: ['recipients', index, 'expression', ...path],
        code,
      })),
    },
  });
}

async function validate(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ReportScheduleInput,
) {
  const orgId = tenantOf(ctx);
  const kind = ctx.reports?.get(input.kind);
  if (!kind) throw new CommandRejected('unknown_report_kind', { status: 422 });
  const parsed = kind.parameters.safeParse(input.parameters ?? {});
  if (!parsed.success)
    throw new CommandRejected('invalid_parameters', {
      status: 422,
      problemDetails: {
        issues: parsed.error.issues.map(({ path, code }) => ({
          path: [
            'parameters',
            ...path.filter(
              (key): key is string | number => typeof key !== 'symbol',
            ),
          ],
          code,
        })),
      },
    });
  const refs = kind.parameterReferences?.(parsed.data);
  if (refs?.ensembleId) await findEnsemble(tx, orgId, refs.ensembleId);
  if (refs?.eventTypeIds?.length) {
    // Check the whole list in one query. UUID spelling and duplicates do not change membership.
    const ids = new Set(refs.eventTypeIds.map((id) => id.toLowerCase()));
    const { eventType } = schema;
    const found = await tx
      .select({ id: eventType.id })
      .from(eventType)
      .where(
        and(
          eq(eventType.orgId, orgId),
          sql`${eventType.id} = any(${sql.param([...ids])}::uuid[])`,
        ),
      );
    if (found.length !== ids.size) throw new CommandNotFound();
  }
  const parameters = z.record(z.string(), z.unknown()).parse(parsed.data);
  const recipients: ReportRecipient[] = [];
  async function requirePosition(id: string) {
    const [row] = await tx
      .select({ id: position.id })
      .from(position)
      .where(and(eq(position.orgId, orgId), eq(position.id, id)));
    if (!row) throw new CommandNotFound();
    return row.id;
  }
  for (const [index, item] of input.recipients.entries()) {
    if (item.kind === 'position') {
      recipients.push({
        kind: 'position',
        positionId: await requirePosition(item.positionId),
      });
      continue;
    }
    const expression = parseAudienceExpression(item.expression);
    if (!expression.ok) invalidAudience(index, expression.issues);
    try {
      const catalog = await loadAudienceCatalog(tx, {
        orgId,
        expr: expression.value,
      });
      const issues = validateAudience(expression.value, catalog);
      if (issues.length) invalidAudience(index, issues);
    } catch (error) {
      if (error instanceof AudienceError) invalidAudience(index, [error]);
      throw error;
    }
    recipients.push({ kind: 'audience', expression: expression.value });
  }
  return {
    name: input.name,
    kind: kind.kind,
    cadence: input.cadence,
    recipients,
    replyToPositionId: input.replyToPositionId
      ? await requirePosition(input.replyToPositionId)
      : null,
    parameters,
    active: input.active ?? true,
  };
}

function nameConflict(error: unknown): never {
  if (isUniqueViolation(error, 'report_schedule_name_uq'))
    throw new CommandRejected('name_taken', { status: 422 });
  throw error;
}

// Serialize edits, deletion and commits without assigning a transaction ID to no-ops.
export async function lockSchedule(
  tx: CommandTx,
  orgId: string,
  scheduleId: string,
  mode: 'write' | 'share' = 'write',
) {
  const key =
    'report_schedule:' + orgId.toLowerCase() + ':' + scheduleId.toLowerCase();
  await tx.execute(
    mode === 'share'
      ? sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}::text,0))`
      : sql`select pg_advisory_xact_lock(hashtextextended(${key}::text,0))`,
  );
  const where = and(eq(s.orgId, orgId), eq(s.id, scheduleId));
  const query = tx.select().from(s).where(where);
  const [schedule] = mode === 'share' ? await query.for('share') : await query;
  return { schedule, where };
}

export const createReportScheduleCommand = defineCommand({
  type: 'report_schedule.create',
  scope: 'org',
  input: ReportScheduleInput,
  authorize: administerOrg,
  async handler(tx, ctx, input) {
    const fields = await validate(tx, ctx, input);
    const id = uuidv7(ctx.clock);
    const row = {
      ...fields,
      id,
      orgId: tenantOf(ctx),
      revision: uuidv7(ctx.clock),
      updatedAt: ctx.now,
      skippedThrough: null,
    };
    await tx.insert(s).values(row).catch(nameConflict);
    await tx.emit({
      type: 'report_schedule.created',
      scheduleId: id,
      kind: fields.kind,
    });
    return row;
  },
});

export const updateReportScheduleCommand = defineCommand({
  type: 'report_schedule.update',
  scope: 'org',
  input: UpdateReportScheduleInput,
  authorize: administerOrg,
  async handler(tx, ctx, input) {
    const { schedule, where } = await lockSchedule(
      tx,
      tenantOf(ctx),
      input.scheduleId,
    );
    if (!schedule) throw new CommandNotFound();
    const fields = await validate(tx, ctx, input);
    if (isDeepStrictEqual(schedule, { ...schedule, ...fields }))
      return schedule;
    const next = {
      ...fields,
      revision: uuidv7(ctx.clock),
      updatedAt: ctx.now,
      skippedThrough: null,
    };
    await tx.update(s).set(next).where(where).catch(nameConflict);
    await tx.emit({ type: 'report_schedule.changed', scheduleId: schedule.id });
    return { ...schedule, ...next };
  },
});

export const deleteReportScheduleCommand = defineCommand({
  type: 'report_schedule.delete',
  scope: 'org',
  input: DeleteReportScheduleInput,
  authorize: administerOrg,
  async handler(tx, ctx, { scheduleId }) {
    const orgId = tenantOf(ctx);
    const { schedule, where } = await lockSchedule(tx, orgId, scheduleId);
    if (!schedule) throw new CommandNotFound();
    await tx
      .delete(r)
      .where(and(eq(r.orgId, orgId), eq(r.scheduleId, schedule.id)));
    await tx.delete(s).where(where);
    await tx.emit({ type: 'report_schedule.deleted', scheduleId: schedule.id });
  },
});
