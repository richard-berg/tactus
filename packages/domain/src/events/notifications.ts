import { z } from 'zod';
import { TEMPLATE_KINDS } from '../notifications.ts';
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
export const notificationEvents = [
  messageTemplateCreated,
  messageTemplateChanged,
  messageTemplateDeleted,
] as const;
