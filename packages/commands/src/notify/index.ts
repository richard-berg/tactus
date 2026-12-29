import {
  createMessageTemplateCommand,
  updateMessageTemplateCommand,
  deleteMessageTemplateCommand,
} from './message-template.ts';
import {
  sendNotificationDeliveryCommand,
  failNotificationDeliveryCommand,
} from './delivery.ts';
export * from './message-template.ts';
export * from './delivery.ts';

export const notifyCommands = [
  sendNotificationDeliveryCommand,
  failNotificationDeliveryCommand,
  createMessageTemplateCommand,
  updateMessageTemplateCommand,
  deleteMessageTemplateCommand,
] as const;
