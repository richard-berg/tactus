import { z } from 'zod';
import type { CapturedMailOrigin } from './evaluation.ts';
import { defineTask } from './tasks.ts';

export const TEMPLATE_KINDS = [
  'event_relative',
  'production_start_relative',
  'recurring',
] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export const NOTIFICATION_CATEGORIES = [
  'schedule_changes',
  'reminders',
  'mentions_comments',
  'bulletins',
  'tasks',
  'admin_reports',
  'account_security',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export const URGENCIES = ['urgent', 'normal', 'low'] as const;
export type Urgency = (typeof URGENCIES)[number];
export const CHANNELS = ['push', 'email', 'digest'] as const;
export type Channel = (typeof CHANNELS)[number];
export const DELIVERY_STATUSES = [
  'queued',
  'held',
  'sent',
  'captured',
  'bounced',
  'failed',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export const NOTIFICATION_ORIGINS = [
  'report',
  'reminder',
] as const satisfies readonly CapturedMailOrigin[];
export type NotificationOrigin = (typeof NOTIFICATION_ORIGINS)[number];
export const NOTIFICATION_SUBJECTS = ['event', 'production'] as const;
export type NotificationSubject = (typeof NOTIFICATION_SUBJECTS)[number];
export const DELIVERY_ERROR_KINDS = [
  'provider_retryable',
  'provider_rejected',
  'gate_error',
  'live_not_ready',
] as const;
export type DeliveryErrorKind = (typeof DELIVERY_ERROR_KINDS)[number];

// PostgreSQL char_length counts Unicode code points, including supplementary characters.
const inboxText = (limit: number) =>
  z.string().refine((value) => Array.from(value).length <= limit);

export const NotificationInbox = z.strictObject({
  title: inboxText(200),
  summary: inboxText(500),
});
export type NotificationInbox = z.infer<typeof NotificationInbox>;
export const deliverEmailTask = defineTask('notify.deliver_email', {
  deliveryId: z.uuid(),
});
