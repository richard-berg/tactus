import { AppError } from '@tactus/observability';

const MESSAGES = {
  invalid_url: 'blocked: URL is not valid',
  blocked_scheme: 'blocked: scheme is not allowed',
  credentials_in_url: 'blocked: URL contains credentials',
  blocked_host: 'blocked: host name is not allowed',
  blocked_address: 'blocked: address is not public',
  dns_failure: 'request failed: host name did not resolve',
  connect_failed: 'request failed: connection error',
  too_many_redirects: 'request failed: too many redirects',
  redirect_not_allowed: 'request failed: redirect not allowed',
  response_too_large: 'request failed: response is too large',
  timeout: 'request failed: timed out',
  unsupported_body: 'request failed: body is not supported',
} as const;

export type GuardErrorCode = keyof typeof MESSAGES;
type GuardMessage = (typeof MESSAGES)[GuardErrorCode];

/** Where a request failed. Only the origin of the URL is ever kept. */
export interface Hop {
  origin: string | undefined;
  hop: number;
}

/**
 * Why the guard refused or a request failed. It never holds a URL's path, query, or credentials, a
 * response body, or an underlying error (which can quote any of them).
 */
export class GuardError extends AppError<GuardMessage> {
  readonly code: GuardErrorCode;
  /** `scheme://host[:port]` of the hop that failed. */
  readonly origin: string | undefined;
  /** 0 for the first request, n for the nth redirect. */
  readonly hop: number;
  /** A system error code such as `ECONNREFUSED`, when there is one. */
  declare readonly syscode?: string;

  constructor(
    message: GuardMessage,
    code: GuardErrorCode,
    { origin, hop }: Hop,
    syscode: string | undefined,
  ) {
    super(message, {
      details: { code, origin, hop, ...(syscode ? { syscode } : {}) },
    });
    this.code = code;
    this.origin = origin;
    this.hop = hop;
    if (syscode !== undefined) this.syscode = syscode;
  }
}

/** The one way to make a GuardError: its message is fixed by its code. */
export function guardError(
  code: GuardErrorCode,
  at: Hop,
  syscode?: string,
): GuardError {
  return new GuardError(MESSAGES[code], code, at, syscode);
}

const SYSTEM_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The system error code of an error or its causes. Nothing else from them is kept. */
export function systemCode(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const { code } = current as Error & { code?: unknown };
    if (typeof code === 'string' && SYSTEM_CODE.test(code)) return code;
    current = current.cause;
  }
  return undefined;
}
