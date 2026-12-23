// The Cloud Logging format (#50, ADR-014, ADR-018).
import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import {
  createLogger,
  redactionPolicy,
  type LoggerOptions,
  type LogLevel,
} from './index.ts';
import { canary, captureLogs, expectNoCanaries } from './testing.ts';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';
const NOW = '2026-11-01T12:00:00Z';

function setup(options: Partial<LoggerOptions> = {}) {
  const capture = captureLogs();
  const log = createLogger({
    clock: new FixedClock(Temporal.Instant.from(NOW)),
    policy: redactionPolicy([{ key: 'privateNote', name: 'private_note' }]),
    level: 'trace',
    destination: capture.destination,
    ...options,
  });
  return { log, capture };
}

const cloud = {
  format: 'cloud-logging',
  gcpProjectId: 'demo-project',
} as const;

test("the default format's output is byte-for-byte unchanged", () => {
  const traceContext = () => ({
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    sampled: true,
  });
  for (const options of [{}, { format: 'tactus', traceContext } as const]) {
    const { log, capture } = setup(options);
    log.info('started');
    log.child({ requestId: 'r' }).warn({ count: 1 }, 'slow');
    expect(capture.text()).toBe(
      `{"level":"info","time":"${NOW}","msg":"started"}\n` +
        `{"level":"warn","time":"${NOW}","requestId":"r","count":1,"msg":"slow"}\n`,
    );
  }
});

test.each([
  ['trace', 'DEBUG'],
  ['debug', 'DEBUG'],
  ['info', 'INFO'],
  ['warn', 'WARNING'],
  ['error', 'ERROR'],
  ['fatal', 'CRITICAL'],
] as const satisfies [LogLevel, string][])(
  "'cloud-logging' gives %s the severity %s, and message equals msg",
  (level, severity) => {
    const { log, capture } = setup(cloud);
    log[level]('something happened');
    log[level]({ count: 2 }, 'with fields');
    expect(capture.records()).toEqual([
      {
        level,
        time: NOW,
        severity,
        message: 'something happened',
        msg: 'something happened',
      },
      {
        level,
        time: NOW,
        severity,
        message: 'with fields',
        msg: 'with fields',
        count: 2,
      },
    ]);
  },
);

test('trace fields appear for valid IDs, on child loggers too', () => {
  const { log, capture } = setup({
    ...cloud,
    traceContext: () => ({
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      sampled: false,
    }),
  });
  log.info('a');
  log.child({ requestId: 'r' }).error({ count: 1 }, 'b');
  for (const record of capture.records()) {
    expect(record).toMatchObject({
      'logging.googleapis.com/trace': `projects/demo-project/traces/${TRACE_ID}`,
      'logging.googleapis.com/spanId': SPAN_ID,
      'logging.googleapis.com/trace_sampled': false,
    });
  }
});

test.each([
  ['undefined', undefined],
  ['a short trace ID', { traceId: 'abc', spanId: SPAN_ID, sampled: true }],
  [
    'a non-hex span ID',
    { traceId: TRACE_ID, spanId: 'z'.repeat(16), sampled: true },
  ],
  [
    'an all-zero trace ID',
    { traceId: '0'.repeat(32), spanId: SPAN_ID, sampled: true },
  ],
  [
    'an all-zero span ID',
    { traceId: TRACE_ID, spanId: '0'.repeat(16), sampled: true },
  ],
])('no trace fields for %s', (_, context) => {
  const { log, capture } = setup({ ...cloud, traceContext: () => context });
  log.info('a');
  expect(capture.text()).not.toContain('logging.googleapis.com');
});

test('a throwing traceContext adds no fields and does not throw', () => {
  const { log, capture } = setup({
    ...cloud,
    traceContext: () => {
      throw new Error('context');
    },
  });
  log.info('a');
  expect(capture.records()).toHaveLength(1);
  expect(capture.text()).not.toContain('logging.googleapis.com');
});

test("'cloud-logging' with traceContext requires gcpProjectId", () => {
  expect(() =>
    setup({ format: 'cloud-logging', traceContext: () => undefined }),
  ).toThrow('gcpProjectId');
});

test("'cloud-logging' redacts as the default format does", () => {
  const note = canary('private_note');
  const { log, capture } = setup(cloud);
  log.info({ privateNote: note, message: note }, 'row');
  log
    .child({ private_note: note })
    .error(
      { err: Object.assign(new Error('x'), { privateNote: note }) },
      'failed',
    );
  expect(capture.records()).toHaveLength(2);
  expectNoCanaries(capture.text(), [note]);
});
