import { z } from 'zod';
import { REMINDER_PRESET_KEYS } from '../reminders/presets.ts';
import { REPORT_OUTCOMES } from '../scheduling.ts';
import { directoryText } from './payload.ts';
import {
  REMINDER_OUTCOMES,
  NOTIFICATION_ORIGINS,
  TEMPLATE_KINDS,
  TemplateTestOutcome,
} from '../notifications.ts';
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
export const messageTemplateTestSent = defineEvent(
  'message_template.test_sent',
  {
    templateId: z.uuid().nullable(),
    outcome: TemplateTestOutcome,
  },
);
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
const scheduleId = z.uuid();
export const reportScheduleCreated = defineEvent('report_schedule.created', {
  scheduleId,
  kind: directoryText(),
});
export const reportScheduleChanged = defineEvent('report_schedule.changed', {
  scheduleId,
});
export const reportScheduleDeleted = defineEvent('report_schedule.deleted', {
  scheduleId,
});
export const reportScheduleSkipped = defineEvent('report_schedule.skipped', {
  scheduleId,
  skipped: z.int().positive(),
});
export const reportRunCompleted = defineEvent('report_run.completed', {
  scheduleId,
  runId: z.uuid(),
  firesAt: z.iso.datetime(),
  outcome: z.enum(REPORT_OUTCOMES),
  recipientCount: z.int().nonnegative(),
});
const ruleId = z.uuid();
export const reminderRuleCreated = defineEvent('reminder_rule.created', {
  ruleId,
});
export const reminderRuleChanged = defineEvent('reminder_rule.changed', {
  ruleId,
});
export const reminderRuleDeleted = defineEvent('reminder_rule.deleted', {
  ruleId,
});
export const reminderRuleSkipped = defineEvent('reminder_rule.skipped', {
  ruleId,
  skipped: z.int().positive(),
});
export const reminderRunCompleted = defineEvent('reminder_run.completed', {
  ruleId,
  runId: z.uuid(),
  outcome: z.enum(REMINDER_OUTCOMES),
  recipientCount: z.int().nonnegative(),
});
export const reminderPresetInstalled = defineEvent(
  'reminder_preset.installed',
  {
    preset: z.enum(REMINDER_PRESET_KEYS),
    ruleId,
    templateId: z.uuid(),
  },
);
export const notificationEvents = [
  reminderPresetInstalled,
  reminderRuleCreated,
  reminderRuleChanged,
  reminderRuleDeleted,
  reminderRuleSkipped,
  reminderRunCompleted,
  notificationsCommitted,
  notificationDeliveryFinished,
  reportScheduleCreated,
  reportScheduleChanged,
  reportScheduleDeleted,
  reportScheduleSkipped,
  reportRunCompleted,
  messageTemplateCreated,
  messageTemplateChanged,
  messageTemplateDeleted,
  messageTemplateTestSent,
] as const;
