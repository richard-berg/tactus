import type { ImportErrorCode } from '@tactus/domain';

export class ImportError extends Error {
  readonly code: ImportErrorCode;
  readonly retryable: boolean;

  constructor(
    code: ImportErrorCode,
    opts?: { retryable?: boolean; cause?: unknown },
  ) {
    // Never retain a raw cause. Connector, parser and storage errors can
    // contain credentials, source records or other sensitive values.
    super(
      code === 'auth_failed'
        ? 'Import authentication failed'
        : code === 'unreachable'
          ? 'Import source is unreachable'
          : code === 'blocked_address'
            ? 'Import source address is blocked'
            : code === 'rate_limited'
              ? 'Import source rate limit exceeded'
              : code === 'timeout'
                ? 'Import request timed out'
                : code === 'too_large'
                  ? 'Import size limit exceeded'
                  : code === 'unexpected_response'
                    ? 'Unexpected import source response'
                    : code === 'credentials_missing'
                      ? 'Import credentials are missing'
                      : code === 'connector_disabled'
                        ? 'Import connector is disabled'
                        : code === 'cancelled'
                          ? 'Import was cancelled'
                          : code === 'commit_conflict'
                            ? 'Import commit conflict'
                            : 'Internal import failure',
    );

    this.name = 'ImportError';
    this.code = code;
    this.retryable = opts?.retryable ?? false;
  }
}

export function unexpectedResponse(): never {
  throw new ImportError('unexpected_response');
}
