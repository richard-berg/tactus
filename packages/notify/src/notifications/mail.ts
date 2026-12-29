import {
  OutboundMailSchema,
  type NotificationCategory,
  type OutboundMail,
  type TemplateIssue,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';

/** Only failures in the rendered subject or body can be reported to a template author. */
export class NotificationContentError extends AppError<'Invalid notification plan'> {
  readonly issues: TemplateIssue[];
  constructor(issues: TemplateIssue[]) {
    super('Invalid notification plan');
    this.issues = issues;
  }
}

/** Validate the complete message, including nested addresses, before planning or storing it. */
export function checkedNotificationMail(
  orgId: string,
  category: NotificationCategory,
  input: OutboundMail,
): OutboundMail {
  const result = OutboundMailSchema.safeParse(input);
  if (!result.success) {
    // Keep envelope failures internal. Never carry Zod diagnostics, field names or input
    // through the error. Rendered content has no source position beyond its part.
    const issues: TemplateIssue[] = [];
    for (const { path, code } of result.error.issues) {
      const [field] = path;
      if (
        field === 'subject' &&
        (code === 'custom' || code === 'invalid_format' || code === 'too_big')
      )
        issues.push({
          part: 'subject',
          code: code === 'too_big' ? 'too_large' : 'syntax',
          line: 1,
          column: 1,
        });
      else if (field === 'text' && (code === 'custom' || code === 'too_small'))
        issues.push({
          part: 'body',
          code: code === 'custom' ? 'too_large' : 'syntax',
          line: 1,
          column: 1,
        });
      else throw new AppError('Invalid notification plan');
    }
    throw new NotificationContentError(issues);
  }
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
