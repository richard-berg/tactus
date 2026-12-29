// Target: packages/observability/src/app-error.test.ts
import { sensitiveColumns } from '@tactus/db';
import { syntheticSchema } from '@tactus/test-db/fixtures';
import { describe, expect, test } from 'vitest';
import { AppError, redact, redactionPolicy } from './index.ts';
import { canary, expectNoCanaries } from './testing.ts';

const policy = redactionPolicy(sensitiveColumns(syntheticSchema));
const ORG_PERSON_ID = '01920000-0000-7000-8000-0000000000d1';

class ImportRowError extends AppError<
  'import row rejected' | 'import row duplicated'
> {}

class WithConstructorError extends AppError<'with constructor failed'> {
  constructor(orgPersonId: string) {
    super('with constructor failed', { details: { orgPersonId } });
  }
}

describe('types: messages are string literals', () => {
  test('literal and union messages compile; values do not', () => {
    // `tsc` checks each directive: if an expected error disappears, typecheck fails.
    const check = (s: string, caught: unknown) => {
      // @ts-expect-error: an interpolated template
      new AppError(`row ${s}`);
      // @ts-expect-error: a string variable
      new AppError(s);
      // @ts-expect-error: concatenation
      new AppError('row ' + s);
      // @ts-expect-error: a message outside the subclass's union
      new ImportRowError('import row lost');

      // @ts-expect-error: a string cause would bypass key-based redaction
      new AppError('import row rejected', { cause: s });
      new AppError('import row rejected');
      new AppError('import row rejected', { details: { s } });
      new ImportRowError('import row rejected');
      new ImportRowError('import row duplicated');
      // @ts-expect-error: a caught value must be narrowed first
      new ImportRowError('import row rejected', { cause: caught });
      if (caught instanceof Error)
        new ImportRowError('import row rejected', { cause: caught });
    };
    expect(check).toBeTypeOf('function');
  });

  test('conditional error messages require a literal on both branches', () => {
    class G<M extends string> extends AppError<M> {}
    const check = (cond: boolean, s: string) => {
      // @ts-expect-error: a literal cannot hide an interpolated branch
      new AppError(cond ? 'failed' : `row ${s}`);
      // @ts-expect-error: generic subclasses also infer the mixed union
      new G(cond ? 'failed' : `row ${s}`);
      new G(cond ? 'failed' : 'rejected');
    };
    expect(check).toBeTypeOf('function');
  });

  test('a subclass without a message union cannot call super() with a message', () => {
    class Undeclared extends AppError {
      constructor() {
        // @ts-expect-error: AppError's default message type is `never`
        super('x');
      }
    }
    expect(Undeclared).toBeTypeOf('function');
  });
});

describe('runtime', () => {
  test('is an Error and an AppError, and keeps the literal message', () => {
    const error = new AppError('import row rejected');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toBe('import row rejected');
    expect(error.name).toBe('AppError');
    expect(String(error)).toBe('AppError: import row rejected');
  });

  test("a subclass's name is its own class name, with or without a constructor", () => {
    const bare = new ImportRowError('import row duplicated');
    expect(bare).toBeInstanceOf(AppError);
    expect(bare).toBeInstanceOf(ImportRowError);
    expect(bare.name).toBe('ImportRowError');
    const built = new WithConstructorError(ORG_PERSON_ID);
    expect(built.name).toBe('WithConstructorError');
    expect(built.details).toEqual({ orgPersonId: ORG_PERSON_ID });
  });

  test('name is not an own enumerable property', () => {
    const error = new ImportRowError('import row rejected');
    expect(Object.keys(error)).toEqual(['details']);
  });

  test('details defaults to a frozen {} and is an own enumerable property', () => {
    const error = new AppError('import row rejected');
    expect(error.details).toEqual({});
    expect(Object.isFrozen(error.details)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(error, 'details')).toMatchObject({
      enumerable: true,
    });
  });

  test('details is a frozen shallow copy of the given object', () => {
    const given = { orgPersonId: ORG_PERSON_ID, nested: { a: 1 } };
    const error = new AppError('import row rejected', { details: given });
    expect(error.details).toEqual(given);
    expect(error.details).not.toBe(given);
    expect(Object.isFrozen(error.details)).toBe(true);
    expect(error.details['nested']).toBe(given.nested);
    given.orgPersonId = 'changed';
    expect(error.details['orgPersonId']).toBe(ORG_PERSON_ID);
    expect(() => {
      (error.details as Record<string, unknown>)['orgPersonId'] = 'x';
    }).toThrow(TypeError);
  });

  test('cause is preserved, and absent when not given', () => {
    const inner = new Error('inner');
    const error = new AppError('import row rejected', { cause: inner });
    expect(error.cause).toBe(inner);
    expect('cause' in new AppError('import row rejected')).toBe(false);
    // An explicit undefined cause is still a cause, as with the standard ErrorOptions.
    const undefinedCause = new AppError('import row rejected', {
      cause: undefined,
    });
    expect('cause' in undefinedCause).toBe(true);
  });

  test('a plain object typed as Error cannot carry a sensitive cause', () => {
    const email = canary('email');
    const cause: Error = { name: 'Error', message: email };
    const error = new AppError('import row rejected', { cause });
    expectNoCanaries([error, redact(error, policy)], [email]);
    expect(error).not.toHaveProperty('cause');
  });
});

describe('redact()', () => {
  test('an AppError serializes as { type, message, stack, details } with details redacted by key', () => {
    const note = canary('private_note');
    const error = new AppError('x', {
      details: { privateNote: note, orgPersonId: ORG_PERSON_ID },
    });
    expect(redact(error, policy)).toStrictEqual({
      type: 'AppError',
      message: 'x',
      stack: error.stack,
      details: { privateNote: '[redacted]', orgPersonId: ORG_PERSON_ID },
    });
  });

  test('a subclass reports its own type, and its cause is redacted too', () => {
    const note = canary('private_note');
    const inner = Object.assign(new Error('inner'), { privateNote: note });
    const error = new ImportRowError('import row rejected', {
      cause: inner,
      details: { rows: [{ private_note: note, orgPersonId: ORG_PERSON_ID }] },
    });
    expect(redact(error, policy)).toStrictEqual({
      type: 'ImportRowError',
      message: 'import row rejected',
      stack: error.stack,
      cause: {
        type: 'Error',
        message: 'inner',
        stack: inner.stack,
        privateNote: '[redacted]',
      },
      details: {
        rows: [{ private_note: '[redacted]', orgPersonId: ORG_PERSON_ID }],
      },
    });
  });
});
