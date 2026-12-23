import { sensitiveColumns } from '@tactus/db';
import { syntheticSchema } from '@tactus/test-db/fixtures';
import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';
import { describe, expect, test } from 'vitest';
import { hostileInputs, nest } from './fixtures/hostile.ts';
import { redact, redactionPolicy } from './redact.ts';

const policy = redactionPolicy(sensitiveColumns(syntheticSchema));
const R = '[redacted]';

describe('keys', () => {
  test('the policy comes from the schema: synthetic_child.private_note is the sensitive column', () => {
    expect(sensitiveColumns(syntheticSchema)).toEqual([
      { table: 'synthetic_child', key: 'privateNote', name: 'private_note' },
    ]);
  });

  test("a sensitive column's property or SQL name is redacted, ignoring case, `_`, and `-`", () => {
    expect(
      redact(
        {
          privateNote: 'a',
          private_note: 'b',
          'PRIVATE-NOTE': 'c',
          PrivateNote: { nested: 'd' },
        },
        policy,
      ),
    ).toEqual({
      privateNote: R,
      private_note: R,
      'PRIVATE-NOTE': R,
      PrivateNote: R,
    });
  });

  test('at any depth: objects, arrays, Map entries, and Error properties', () => {
    const error = Object.assign(new Error('save failed'), {
      privateNote: 'e',
      row: { private_note: 'f' },
    });
    const out = redact(
      {
        a: { b: { c: { privateNote: 'a' } } },
        rows: [{ private_note: 'b' }, [{ privateNote: 'c' }]],
        map: new Map<string, unknown>([
          ['privateNote', 'd'],
          ['phone', '555-0100'],
        ]),
        objectKeys: new Map<unknown, unknown>([
          [1, { privateNote: 'g' }],
          ['private_note', 'h'],
        ]),
        set: new Set([{ privateNote: 'i' }]),
        error,
      },
      policy,
    );
    expect(out).toMatchObject({
      a: { b: { c: { privateNote: R } } },
      rows: [{ private_note: R }, [{ privateNote: R }]],
      map: { privateNote: R, phone: '555-0100' },
      objectKeys: [
        [1, { privateNote: R }],
        ['private_note', R],
      ],
      set: [{ privateNote: R }],
      error: {
        message: 'save failed',
        privateNote: R,
        row: { private_note: R },
      },
    });
  });

  test('`custom` is redacted wholesale, whatever its contents (#116)', () => {
    expect(
      redact({ custom: { shoeSize: 9 }, row: { Custom: ['x'] } }, policy),
    ).toEqual({ custom: R, row: { Custom: R } });
  });

  test.each([
    'authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'password',
    'secret',
    'token',
    'api_key',
    'access_token',
    'refresh_token',
    'id_token',
    'client_secret',
    'private_key',
    // Normalized the same way as columns.
    'Authorization',
    'Set_Cookie',
    'apiKey',
    'clientSecret',
  ])('the credential key %s is redacted', (key) => {
    expect(redact({ headers: { [key]: 'credential' } }, policy)).toEqual({
      headers: { [key]: R },
    });
  });

  test('a policy without columns still redacts credentials and custom fields', () => {
    expect(
      redact(
        { password: 'p', custom: {}, privateNote: 'kept' },
        redactionPolicy([]),
      ),
    ).toEqual({ password: R, custom: R, privateNote: 'kept' });
  });

  test('personal and directory values pass through unchanged', () => {
    const row = {
      orgId: '01920000-0000-7000-8000-00000000000a',
      phone: '555-0100',
      label: 'parent A',
      count: 3,
      active: true,
      missing: null,
    };
    expect(redact(row, policy)).toEqual(row);
    expect(redact('a plain message', policy)).toBe('a plain message');
  });
});

