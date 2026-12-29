import { parseAudienceExpression, prodRefSchema } from './audience/index.ts';
import { WeeklyCadence } from './scheduling.ts';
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

// PostgreSQL text cannot contain NUL. Keep command and HTTP validation identical.
const sourceText = z.string().refine((value) => !value.includes('\u0000'));
export const MessageTemplateInput = z.strictObject({
  name: sourceText.min(1).max(120),
  kind: z.enum(TEMPLATE_KINDS),
  subject: sourceText.min(1).max(500),
  body: sourceText,
});
export type MessageTemplateInput = z.infer<typeof MessageTemplateInput>;
export const MessageTemplate = MessageTemplateInput.extend({
  id: z.uuid(),
  catalogVersion: z.int().positive(),
  updatedAt: z.iso.datetime(),
});
export type MessageTemplate = z.infer<typeof MessageTemplate>;

export const TemplateIssueCode = z.enum([
  'syntax',
  'unknown_field',
  'dynamic_access',
  'forbidden_tag',
  'unknown_filter',
  'too_large',
  'catalog_version',
]);
export type TemplateIssueCode = z.infer<typeof TemplateIssueCode>;
export const TemplateIssue = z.strictObject({
  part: z.enum(['subject', 'body']),
  code: TemplateIssueCode,
  line: z.int().positive(),
  column: z.int().positive(),
  path: z.string().optional(),
});
export type TemplateIssue = z.infer<typeof TemplateIssue>;

export const PreviewMessageTemplateInput = z.strictObject({
  template: z.union([
    MessageTemplateInput.omit({ name: true }),
    z.strictObject({ id: z.uuid() }),
  ]),
  orgPersonId: z.uuid(),
  subject: z
    .strictObject({ type: z.enum(NOTIFICATION_SUBJECTS), id: z.uuid() })
    .optional(),
  contextProductionId: z.uuid().optional(),
});
export type PreviewMessageTemplateInput = z.infer<
  typeof PreviewMessageTemplateInput
>;
export const RenderedPreview = z.strictObject({
  subject: z.string(),
  text: z.string(),
  html: z.string(),
});
export type RenderedPreview = z.infer<typeof RenderedPreview>;
export const TemplateTestOutcome = z.enum(['sent', 'captured']);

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

export const TRIGGER_KINDS = [
  'event_relative',
  'production_start_relative',
  'recurring',
] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
export const REMINDER_OUTCOMES = ['sent', 'nothing_to_send', 'failed'] as const;
export type ReminderOutcome = (typeof REMINDER_OUTCOMES)[number];
export const ReminderCategory = z
  .enum(NOTIFICATION_CATEGORIES)
  .exclude(['account_security']);
export const ReminderUrgency = z.enum(['normal', 'low']);
export const ReminderEventTypeIds = z.array(z.uuid()).min(1).max(20).nullable();
export const ProductionOffsetMinutes = z.int().min(-259_200).max(43_200);
export const ReminderTrigger = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('event_relative'),
    offsetMinutes: z.int().min(-43_200).max(43_200),
    eventTypeIds: ReminderEventTypeIds,
  }),
  z.strictObject({
    kind: z.literal('production_start_relative'),
    offsetMinutes: ProductionOffsetMinutes,
    ensembleId: z.uuid().nullable(),
  }),
  z.strictObject({
    kind: z.literal('recurring'),
    cadence: WeeklyCadence,
    contextEventTypeIds: ReminderEventTypeIds.default(null),
    contextProduction: prodRefSchema
      .refine((ref) => ref.kind !== 'subject' && ref.kind !== 'subjectPrevious')
      .nullable(),
  }),
]);
export type ReminderTrigger = z.infer<typeof ReminderTrigger>;
export const ReminderRuleInput = z.strictObject({
  name: sourceText.min(1).max(120),
  trigger: ReminderTrigger,
  // Bound recursive parsing before invoking Zod on the expression tree.
  audience: z.record(z.string(), z.unknown()).transform((raw, ctx) => {
    const result = parseAudienceExpression(raw);
    if (result.ok) return result.value;
    for (const { path, code } of result.issues)
      ctx.addIssue({ code: 'custom', path, message: code });
    return z.NEVER;
  }),
  templateId: z.uuid(),
  category: ReminderCategory.default('reminders'),
  urgency: ReminderUrgency.default('normal'),
  replyToPositionId: z.uuid().nullable().default(null),
  capCount: z.int().min(1).max(10).default(1),
  capDays: z.int().min(1).max(365).default(1),
  active: z.boolean().default(true),
});
export type ReminderRuleInput = z.infer<typeof ReminderRuleInput>;
