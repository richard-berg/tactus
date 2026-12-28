import { IMPORT_ERROR_CODES, type ImportErrorCode } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { ImportError } from './import-error.ts';

test('every import error code has a distinct fixed message', () => {
  const messages = new Set<string>();

  for (const code of IMPORT_ERROR_CODES) {
    const error = new ImportError(code);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ImportError');
    expect(error.code).toBe(code);
    expect(error.retryable).toBe(false);
    expect(error.message.length).toBeGreaterThan(0);

    messages.add(error.message);
  }

  expect(messages.size).toBe(IMPORT_ERROR_CODES.length);
});

test('retryability is explicit and causes cannot expose sensitive data', () => {
  const marker = canary('import-cause');

  for (const code of IMPORT_ERROR_CODES) {
    const error = new ImportError(code, {
      retryable: true,
      cause: new Error(marker),
    });

    expect(error.retryable).toBe(true);
    expect(error.cause).toBeUndefined();
    expect(error.message).toBe(new ImportError(code).message);
    expectNoCanaries(error, [marker]);
    expectNoCanaries(error.stack, [marker]);
  }
});

test('the error code returns the domain type', () => {
  const error = new ImportError('commit_conflict');
  const code: ImportErrorCode = error.code;

  expect(code).toBe('commit_conflict');
});
