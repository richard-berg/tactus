// Shared across the planner, stored notification and gated transport.
export interface MailAddress {
  address: string;
  name?: string;
}

/** Who the mail is sent for. #60 gates every `org` message; `platform` mail belongs to no org. */
export type MailOrigin =
  | { kind: 'platform'; purpose: 'auth' } // login codes (#71); more purposes are added as needed
  | { kind: 'org'; orgId: string };

export type AllowedHeader =
  | 'List-Unsubscribe'
  | 'List-Unsubscribe-Post'
  | 'Auto-Submitted'
  | 'In-Reply-To'
  | 'References';

export interface OutboundMail {
  origin: MailOrigin;
  stream: 'transactional'; // 'list' is added with Phase 1 lists (ADR-023)
  from: MailAddress;
  /** At most 5. */
  replyTo?: MailAddress[];
  /** 1–50; `to`, `cc`, and `bcc` together are at most 50 addresses. */
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  /** At most 998 characters. */
  subject: string;
  /** Every message has a plain-text part. */
  text: string;
  html?: string;
  headers?: Partial<Record<AllowedHeader, string>>;
  /** At most 10; keys and values match `/^[A-Za-z0-9_-]{1,64}$/`. */
  tags?: Record<string, string>;
}

export interface SendResult {
  /** SES's MessageId, or the SMTP Message-ID. */
  providerMessageId: string;
  /** The Message-ID header we generated, such as `<uuid@domain>`. */
  messageId: string;
}

export const MAIL_ERROR_CODES = [
  'invalid_message',
  'rejected',
  'throttled',
  'unavailable',
  'auth_failed',
  'config',
] as const;
export type MailErrorCode = (typeof MAIL_ERROR_CODES)[number];
