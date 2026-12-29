import type {
  WeeklyCadence,
  AudienceExpression,
  ReminderRuleInput,
  ReminderTrigger,
  TriggerKind,
  ReminderOutcome,
  ReportRecipient,
  ReportOutcome,
  ReportErrorKind,
  Channel,
  DeliveryErrorKind,
  DeliveryStatus,
  MailErrorCode,
  NotificationCategory,
  NotificationInbox,
  NotificationOrigin,
  NotificationSubject,
  OutboundMail,
  TemplateKind,
  Urgency,
} from '@tactus/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant } from '../temporal.ts';

import { capturedMail } from './evaluation.ts';
import { orgPerson } from './people.ts';
import { position } from './taxonomy.ts';

// Only org-authored Markdown templates. Recipient data is applied at render time.
export const messageTemplate = tenantTable(
  'message_template',
  {
    name: dataClass('directory', text('name').notNull()),
    kind: dataClass('directory', text('kind').$type<TemplateKind>().notNull()),
    catalogVersion: dataClass(
      'directory',
      integer('catalog_version').notNull(),
    ),
    subject: dataClass('directory', text('subject').notNull()),
    body: dataClass('directory', text('body').notNull()),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'message_template_name_idx').on(t.name),
    // Mirrors TEMPLATE_KINDS.
    check(
      'message_template_kind_check',
      sql`${t.kind} in ('event_relative', 'production_start_relative', 'recurring')`,
    ),
    check(
      'message_template_name_check',
      sql`char_length(${t.name}) between 1 and 120`,
    ),
    check(
      'message_template_subject_check',
      sql`char_length(${t.subject}) between 1 and 500`,
    ),
    check('message_template_body_check', sql`char_length(${t.body}) <= 20000`),
    check('message_template_version_check', sql`${t.catalogVersion} > 0`),
  ],
);

// CHECK literals mirror @tactus/domain. See test-db/src/notifications.test.ts.
export const notification = tenantTable(
  'notification',
  {
    recipientOrgPersonId: dataClass(
      'directory',
      uuid('recipient_org_person_id').notNull(),
    ),
    category: dataClass(
      'directory',
      text('category').$type<NotificationCategory>().notNull(),
    ),
    urgency: dataClass('directory', text('urgency').$type<Urgency>().notNull()),
    origin: dataClass(
      'directory',
      text('origin').$type<NotificationOrigin>().notNull(),
    ),
    originId: dataClass('directory', uuid('origin_id').notNull()),
    runId: dataClass('directory', uuid('run_id').notNull()),
    subjectType: dataClass(
      'directory',
      text('subject_type').$type<NotificationSubject>(),
    ),
    subjectId: dataClass('directory', uuid('subject_id')),
    payload: dataClass(
      'personal',
      jsonb('payload').$type<NotificationInbox>().notNull(),
    ),
    email: dataClass('personal', jsonb('email').$type<OutboundMail>()),
    createdAt: dataClass('directory', instant('created_at').notNull()),
    readAt: dataClass('directory', instant('read_at')),
    doneAt: dataClass('directory', instant('done_at')),
    archivedAt: dataClass('directory', instant('archived_at')),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.recipientOrgPersonId],
      foreignTable: orgPerson,
    }),
    tenantUniqueIndex(t, 'notification_run_recipient_uq').on(
      t.runId,
      t.recipientOrgPersonId,
    ),
    tenantIndex(t, 'notification_cap_idx').on(
      t.originId,
      t.recipientOrgPersonId,
      t.createdAt,
    ),
    // NOTIFICATION_CATEGORIES, URGENCIES, NOTIFICATION_ORIGINS, NOTIFICATION_SUBJECTS.
    check(
      'notification_category_check',
      sql`${t.category} in ('schedule_changes', 'reminders', 'mentions_comments', 'bulletins', 'tasks', 'admin_reports', 'account_security')`,
    ),
    check(
      'notification_urgency_check',
      sql`${t.urgency} in ('urgent', 'normal', 'low')`,
    ),
    check(
      'notification_origin_check',
      sql`${t.origin} in ('report', 'reminder')`,
    ),
    check(
      'notification_subject_type_check',
      sql`${t.subjectType} in ('event','production')`,
    ),
    check(
      'notification_subject_check',
      sql`(${t.subjectType} is null) = (${t.subjectId} is null)`,
    ),
    check(
      'notification_payload_check',
      sql`jsonb_typeof(${t.payload}) = 'object'
      and ${t.payload} ?& array['title','summary']
      and ${t.payload} - 'title' - 'summary' = '{}'::jsonb
      and jsonb_typeof(${t.payload}->'title') = 'string'
      and jsonb_typeof(${t.payload}->'summary') = 'string'
      and char_length(${t.payload}->>'title') <= 200
      and char_length(${t.payload}->>'summary') <= 500`,
    ),
  ],
);

