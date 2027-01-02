import type { Clock } from '@tactus/clock';
import { schema, uuidv7, type DbExecutor } from '@tactus/db';
import {
  deliverEmailTask,
  normalizeAddress,
  NotificationInbox,
  type DomainEvent,
  type NotificationOrigin,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { checkedNotificationMail } from './mail.ts';
import {
  channelsFor,
  type NotificationMailLookup,
  type PlannedEmail,
} from './plan.ts';

interface Run {
  origin: NotificationOrigin;
  originId: string;
  runId: string;
}

// The subset of a CommandTx required here. The commands package depends on notify.
interface CommitTx extends Pick<DbExecutor, 'insert'> {
  emit(event: DomainEvent): Promise<void>;
  enqueue(
    task: typeof deliverEmailTask,
    payload: { deliveryId: string },
    options: { jobKey: string; maxAttempts: number },
  ): Promise<void>;
}

function validate(orgId: string, run: Run, plan: PlannedEmail): PlannedEmail {
  const inbox = NotificationInbox.safeParse(plan.inbox);
  if (
    plan.origin !== run.origin ||
    plan.originId !== run.originId ||
    !inbox.success
  )
    throw new AppError('Invalid notification plan');
  return {
    ...plan,
    inbox: inbox.data,
    mail:
      plan.mail === null
        ? null
        : checkedNotificationMail(orgId, plan.category, plan.mail),
  };
}

export async function commitPlannedEmails(
  tx: CommitTx,
  ctx: { orgId: string | null; clock: Clock; wallClock?: Clock },
  run: Run,
  planned: readonly PlannedEmail[],
  lookup?: NotificationMailLookup,
): Promise<{ notificationIds: string[]; deliveryIds: string[] }> {
  const { orgId } = ctx;
  if (!orgId) throw new AppError('Missing notification tenant');
  // runCommand freezes its wall clock and rejects time travel before calling handlers.
  const clock = ctx.wallClock ?? ctx.clock;
  const now = clock.now();
  const notificationIds: string[] = [];
  const deliveryIds: string[] = [];
  const { notification: n, notificationDelivery: d } = schema;
  // Keep parsed snapshots of both JSON columns before the first write or await.
  const items = planned.map((plan) => {
    const item = validate(orgId, run, plan);
    const address = item.mail?.to[0]?.address;
    if (
      address &&
      !channelsFor(
        item,
        item.category,
        lookup === undefined ? undefined : { orgId, address, lookup },
      ).includes('email')
    )
      return { ...item, mail: null };
    return item;
  });
  items.sort((a, b) => a.orgPersonId.localeCompare(b.orgPersonId));
  for (const item of items) {
    const { orgPersonId, category, urgency, subjectRef, inbox, mail } = item;
    const [row] = await tx
      .insert(n)
      .values({
        orgId,
        id: uuidv7(clock),
        recipientOrgPersonId: orgPersonId,
        category,
        urgency,
        origin: run.origin,
        originId: run.originId,
        runId: run.runId,
        subjectType: subjectRef?.type ?? null,
        subjectId: subjectRef?.id ?? null,
        payload: inbox,
        email: mail,
        createdAt: now,
      })
      .onConflictDoNothing({
        target: [n.orgId, n.runId, n.recipientOrgPersonId],
      })
      .returning({ id: n.id });
    if (!row) continue;
    notificationIds.push(row.id);
    const recipient = mail?.to[0];
    if (!recipient) continue;
    const deliveryId = uuidv7(clock);
    await tx.insert(d).values({
      orgId,
      id: deliveryId,
      notificationId: row.id,
      channel: 'email',
      status: 'queued',
      toAddress: normalizeAddress(recipient.address),
      updatedAt: now,
    });
    await tx.enqueue(
      deliverEmailTask,
      { deliveryId },
      { jobKey: 'deliver:' + deliveryId, maxAttempts: 5 },
    );
    deliveryIds.push(deliveryId);
  }
  await tx.emit({
    type: 'notifications.committed',
    origin: run.origin,
    originId: run.originId,
    runId: run.runId,
    notificationCount: notificationIds.length,
    deliveryCount: deliveryIds.length,
  });
  return { notificationIds, deliveryIds };
}
