import { getOrgLifecycle, schema } from '@tactus/db';
import {
  deliverEmailTask,
  DELIVERY_ERROR_KINDS,
  MAIL_ERROR_CODES,
  type DeliveryErrorKind,
  type MailErrorCode,
  type NotificationOrigin,
  type OutboundMail,
  type SendResult,
} from '@tactus/domain';
import { liveMailReadiness } from '@tactus/notify';
import { AppError } from '@tactus/observability';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandForbidden } from '../errors.ts';
import { defineTaskHandler } from '../jobs/define.ts';
import { tenantOf } from '../people/profile.ts';
import { lockSchedule } from './report-schedule.ts';

export { deliverEmailTask };

// Injected by the worker. @tactus/mail implements this using OrgMailer and
// translates provider failures into safe codes before they reach a job.
export type NotificationSender = (
  tx: CommandTx,
  ctx: {
    orgId: string;
    origin: NotificationOrigin;
    originId: string;
    idempotencyKey: string;
    replay: null;
  },
  mail: OutboundMail,
  /** Run after the mail gate's locks and before either capture or send. */
  checkReportAccess?: () => Promise<boolean>,
) => Promise<
  | { status: 'sent'; send: SendResult }
  | { status: 'captured'; capturedMailId: string }
  | { status: 'excluded' }
  | {
      status: 'failed';
      errorKind: Exclude<DeliveryErrorKind, 'live_not_ready'>;
      errorCode: MailErrorCode | null;
    }
>;

type Outcome =
  | Exclude<Awaited<ReturnType<NotificationSender>>, { status: 'excluded' }>
  | ({ status: 'failed' } & Omit<FailNotificationDeliveryInput, 'deliveryId'>);

class DeliveryFailure extends AppError<'Notification delivery failed'> {
  readonly outcome: Extract<Outcome, { status: 'failed' }>;
  constructor(outcome: Extract<Outcome, { status: 'failed' }>) {
    super('Notification delivery failed');
    this.outcome = outcome;
  }
}

const { notification: n, notificationDelivery: d } = schema;
const system = ['job.notify.deliver_email'] as const;
const authorize = () => Promise.reject(new CommandForbidden());
// Bind the queued address and subject to the same schedule revision. A deleted
// schedule, a changed address or an unverifiable permission suppresses delivery.
async function verifyReport(
  tx: CommandTx,
  ctx: HandlerContext,
  row: NonNullable<Awaited<ReturnType<typeof lockQueued>>>,
) {
  const orgId = tenantOf(ctx);
  const { reportRun: r, orgPerson: p, person, policyBinding: policy } = schema;
  // Take the schedule lock before reading its run, in the same order as deletion.
  const { schedule } = await lockSchedule(tx, orgId, row.originId, 'share');
  const match = and(
    eq(r.orgId, orgId),
    eq(r.id, row.runId),
    eq(r.scheduleId, row.originId),
  );
  const [current] = await tx
    .select({ revision: r.revision, email: p.email })
    .from(r)
    .innerJoin(p, and(eq(p.orgId, orgId), eq(p.id, row.orgPersonId)))
    .innerJoin(person, eq(person.id, p.personId))
    .where(match)
    .for('share', { of: [person, p] });
  // Keep the login binding, assignments and subject stable from the canonical
  // permission lookup through the outbound send. Lock facts in a fixed order.
  await tx
    .select({ id: policy.id })
    .from(policy)
    .where(and(eq(policy.orgId, orgId), eq(policy.policy, 'login_access')))
    .for('share');
  for (const fact of [
    schema.roleAssignment,
    schema.groupMembership,
    schema.positionHolder,
    schema.sectionAssignment,
  ]) {
    await tx
      .select({ id: fact.id })
      .from(fact)
      .where(and(eq(fact.orgId, orgId), eq(fact.orgPersonId, row.orgPersonId)))
      .orderBy(fact.id)
      .for('share');
  }
  if (row.subjectType && row.subjectId) {
    const target = schema[row.subjectType];
    await tx
      .select({ id: target.id })
      .from(target)
      .where(and(eq(target.orgId, orgId), eq(target.id, row.subjectId)))
      .for('share');
  }
  const subject =
    row.subjectType && row.subjectId
      ? { type: row.subjectType, id: row.subjectId }
      : null;
  if (
    schedule?.active &&
    current?.revision === schedule.revision &&
    current.email &&
    current.email === row.email?.to[0]?.address &&
    (await ctx.job?.checkReportAccess?.(tx, schedule, subject, row.orgPersonId))
  )
    return true;
  await tx
    .update(r)
    .set({ excludedCount: sql`${r.excludedCount}+1` })
    .where(match);
  return false;
}
export const SendNotificationDeliveryInput = z.strictObject({
  deliveryId: z.uuid(),
});
export type SendNotificationDeliveryInput = z.infer<
  typeof SendNotificationDeliveryInput
>;
export const FailNotificationDeliveryInput =
  SendNotificationDeliveryInput.extend({
    errorKind: z.enum(DELIVERY_ERROR_KINDS),
    errorCode: z.enum(MAIL_ERROR_CODES).nullable(),
  });
export type FailNotificationDeliveryInput = z.infer<
  typeof FailNotificationDeliveryInput
>;

