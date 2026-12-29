import { IMPORT_ERROR_CODES, type ImportErrorCode } from '@tactus/domain';
import { GuardError, type GuardErrorCode } from '@tactus/http-guard';
import { SecretStoreError } from '@tactus/secrets';
import { ImportError } from '../framework/index.ts';

const guardCodes: Record<GuardErrorCode, ImportErrorCode> = {
  invalid_url: 'blocked_address',
  blocked_scheme: 'blocked_address',
  blocked_host: 'blocked_address',
  blocked_address: 'blocked_address',
  credentials_in_url: 'blocked_address',
  dns_failure: 'unreachable',
  connect_failed: 'unreachable',
  timeout: 'timeout',
  response_too_large: 'too_large',
  too_many_redirects: 'unexpected_response',
  redirect_not_allowed: 'unexpected_response',
  unsupported_body: 'unexpected_response',
};

export function failure(error: unknown): ImportError {
  if (error instanceof GuardError) {
    const code = guardCodes[error.code];
    return new ImportError(code, {
      retryable: code === 'timeout' || code === 'unreachable',
    });
  }
  if (error instanceof SecretStoreError)
    return new ImportError(
      error.code === 'not_found' ? 'credentials_missing' : 'internal',
    );
  if (error instanceof ImportError && IMPORT_ERROR_CODES.includes(error.code))
    return new ImportError(error.code, { retryable: error.retryable });
  return new ImportError('internal');
}
