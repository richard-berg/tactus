import { FixedClock, Temporal } from '@tactus/clock';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { hostileInputs } from './fixtures/hostile.ts';
import { createLogger, type LogLevel } from './logger.ts';
import { redactionPolicy } from './redact.ts';
import { captureLogs } from './testing.ts';

const clock = new FixedClock(Temporal.Instant.from('2026-10-23T12:34:56.789Z'));
const policy = redactionPolicy([{ key: 'privateNote', name: 'private_note' }]);

function setup(level?: LogLevel) {
  const capture = captureLogs();
  const log = createLogger({
    clock,
    policy,
    destination: capture.destination,
    ...(level ? { level } : {}),
  });
  return { capture, log };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('records', () => {
  test('one JSON line: { level, time, msg, ...bindings, ...fields }, with time from the clock', () => {
    const { capture, log } = setup();
    log
      .child({ requestId: 'req-1', privateNote: 'bound' })
      .warn({ count: 2, row: { private_note: 'field' } }, 'saved');
    expect(capture.text()).toMatch(/^\{.*\}\n$/);
    expect(capture.records()).toEqual([
      {
        level: 'warn',
        time: '2026-10-23T12:34:56.789Z',
        msg: 'saved',
        requestId: 'req-1',
        privateNote: '[redacted]',
        count: 2,
        row: { private_note: '[redacted]' },
      },
    ]);
  });

  test('a message alone, and fields alone', () => {
    const { capture, log } = setup();
    log.info('started');
    log.error({ password: 'p' } as Record<string, unknown>, 'login failed');
    expect(capture.records()).toEqual([
      { level: 'info', time: '2026-10-23T12:34:56.789Z', msg: 'started' },
      {
        level: 'error',
        time: '2026-10-23T12:34:56.789Z',
        msg: 'login failed',
        password: '[redacted]',
      },
    ]);
  });

  test('`err` keeps its redacted shape; pino does not re-serialize it', () => {
    const { capture, log } = setup();
    const err = Object.assign(new TypeError('bad input'), {
      privateNote: 'x',
    });
    log.error({ err }, 'failed');
    expect(capture.records()).toEqual([
      expect.objectContaining({
        err: {
          type: 'TypeError',
          message: 'bad input',
          stack: err.stack,
          privateNote: '[redacted]',
        },
      }),
    ]);
  });

  test('nested children accumulate redacted bindings', () => {
    const { capture, log } = setup();
    log
      .child({ a: 1 })
      .child({ custom: { size: 9 } })
      .info({ b: 2 }, 'nested');
    expect(capture.records()).toEqual([
      expect.objectContaining({ a: 1, custom: '[redacted]', b: 2 }),
    ]);
  });

  test('there is no pid or hostname', () => {
    const { capture, log } = setup();
    log.info('bare');
    expect(Object.keys(capture.records()[0] as object)).toEqual([
      'level',
      'time',
      'msg',
    ]);
  });

  test('the default destination is process.stdout', () => {
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    createLogger({ clock, policy }).info('to stdout');
    expect(write).toHaveBeenCalledWith(
      '{"level":"info","time":"2026-10-23T12:34:56.789Z","msg":"to stdout"}\n',
    );
  });
});

describe('levels', () => {
  test("defaults to 'info'", () => {
    const { capture, log } = setup();
    log.trace('t');
    log.debug('d');
    log.info('i');
    log.fatal('f');
    expect(capture.records().map((r) => (r as { msg: string }).msg)).toEqual([
      'i',
      'f',
    ]);
  });

  test('drops records below the configured level, for children too', () => {
    const { capture, log } = setup('warn');
    const child = log.child({ a: 1 });
    for (const logger of [log, child]) {
      logger.trace('t');
      logger.debug('d');
      logger.info('i');
      logger.warn('w');
      logger.error('e');
      logger.fatal('f');
    }
    expect(
      capture.records().map((r) => (r as { level: string }).level),
    ).toEqual(['warn', 'error', 'fatal', 'warn', 'error', 'fatal']);
  });

  test('every level writes its label', () => {
    const { capture, log } = setup('trace');
    const levels: LogLevel[] = [
      'trace',
      'debug',
      'info',
      'warn',
      'error',
      'fatal',
    ];
    for (const level of levels) log[level]('x');
    expect(
      capture.records().map((r) => (r as { level: string }).level),
    ).toEqual(levels);
  });
});

test('a log call never throws on hostile input', () => {
  const { capture, log } = setup();
  for (const [name, value] of Object.entries(hostileInputs())) {
    expect(() => {
      log.error({ [name]: value }, 'hostile field');
      log.error(value as Record<string, unknown>, 'hostile fields');
      log.child({ value }).error('hostile binding');
      log.child(value as Record<string, unknown>).error('hostile bindings');
    }, name).not.toThrow();
  }
  expect(capture.records()).toHaveLength(
    Object.keys(hostileInputs()).length * 4,
  );
  expect(capture.records()).toContainEqual(
    expect.objectContaining({ fields: '[unserializable]' }),
  );
});

test('messages are string literals only', () => {
  const { capture, log } = setup();
  // `tsc` checks each directive: if an expected error disappears, typecheck fails.
  const check = (s: string, counted: `count: ${number}`) => {
    // @ts-expect-error: an interpolated template
    log.info(`note: ${s}`);
    // @ts-expect-error: an interpolated template after fields
    log.info({ s }, `note: ${s}`);
    // @ts-expect-error: `count: ${n}` with `n: number` has this type (lint rejects writing it literally)
    log.info(counted);
    // @ts-expect-error: concatenation
    log.info('note: ' + s);
    // @ts-expect-error: a string variable
    log.info(s);
    // @ts-expect-error: a string variable after fields
    log.warn({ s }, s);
    // @ts-expect-error: no printf-style varargs
    log.info('note: %s', s);

    log.info('literal');
    log.info({ s }, 'literal');
    log.info(`static template`);
    const which: 'a' | 'b' = s === 'a' ? 'a' : 'b';
    log.info(which);
  };
  check('value', 'count: 1');
  expect(capture.records()).toHaveLength(11);
});

test('conditional log messages require a literal on both branches', () => {
  const { log } = setup();
  const check = (cond: boolean, s: string) => {
    // @ts-expect-error: a literal cannot hide an interpolated branch
    log.info(cond ? 'saved' : `note: ${s}`);
    // @ts-expect-error: the same restriction applies after fields
    log.error({ s }, cond ? 'saved' : `note: ${s}`);
    log.info(cond ? 'a' : 'b');
  };
  expect(check).toBeTypeOf('function');
});