describe('errors', () => {
  test('become { type, message, stack, cause, errors } plus own enumerable properties, all redacted', () => {
    const inner = Object.assign(new TypeError('inner'), { privateNote: 'a' });
    const aggregate = new AggregateError(
      [new Error('first'), Object.assign(new Error('second'), { token: 't' })],
      'many',
    );
    const outer = Object.assign(new Error('outer', { cause: inner }), {
      code: 'E_SAVE',
      aggregate,
    });
    const out = redact({ err: outer }, policy) as {
      err: Record<string, unknown>;
    };
    expect(out.err).toEqual({
      type: 'Error',
      message: 'outer',
      stack: outer.stack,
      code: 'E_SAVE',
      cause: {
        type: 'TypeError',
        message: 'inner',
        stack: inner.stack,
        privateNote: R,
      },
      aggregate: {
        type: 'AggregateError',
        message: 'many',
        stack: aggregate.stack,
        errors: [
          expect.objectContaining({ type: 'Error', message: 'first' }),
          expect.objectContaining({ message: 'second', token: R }),
        ],
      },
    });
  });

  test('an own `type` property does not replace the constructor name', () => {
    const error = Object.assign(new RangeError('x'), { type: 'card_error' });
    expect(redact(error, policy)).toMatchObject({ type: 'RangeError' });
  });

  test('Drizzle query errors lose their params, in the message, the stack, and the property', () => {
    const cause = new Error('connection reset');
    const error = new DrizzleQueryError(
      'insert into "synthetic_child" ("private_note") values ($1)',
      ['a private value', 42],
      cause,
    );
    expect(error.message).toContain('a private value');
    expect(error.stack).toContain('a private value');

    const out = redact(error, policy) as Record<string, unknown>;
    const message =
      'Failed query: insert into "synthetic_child" ("private_note") values ($1)';
    expect(out).toEqual({
      type: 'DrizzleQueryError',
      message,
      stack: expect.stringMatching(
        new RegExp(`^Error: ${escape(message)}\\n    at `),
      ) as unknown,
      query: 'insert into "synthetic_child" ("private_note") values ($1)',
      cause: expect.objectContaining({
        message: 'connection reset',
      }) as unknown,
    });
    // The stack frames survive.
    expect(out['stack']).toBe(error.stack?.replace(error.message, message));
    expect(JSON.stringify(out)).not.toContain('a private value');
  });

  test('a stray Drizzle message loses its params up to the first stack frame', () => {
    const wrapped =
      'save failed: Failed query: insert into t values ($1)\nparams: secret one,two\n    at save (file.ts:1:1)\n    at main (file.ts:2:1)';
    expect(redact({ note: wrapped }, policy)).toEqual({
      note: 'save failed: Failed query: insert into t values ($1)\n    at save (file.ts:1:1)\n    at main (file.ts:2:1)',
    });
    expect(
      redact('Failed query: select $1\nparams: secret\nmore secret', policy),
    ).toBe('Failed query: select $1');
    // Params are joined raw, so a value can look like the start of a frame; only whole frame
    // lines that run to the end of the string survive.
    expect(
      redact(
        'Failed query: insert into t values ($1,$2)\nparams: line1\n    at the clinic secret,x\n    at foo (bar.js:1:1)',
        policy,
      ),
    ).toBe(
      'Failed query: insert into t values ($1,$2)\n    at foo (bar.js:1:1)',
    );
    expect(
      redact(
        'Failed query: a\nparams: one\n    at x (a.js:1:1)\nsecret\n    at y (b.js:2:2)',
        policy,
      ),
    ).toBe('Failed query: a\n    at y (b.js:2:2)');
    expect(
      redact(
        'Failed query: a\nparams: one\n    at async Promise.all (index 0)\n    at Array.map (<anonymous>)\n    at node:internal/process/task_queues:105:5\n    at new Foo (C:\\x\\y.ts:3:4)',
        policy,
      ),
    ).toBe(
      'Failed query: a\n    at async Promise.all (index 0)\n    at Array.map (<anonymous>)\n    at node:internal/process/task_queues:105:5\n    at new Foo (C:\\x\\y.ts:3:4)',
    );
    const error = new Error(`outer: ${wrapped}`);
    const out = redact(error, policy) as Record<string, string>;
    expect(out['message']).not.toContain('secret');
    expect(out['stack']).not.toContain('secret');
  });

  test('pg errors keep only fields that do not echo row values', () => {
    const error = Object.assign(
      new DatabaseError(
        'null value in column "parent_id" of relation "synthetic_child" violates not-null constraint',
        100,
        'error',
      ),
      {
        severity: 'ERROR',
        code: '23502',
        detail: 'Failing row contains (a private value).',
        hint: 'a hint with a private value',
        where: 'a private value',
        internalQuery: 'select a private value',
        position: '1',
        file: 'execMain.c',
        line: '2006',
        table: 'synthetic_child',
        column: 'parent_id',
        schema: 'public',
        constraint: undefined,
        dataType: undefined,
        routine: 'ExecConstraints',
      },
    );
    expect(redact({ err: error }, policy)).toEqual({
      err: {
        type: 'DatabaseError',
        message: error.message,
        stack: error.stack,
        severity: 'ERROR',
        code: '23502',
        table: 'synthetic_child',
        column: 'parent_id',
        schema: 'public',
        routine: 'ExecConstraints',
      },
    });
    // The same shape as a plain object, as from a serialized error.
    expect(
      redact(
        {
          message: 'duplicate key',
          code: '23505',
          severity: 'ERROR',
          detail: 'Key (private_note)=(a private value) already exists.',
          constraint: 'synthetic_child_pkey',
        },
        policy,
      ),
    ).toEqual({
      message: 'duplicate key',
      code: '23505',
      severity: 'ERROR',
      constraint: 'synthetic_child_pkey',
    });
    // Not pg-shaped: the code isn't a SQLSTATE.
    expect(
      redact({ code: 'ENOENT', severity: 'x', detail: 'kept' }, policy),
    ).toEqual({ code: 'ENOENT', severity: 'x', detail: 'kept' });
  });

  test('pg data exceptions (class 22) lose the input value quoted in the message and stack', () => {
    const error = Object.assign(
      new DatabaseError(
        'invalid input syntax for type uuid: "a private value"',
        100,
        'error',
      ),
      { severity: 'ERROR', code: '22P02', routine: 'string_to_uuid' },
    );
    const out = redact(error, policy) as Record<string, unknown>;
    expect(out).toEqual({
      type: 'DatabaseError',
      message: 'invalid input syntax for type uuid',
      stack: error.stack?.replace(
        error.message,
        'invalid input syntax for type uuid',
      ),
      severity: 'ERROR',
      code: '22P02',
      routine: 'string_to_uuid',
    });
    expect(out['stack']).toMatch(/\n {4}at /);
    expect(
      redact(
        {
          message:
            'value "12345678901 private" is out of range for type integer',
          code: '22003',
          severity: 'ERROR',
        },
        policy,
      ),
    ).toEqual({
      message: 'value "[redacted]" is out of range for type integer',
      code: '22003',
      severity: 'ERROR',
    });
    // A stack that doesn't contain the message can't be rewritten, so it's dropped.
    const moved = Object.assign(new Error('x'), {
      message: 'invalid input value for enum mood: "private"',
      stack: 'Error: rethrown\n    at f (a.js:1:1)',
      severity: 'ERROR',
      code: '22P02',
    });
    expect(redact(moved, policy)).toEqual({
      type: 'Error',
      message: 'invalid input value for enum mood',
      severity: 'ERROR',
      code: '22P02',
    });
  });
});

