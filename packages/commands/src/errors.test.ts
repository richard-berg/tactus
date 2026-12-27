import { AudienceError } from '@tactus/audience';
import { AppError, redact, redactionPolicy } from '@tactus/observability';
import { canary } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import {
  CommandConflictError,
  CommandError,
  CommandForbidden,
  CommandInputError,
  CommandMisuseError,
  CommandNotFound,
  CommandRejected,
  CommandWithoutEventError,
  TimeTravelActiveError,
} from './errors.ts';

const policy = redactionPolicy([{ key: 'privateNote', name: 'private_note' }]);

test.each([
  [
    TimeTravelActiveError,
    new TimeTravelActiveError(),
    'Commands are refused while time travel is on',
  ],
  [
    CommandInputError,
    new CommandInputError([]),
    'The command input is invalid',
  ],
  [
    CommandForbidden,
    new CommandForbidden(),
    'The actor may not run this command',
  ],
  [CommandNotFound, new CommandNotFound(), 'The command target was not found'],
  [
    CommandRejected,
    new CommandRejected('invalid_state'),
    'The command was rejected',
  ],
  [
    CommandConflictError,
    new CommandConflictError(undefined),
    'The command conflicts with existing data',
  ],
  [
    CommandWithoutEventError,
    new CommandWithoutEventError(),
    'The command wrote state without emitting a domain event',
  ],
  [
    CommandMisuseError,
    new CommandMisuseError('invalid_event'),
    'The command layer was used incorrectly',
  ],
] as const)(
  '%s keeps its fixed message and identity',
  (kind, error, message) => {
    expect(error).toBeInstanceOf(kind);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toBeInstanceOf(AppError);
    expect(error.name).toBe(kind.name);
    expect(error.message).toBe(message);
    expect(Object.keys(error)).not.toContain('name');
    expect(redact(error, policy)).toMatchObject({
      code: error.code,
      type: kind.name,
      message,
      stack: error.stack,
      details: {},
    });
  },
);

test('rejection diagnostics are redacted independently of public data', () => {
  const error = new CommandRejected('invalid_step', {
    details: { privateNote: canary('private_note') },
    problemDetails: { stepIndex: 1 },
  });
  expect(redact(error, policy)).toStrictEqual({
    type: 'CommandRejected',
    message: 'The command was rejected',
    stack: error.stack,
    code: 'invalid_step',
    status: 409,
    details: { privateNote: '[redacted]' },
    problemDetails: { stepIndex: 1 },
  });
});

test('AudienceError preserves the resolution code, path and fixed message under redaction', () => {
  const error = new AudienceError('invalidTree', ['root', 0]);
  expect(error).toBeInstanceOf(AudienceError);
  expect(error).toBeInstanceOf(AppError);
  expect(error.name).toBe('AudienceError');
  expect(error.message).toBe('Audience expression could not be resolved');
  expect(Object.keys(error)).not.toContain('name');
  expect(new AudienceError('invalidTree').path).toEqual([]);
  expect(redact(error, policy)).toStrictEqual({
    type: 'AudienceError',
    message: error.message,
    stack: error.stack,
    code: 'invalidTree',
    path: ['root', 0],
    details: {},
  });
});
