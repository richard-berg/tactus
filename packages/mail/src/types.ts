import type { Clock } from '@tactus/clock';
import { AppError, type Logger } from '@tactus/observability';

import type { MailErrorCode, OutboundMail, SendResult } from '@tactus/domain';
export type {
  AllowedHeader,
  MailAddress,
  MailErrorCode,
  MailOrigin,
  OutboundMail,
  SendResult,
} from '@tactus/domain';

export interface MailProvider {
  readonly kind: 'ses' | 'smtp' | 'dev' | 'recording';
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
