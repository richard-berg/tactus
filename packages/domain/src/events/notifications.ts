import { z } from 'zod';
import { NOTIFICATION_ORIGINS, TEMPLATE_KINDS } from '../notifications.ts';
import { defineEvent } from './define.ts';

export const messageTemplateCreated = defineEvent('message_template.created', {
  templateId: z.uuid(),
  kind: z.enum(TEMPLATE_KINDS),
});
export const messageTemplateChanged = defineEvent('message_template.changed', {
  templateId: z.uuid(),
});
export const messageTemplateDeleted = defineEvent('message_template.deleted', {
  templateId: z.uuid(),
});
export const notificationsCommitted = defineEvent('notifications.committed', {
  origin: z.enum(NOTIFICATION_ORIGINS),
  originId: z.uuid(),
  runId: z.uuid(),
  notificationCount: z.int().nonnegative(),
  deliveryCount: z.int().nonnegative(),
});
export const notificationDeliveryFinished = defineEvent(
  'notification_delivery.finished',
  {
    deliveryId: z.uuid(),
    status: z.enum(['sent', 'captured', 'failed']),
  },
);
export const notificationEvents = [
  notificationsCommitted,
  notificationDeliveryFinished,
  messageTemplateCreated,
  messageTemplateChanged,
  messageTemplateDeleted,
] as const;
