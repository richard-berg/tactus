import { Temporal } from '@tactus/clock';
import {
  NOTIFICATION_SUBJECTS,
  type NotificationOrigin,
  type OutboundMail,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound } from '../errors.ts';
import { reminderEmail, reportEmail } from '../notify/planned-email.ts';
import { tenantOf } from '../people/profile.ts';
import { administerOrg } from '../permissions/directory.ts';

export const ReplayTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('report_schedule'), id: z.uuid() }),
  z.strictObject({
    kind: z.literal('reminder_rule'),
    id: z.uuid(),
    subject: z
      .strictObject({ type: z.enum(NOTIFICATION_SUBJECTS), id: z.uuid() })
      .optional(),
  }),
]);

export const ReplayScheduledRunInput = z.strictObject({
  target: ReplayTarget,
  asOf: z.instanceof(Temporal.Instant),
  planned: z.array(
    z.discriminatedUnion('origin', [reportEmail, reminderEmail]),
  ),
});
export type ReplayScheduledRunInput = z.infer<typeof ReplayScheduledRunInput>;

// The command can only ask the org mail gate for a fresh replay capture.
export interface ReplayMailer {
  send(
    tx: CommandTx,
    context: {
      orgId: string;
      origin: NotificationOrigin;
      originId: string;
      idempotencyKey: null;
      replay: { asOf: Temporal.Instant };
    },
    mail: OutboundMail,
  ): Promise<{ capturedMailId: string | null }>;
}

export async function replayScheduledRun(
  tx: CommandTx,
  ctx: HandlerContext,
  { target, asOf, planned }: ReplayScheduledRunInput,
) {
  const orgId = tenantOf(ctx);
  const mailer = ctx.replayMailer;
  if (!mailer) throw new AppError('Missing replay mailer');
  const report = target.kind === 'report_schedule';
  const row = report
    ? await tx.query.reportSchedule.findFirst({
        columns: { id: true },
        where: (s, { and, eq }) => and(eq(s.orgId, orgId), eq(s.id, target.id)),
      })
    : await tx.query.reminderRule.findFirst({
        columns: { id: true },
        where: (r, { and, eq }) => and(eq(r.orgId, orgId), eq(r.id, target.id)),
      });
  if (!row) throw new CommandNotFound();
  const capturedMailIds: string[] = [];
  for (const { origin, originId, mail } of planned) {
    if (origin !== (report ? 'report' : 'reminder') || originId !== row.id)
      throw new AppError('Invalid replay plan');
    if (!mail) continue;
    const { capturedMailId } = await mailer.send(
      tx,
      { orgId, origin, originId, idempotencyKey: null, replay: { asOf } },
      mail,
    );
    if (!capturedMailId) throw new AppError('Missing replay capture');
    capturedMailIds.push(capturedMailId);
  }
  await tx.emit({
    type: 'scheduled_run.replayed',
    targetKind: target.kind,
    targetId: row.id,
    asOf: asOf.toString(),
    capturedCount: capturedMailIds.length,
  });
  return capturedMailIds;
}

export const replayScheduledRunCommand = defineCommand({
  type: 'evaluation.replay_scheduled_run',
  scope: 'org',
  input: ReplayScheduledRunInput,
  authorize: administerOrg,
  handler: replayScheduledRun,
});
