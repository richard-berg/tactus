import {
  NotificationInbox,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_ORIGINS,
  NOTIFICATION_SUBJECTS,
  URGENCIES,
  ReminderCategory,
  ReminderUrgency,
} from '@tactus/domain';
import { z } from 'zod';
const address = z.strictObject({ address: z.string() });
export const plannedEmail = z.strictObject({
  orgPersonId: z.uuid(),
  origin: z.enum(NOTIFICATION_ORIGINS),
  originId: z.uuid(),
  category: z.enum(NOTIFICATION_CATEGORIES),
  urgency: z.enum(URGENCIES),
  inbox: NotificationInbox,
  subjectRef: z
    .strictObject({ type: z.enum(NOTIFICATION_SUBJECTS), id: z.uuid() })
    .nullable(),
  mail: z
    .strictObject({
      origin: z.strictObject({ kind: z.literal('org'), orgId: z.uuid() }),
      stream: z.literal('transactional'),
      from: address.extend({ name: z.string() }),
      replyTo: z.array(address).max(5),
      to: z.array(address).length(1),
      subject: z.string(),
      text: z.string(),
      html: z.string(),
      headers: z.strictObject({
        'Auto-Submitted': z.literal('auto-generated'),
      }),
      tags: z.strictObject({ category: z.enum(NOTIFICATION_CATEGORIES) }),
    })
    .nullable(),
});

const mail = plannedEmail.shape.mail.unwrap();
const reports = z.literal('admin_reports');
export const reportEmail = plannedEmail.extend({
  origin: z.literal('report'),
  category: reports,
  mail: mail.extend({ tags: z.strictObject({ category: reports }) }).nullable(),
});
export const reminderEmail = plannedEmail.extend({
  origin: z.literal('reminder'),
  category: ReminderCategory,
  urgency: ReminderUrgency,
  mail: mail
    .extend({ tags: z.strictObject({ category: ReminderCategory }) })
    .nullable(),
});
