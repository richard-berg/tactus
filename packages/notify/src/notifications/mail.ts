import {
  OutboundMailSchema,
  type NotificationCategory,
  type OutboundMail,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';

/** Validate the complete message, including nested addresses, before planning or storing it. */
export function checkedNotificationMail(
  orgId: string,
  category: NotificationCategory,
  input: OutboundMail,
): OutboundMail {
  const result = OutboundMailSchema.safeParse(input);
  // Zod diagnostics can include personal values or the names of unexpected fields.
  if (!result.success) throw new AppError('Invalid notification plan');
  const mail = result.data;
  if (
    mail.origin.kind !== 'org' ||
    mail.origin.orgId !== orgId ||
    mail.to.length !== 1 ||
    mail.cc !== undefined ||
    mail.bcc !== undefined ||
    mail.tags?.['category'] !== category ||
    mail.headers?.['Auto-Submitted'] !== 'auto-generated'
  )
    throw new AppError('Invalid notification plan');
  return mail;
}