// Serialize duplicates before the SELECT. Otherwise a concurrent FOR UPDATE
// can assign a transaction ID before Postgres rechecks the status, making a
// no-op look like an eventless write to invariant 41.
async function lockQueued(tx: CommandTx, orgId: string, deliveryId: string) {
  const key =
    'notification_delivery:' +
    orgId.toLowerCase() +
    ':' +
    deliveryId.toLowerCase();
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  const [row] = await tx
    .select({
      origin: n.origin,
      originId: n.originId,
      runId: n.runId,
      orgPersonId: n.recipientOrgPersonId,
      subjectType: n.subjectType,
      subjectId: n.subjectId,
      email: n.email,
      category: n.category,
    })
    .from(d)
    .innerJoin(n, and(eq(n.orgId, orgId), eq(n.id, d.notificationId)))
    .where(
      and(
        eq(d.orgId, orgId),
        eq(d.id, deliveryId),
        eq(d.status, 'queued'),
        eq(d.channel, 'email'),
      ),
    )
    .for('update', { of: d });
  return row;
}

async function finish(
  tx: CommandTx,
  ctx: HandlerContext,
  deliveryId: string,
  outcome: Outcome,
) {
  const { status } = outcome;
  await tx
    .update(d)
    .set({
      status,
      // Rolled-back attempts leave no DB changes. Graphile counts them in the queue.
      attempts: ctx.job?.attempt ?? 1,
      updatedAt: ctx.now,
      ...(outcome.status === 'failed'
        ? { errorKind: outcome.errorKind, errorCode: outcome.errorCode }
        : outcome.status === 'sent'
          ? { ...outcome.send, sentAt: ctx.now }
          : { capturedMailId: outcome.capturedMailId }),
    })
    .where(and(eq(d.orgId, tenantOf(ctx)), eq(d.id, deliveryId)));
  await tx.emit({ type: 'notification_delivery.finished', deliveryId, status });
  return status;
}

// ADR-031 will meter actual outbound recipients here, in the sending transaction.
const recordOutboundEmail: (
  tx: CommandTx,
  orgId: string,
  count: number,
) => Promise<void> = () => Promise.resolve();

export async function sendNotificationDelivery(
  tx: CommandTx,
  ctx: HandlerContext,
  { deliveryId }: SendNotificationDeliveryInput,
) {
  const orgId = tenantOf(ctx);
  const row = await lockQueued(tx, orgId, deliveryId);
  if (!row) return 'skipped';
  // Hold the same lock as the evaluation gate so go-live cannot race this check.
  const { status } = await getOrgLifecycle(tx, { lock: 'share' });
  if (
    status === 'live' &&
    row.category !== 'account_security' &&
    !liveMailReadiness().ready
  )
    return finish(tx, ctx, deliveryId, {
      status: 'failed',
      errorKind: 'live_not_ready',
      errorCode: null,
    });
  // Keep both delivery locks and the lifecycle lock outside the savepoint.
  // A permanent failure must discard any capture without letting a waiting
  // duplicate see a queued row between the rollback and the failure update.
  await tx.execute(sql`savepoint notification_send`);
  const send = ctx.job?.sendNotification;
  const outcome: Awaited<ReturnType<NotificationSender>> =
    row.email && send
      ? await send(
          tx,
          {
            orgId,
            origin: row.origin,
            originId: row.originId,
            idempotencyKey: deliveryId,
            replay: null,
          },
          row.email,
          row.origin === 'report'
            ? () => verifyReport(tx, ctx, row)
            : undefined,
        )
      : { status: 'failed', errorKind: 'gate_error', errorCode: null };
  if (outcome.status === 'failed') {
    if (outcome.errorKind === 'provider_retryable')
      throw new DeliveryFailure(outcome);
    await tx.execute(sql`rollback to savepoint notification_send`);
  }
  await tx.execute(sql`release savepoint notification_send`);
  // An exclusion precedes all mail effects. Commit its administrator warning
  // and terminal delivery status together with the original command timestamp.
  if (outcome.status === 'excluded')
    return finish(tx, ctx, deliveryId, {
      status: 'failed',
      errorKind: 'gate_error',
      errorCode: null,
    });
  if (outcome.status === 'sent') await recordOutboundEmail(tx, orgId, 1);
  await finish(tx, ctx, deliveryId, outcome);
  return outcome.status === 'failed' ? outcome : outcome.status;
}

export async function failNotificationDelivery(
  tx: CommandTx,
  ctx: HandlerContext,
  { deliveryId, errorKind, errorCode }: FailNotificationDeliveryInput,
) {
  if (!(await lockQueued(tx, tenantOf(ctx), deliveryId))) return 'skipped';
  return finish(tx, ctx, deliveryId, {
    status: 'failed',
    errorKind,
    errorCode,
  });
}

export const sendNotificationDeliveryCommand = defineCommand({
  type: 'notification_delivery.send',
  scope: 'org',
  system,
  authorize,
  input: SendNotificationDeliveryInput,
  handler: sendNotificationDelivery,
});
export const failNotificationDeliveryCommand = defineCommand({
  type: 'notification_delivery.fail',
  scope: 'org',
  system,
  authorize,
  input: FailNotificationDeliveryInput,
  handler: failNotificationDelivery,
});

export const deliverEmailHandler = defineTaskHandler(
  deliverEmailTask,
  async ({ deliveryId }, job) => {
    const fields = { orgId: job.orgId, deliveryId };
    const warn = ({ errorKind, errorCode }: DeliveryFailure['outcome']) => {
      job.log.warn(
        { ...fields, errorCode: errorCode ?? errorKind },
        'notification delivery failed',
      );
    };
    try {
      const result = await job.run(sendNotificationDeliveryCommand, {
        deliveryId,
      });
      if (typeof result === 'string')
        job.log.info(
          { ...fields, status: result },
          'notification delivery attempted',
        );
      else warn(result);
    } catch (error) {
      if (!(error instanceof DeliveryFailure)) throw error;
      warn(error.outcome);
      const { errorKind, errorCode } = error.outcome;
      if (job.attempt < job.maxAttempts) throw error;
      await job.run(failNotificationDeliveryCommand, {
        deliveryId,
        errorKind,
        errorCode,
      });
    }
  },
);