export const notificationDelivery = tenantTable(
  'notification_delivery',
  {
    notificationId: dataClass('directory', uuid('notification_id').notNull()),
    channel: dataClass('directory', text('channel').$type<Channel>().notNull()),
    status: dataClass(
      'directory',
      text('status').$type<DeliveryStatus>().notNull(),
    ),
    toAddress: dataClass('personal', text('to_address')),
    attempts: dataClass('directory', integer('attempts').notNull().default(0)),
    errorKind: dataClass(
      'directory',
      text('error_kind').$type<DeliveryErrorKind>(),
    ),
    errorCode: dataClass(
      'directory',
      text('error_code').$type<MailErrorCode>(),
    ),
    providerMessageId: dataClass('directory', text('provider_message_id')),
    messageId: dataClass('directory', text('message_id')),
    capturedMailId: dataClass('directory', uuid('captured_mail_id')),
    sentAt: dataClass('directory', instant('sent_at')),
    openedAt: dataClass('directory', instant('opened_at')),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.notificationId],
      foreignTable: notification,
    }),
    tenantForeignKey(t, {
      columns: [t.capturedMailId],
      foreignTable: capturedMail,
    }),
    tenantUniqueIndex(t, 'notification_delivery_channel_uq').on(
      t.notificationId,
      t.channel,
    ),
    // CHANNELS, DELIVERY_STATUSES, DELIVERY_ERROR_KINDS, MAIL_ERROR_CODES.
    check(
      'notification_delivery_channel_check',
      sql`${t.channel} in ('push','email','digest')`,
    ),
    check(
      'notification_delivery_status_check',
      sql`${t.status} in ('queued','held','sent','captured','bounced','failed')`,
    ),
    check(
      'notification_delivery_error_kind_check',
      sql`${t.errorKind} in ('provider_retryable','provider_rejected','gate_error','live_not_ready')`,
    ),
    check(
      'notification_delivery_error_code_check',
      sql`${t.errorCode} in ('invalid_message','rejected','throttled','unavailable','auth_failed','config')`,
    ),
    check('notification_delivery_attempts_check', sql`${t.attempts} >= 0`),
  ],
);

// A revision binds a plan (including queued mail) to the exact access policy and
// parameters it was created with. Edits cannot silently retarget that plan.
export const reportSchedule = tenantTable(
  'report_schedule',
  {
    name: dataClass('directory', text('name').notNull()),
    kind: dataClass('directory', text('kind').notNull()),
    cadence: dataClass(
      'directory',
      jsonb('cadence').$type<WeeklyCadence>().notNull(),
    ),
    recipients: dataClass(
      'directory',
      jsonb('recipients').$type<ReportRecipient[]>().notNull(),
    ),
    replyToPositionId: dataClass('directory', uuid('reply_to_position_id')),
    parameters: dataClass(
      'directory',
      jsonb('parameters').$type<Record<string, unknown>>().notNull(),
    ),
    active: dataClass('directory', boolean('active').notNull().default(true)),
    revision: dataClass('directory', uuid('revision').notNull()),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
    skippedThrough: dataClass('directory', instant('skipped_through')),
  },
  (t) => [
    tenantUniqueIndex(t, 'report_schedule_name_uq').on(t.name),
    tenantForeignKey(t, {
      columns: [t.replyToPositionId],
      foreignTable: position,
    }),
    check(
      'report_schedule_name_check',
      sql`char_length(${t.name}) between 1 and 120`,
    ),
    check(
      'report_schedule_recipients_check',
      sql`jsonb_array_length(${t.recipients}) between 1 and 10`,
    ),
  ],
);

