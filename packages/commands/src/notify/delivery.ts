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
) => Promise<
  | { status: 'sent'; send: SendResult }
  | { status: 'captured'; capturedMailId: string }
  | {
      status: 'failed';
      errorKind: Exclude<DeliveryErrorKind, 'live_not_ready'>;
      errorCode: MailErrorCode | null;
    }
>;

type Outcome =
  | Awaited<ReturnType<NotificationSender>>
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
  if (!row.email || !ctx.job?.sendNotification)
    throw new DeliveryFailure({
      status: 'failed',
      errorKind: 'gate_error',
      errorCode: null,
    });
  const outcome = await ctx.job.sendNotification(
    tx,
    {
      orgId,
      origin: row.origin,
      originId: row.originId,
      idempotencyKey: deliveryId,
      replay: null,
    },
    row.email,
  );
  // Always roll back the send transaction, including any capture, on error.
  if (outcome.status === 'failed') throw new DeliveryFailure(outcome);
  if (outcome.status === 'sent') await recordOutboundEmail(tx, orgId, 1);
  return finish(tx, ctx, deliveryId, outcome);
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
    try {
      const status = await job.run(sendNotificationDeliveryCommand, {
        deliveryId,
      });
      job.log.info({ ...fields, status }, 'notification delivery attempted');
    } catch (error) {
      if (!(error instanceof DeliveryFailure)) throw error;
      const { errorKind, errorCode } = error.outcome;
      job.log.warn(
        { ...fields, errorCode: errorCode ?? errorKind },
        'notification delivery failed',
      );
      if (errorKind === 'provider_retryable' && job.attempt < job.maxAttempts)
        throw error;
      await job.run(failNotificationDeliveryCommand, {
        deliveryId,
        errorKind,
        errorCode,
      });
    }
  },
);
