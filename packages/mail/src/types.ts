import type { Clock } from '@tactus/clock';
import { AppError, type Logger } from '@tactus/observability';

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

export interface MailProvider {
  readonly kind: 'ses' | 'smtp' | 'recording';
  send(mail: OutboundMail): Promise<SendResult>;
}

/** What the composition root gives a provider. */
export interface MailDeps {
  /** The composition root's clock, never a request's time-travel clock. */
  clock: Clock;
  logger: Logger;
  /** #20's guarded client in production. Only SES uses it. */
  fetch: (request: Request) => Promise<Response>;
}

export type MailErrorCode =
  | 'invalid_message'
  | 'rejected'
  | 'throttled'
  | 'unavailable'
  | 'auth_failed'
  | 'config';

/**
 * Why a send failed. It holds only `code`, `retryable`, and `status`: never an address, subject,
 * body, header, or remote text, and no `cause`, which could quote any of them (invariant 10).
 */
export class MailSendError extends AppError<
  | 'mail is not valid'
  | 'mail rejected'
  | 'mail throttled'
  | 'mail service unavailable'
  | 'mail authentication failed'
  | 'mail service is misconfigured'
> {
  readonly code: MailErrorCode;
  /** True for `throttled` and `unavailable` only. */
  readonly retryable: boolean;
  /** The HTTP status or SMTP reply code, if any. */
  declare readonly status?: number;

  constructor(code: MailErrorCode, status?: number) {
    const retryable = code === 'throttled' || code === 'unavailable';
    // Chosen here so lint can see every message is a literal (#104).
    const message =
      code === 'invalid_message'
        ? 'mail is not valid'
        : code === 'rejected'
          ? 'mail rejected'
          : code === 'throttled'
            ? 'mail throttled'
            : code === 'unavailable'
              ? 'mail service unavailable'
              : code === 'auth_failed'
                ? 'mail authentication failed'
                : 'mail service is misconfigured';
    super(message, {
      details: {
        code,
        retryable,
        ...(status === undefined ? {} : { status }),
      },
    });
    this.code = code;
    this.retryable = retryable;
    if (status !== undefined) this.status = status;
  }
}

/** `details.variable` names the environment variable at fault, never its value. */
export class MailConfigError extends AppError<'invalid mail configuration'> {
  constructor(variable: string) {
    super('invalid mail configuration', { details: { variable } });
  }
}