export const reportRun = tenantTable(
  'report_run',
  {
    scheduleId: dataClass('directory', uuid('schedule_id').notNull()),
    revision: dataClass('directory', uuid('revision').notNull()),
    firesAt: dataClass('directory', instant('fires_at').notNull()),
    outcome: dataClass(
      'directory',
      text('outcome').$type<ReportOutcome>().notNull(),
    ),
    recipientCount: dataClass(
      'directory',
      integer('recipient_count').notNull(),
    ),
    excludedCount: dataClass(
      'directory',
      integer('excluded_count').notNull().default(0),
    ),
    errorKind: dataClass(
      'directory',
      text('error_kind').$type<ReportErrorKind>(),
    ),
    committedAt: dataClass('directory', instant('committed_at').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.scheduleId],
      foreignTable: reportSchedule,
    }),
    tenantUniqueIndex(t, 'report_run_uq').on(t.scheduleId, t.firesAt),
    // REPORT_OUTCOMES and REPORT_ERROR_KINDS.
    check(
      'report_run_outcome_check',
      sql`${t.outcome} in ('sent','nothing_to_send','failed')`,
    ),
    check(
      'report_run_error_kind_check',
      sql`${t.errorKind} in ('plan_error','invalid_parameters','unknown_kind')`,
    ),
    check(
      'report_run_error_check',
      sql`(${t.outcome}='failed') = (${t.errorKind} is not null)`,
    ),
    check(
      'report_run_count_check',
      sql`${t.recipientCount} >= 0 and ${t.excludedCount} >= 0`,
    ),
  ],
);

export const reminderRule = tenantTable(
  'reminder_rule',
  {
    name: dataClass('directory', text('name').notNull()),
    triggerKind: dataClass(
      'directory',
      text('trigger_kind').$type<TriggerKind>().notNull(),
    ),
    trigger: dataClass(
      'directory',
      jsonb('trigger').$type<ReminderTrigger>().notNull(),
    ),
    audience: dataClass(
      'directory',
      jsonb('audience').$type<AudienceExpression>().notNull(),
    ),
    templateId: dataClass('directory', uuid('template_id').notNull()),
    category: dataClass(
      'directory',
      text('category').$type<ReminderRuleInput['category']>().notNull(),
    ),
    urgency: dataClass(
      'directory',
      text('urgency').$type<ReminderRuleInput['urgency']>().notNull(),
    ),
    replyToPositionId: dataClass('directory', uuid('reply_to_position_id')),
    capCount: dataClass('directory', integer('cap_count').notNull()),
    capDays: dataClass('directory', integer('cap_days').notNull()),
    active: dataClass('directory', boolean('active').notNull()),
    revision: dataClass('directory', uuid('revision').notNull()),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
    skippedThrough: dataClass('directory', instant('skipped_through')),
  },
  (t) => [
    tenantUniqueIndex(t, 'reminder_rule_name_uq').on(t.name),
    tenantForeignKey(t, {
      columns: [t.templateId],
      foreignTable: messageTemplate,
    }),
    tenantForeignKey(t, {
      columns: [t.replyToPositionId],
      foreignTable: position,
    }),
    check(
      'reminder_rule_name_check',
      sql`char_length(${t.name}) between 1 and 120`,
    ),
    // TRIGGER_KINDS, ReminderCategory, ReminderUrgency.
    check(
      'reminder_rule_trigger_kind_check',
      sql`${t.triggerKind} in ('event_relative','production_start_relative','recurring')`,
    ),
    check(
      'reminder_rule_trigger_check',
      sql`${t.triggerKind} is not distinct from (${t.trigger}->>'kind')`,
    ),
    check(
      'reminder_rule_category_check',
      sql`${t.category} in ('schedule_changes','reminders','mentions_comments','bulletins','tasks','admin_reports')`,
    ),
    check('reminder_rule_urgency_check', sql`${t.urgency} in ('normal','low')`),
    check(
      'reminder_rule_cap_check',
      sql`${t.capCount} between 1 and 10 and ${t.capDays} between 1 and 365`,
    ),
  ],
);