describe('hostile and unusual input', () => {
  test('a param line made to be slow for the stack-frame pattern is dropped quickly', () => {
    const line = `    at ${' ('.repeat(30_000)}`;
    const started = performance.now();
    expect(redact(`Failed query: q\nparams: x\n${line}`, policy)).toBe(
      'Failed query: q',
    );
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('each case becomes a JSON-safe placeholder', () => {
    const input = hostileInputs();
    const out = redact(input, policy) as Record<string, unknown>;
    expect(out).toEqual({
      circular: { name: 'loop', self: '[circular]' },
      circularError: {
        type: 'Error',
        message: 'loop',
        stack: input.circularError.stack,
        cause: '[circular]',
      },
      deep: expect.anything() as unknown,
      buffer: '[binary 3 bytes]',
      typed: '[binary 8 bytes]',
      arrayBuffer: '[binary 8 bytes]',
      bigint: '10',
      fn: undefined,
      symbol: undefined,
      throwingGetter: { ok: 1, bad: '[unserializable]' },
      throwingToJSON: '[unserializable]',
      revoked: '[unserializable]',
      throwingProxy: '[unserializable]',
      throwingError: {
        type: 'Error',
        message: 'boom',
        stack: input.throwingError.stack,
        detail: '[unserializable]',
      },
      frozen: { privateNote: R, nested: { a: 1 } },
    });
    expect(
      Object.keys(JSON.parse(JSON.stringify(out)) as object),
    ).not.toContain('fn');
  });

  test('nesting deeper than 10 levels is truncated', () => {
    expect(redact(nest(11), policy)).toEqual(nest(11));
    let deep = redact(nest(12), policy);
    for (let i = 0; i < 10; i++) deep = (deep as { a: unknown }).a;
    expect(deep).toEqual({ a: '[truncated]' });
  });

  test('a shared (not circular) reference is kept in both places', () => {
    const shared = { label: 'shared' };
    expect(redact({ a: shared, b: [shared] }, policy)).toEqual({
      a: shared,
      b: [shared],
    });
  });

  test('toJSON() is honored and its result redacted', () => {
    const value = {
      toJSON: () => ({ privateNote: 'a', label: 'b' }),
    };
    expect(redact({ value }, policy)).toEqual({
      value: { privateNote: R, label: 'b' },
    });
  });

  test('a hostile top-level value or policy never throws', () => {
    for (const value of Object.values(hostileInputs())) {
      expect(() => JSON.stringify(redact(value, policy))).not.toThrow();
    }
    expect(redact({ password: 'p' }, {} as never)).toEqual({ password: R });
  });

  test('the input is never mutated', () => {
    const input = hostileInputs();
    const before = {
      keys: Object.keys(input),
      frozen: { ...input.frozen },
      circular: Object.keys(input.circular),
    };
    const error = new DrizzleQueryError('select $1', ['private'], undefined);
    const { message, stack } = error;
    redact({ input, error }, policy);
    expect(Object.keys(input)).toEqual(before.keys);
    expect({ ...input.frozen }).toEqual(before.frozen);
    expect(Object.keys(input.circular)).toEqual(before.circular);
    expect(error.message).toBe(message);
    expect(error.stack).toBe(stack);
    expect(error.params).toEqual(['private']);
  });
});

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