export const reminderRun = tenantTable(
  'reminder_run',
  {
    ruleId: dataClass('directory', uuid('rule_id').notNull()),
    occurrenceKey: dataClass('directory', text('occurrence_key').notNull()),
    firesAt: dataClass('directory', instant('fires_at').notNull()),
    subjectType: dataClass(
      'directory',
      text('subject_type').$type<NotificationSubject>(),
    ),
    subjectId: dataClass('directory', uuid('subject_id')),
    outcome: dataClass(
      'directory',
      text('outcome').$type<ReminderOutcome>().notNull(),
    ),
    recipientCount: dataClass(
      'directory',
      integer('recipient_count').notNull(),
    ),
    suppressedLeave: dataClass(
      'directory',
      integer('suppressed_leave').notNull(),
    ),
    suppressedCap: dataClass('directory', integer('suppressed_cap').notNull()),
    suppressedEmpty: dataClass(
      'directory',
      integer('suppressed_empty').notNull().default(0),
    ),
    noAddress: dataClass('directory', integer('no_address').notNull()),
    errorKind: dataClass('directory', text('error_kind').$type<'plan_error'>()),
    committedAt: dataClass('directory', instant('committed_at').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.ruleId], foreignTable: reminderRule }),
    tenantUniqueIndex(t, 'reminder_run_uq').on(t.ruleId, t.occurrenceKey),
    tenantIndex(t, 'reminder_run_time_idx').on(t.ruleId, t.firesAt, t.id),
    // NOTIFICATION_SUBJECTS and REMINDER_OUTCOMES.
    check(
      'reminder_run_subject_type_check',
      sql`${t.subjectType} in ('event','production')`,
    ),
    check(
      'reminder_run_subject_check',
      sql`(${t.subjectType} is null) = (${t.subjectId} is null)`,
    ),
    check(
      'reminder_run_outcome_check',
      sql`${t.outcome} in ('sent','nothing_to_send','failed')`,
    ),
    check(
      'reminder_run_error_check',
      sql`(${t.outcome} = 'failed') = (${t.errorKind} is not null) and ${t.errorKind} = 'plan_error' or (${t.outcome} <> 'failed' and ${t.errorKind} is null)`,
    ),
    check(
      'reminder_run_counts_check',
      sql`${t.recipientCount} >= 0 and ${t.noAddress} between 0 and ${t.recipientCount} and ${t.suppressedLeave} >= 0 and ${t.suppressedCap} >= 0 and ${t.suppressedEmpty} >= 0`,
    ),
  ],
);

// Relative triggers can acquire new subjects before any previous skip.
// Keep each missed fire distinct from a run, including after a reschedule.
export const reminderSkip = tenantTable(
  'reminder_skip',
  {
    ruleId: dataClass('directory', uuid('rule_id').notNull()),
    occurrenceKey: dataClass('directory', text('occurrence_key').notNull()),
    firesAt: dataClass('directory', instant('fires_at').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.ruleId], foreignTable: reminderRule }),
    tenantUniqueIndex(t, 'reminder_skip_uq').on(
      t.ruleId,
      t.occurrenceKey,
      t.firesAt,
    ),
  ],
);
