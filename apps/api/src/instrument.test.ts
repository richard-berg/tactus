// `node --import ./dist/instrument.js` (#50): Sentry starts only with a DSN, and a bad setting ends
// the process.
import type { NodeOptions } from '@sentry/node';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  init: vi.fn<(options: NodeOptions) => void>(),
  captureMessage: vi.fn(),
  flush: vi.fn(),
  installFatalHandlers: vi.fn(),
}));
vi.mock('@sentry/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/node')>()),
  init: sentry.init,
  isInitialized: () => sentry.init.mock.calls.length > 0,
  captureMessage: sentry.captureMessage,
  flush: sentry.flush,
}));

// Each test loads a fresh entrypoint. Leave the test runner's process handlers alone.
vi.mock('@tactus/observability/sentry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tactus/observability/sentry')>()),
  installFatalHandlers: sentry.installFatalHandlers,
}));

const DSN = 'https://public@o0.ingest.invalid/0';
let written: string[];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  written = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  for (const name of [
    'SENTRY_DSN',
    'SENTRY_TRACES_SAMPLE_RATE',
    'TACTUS_ENV',
    'TACTUS_RELEASE',
    'GOOGLE_CLOUD_PROJECT',
  ]) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const load = () => import('./instrument.ts');

test.each([undefined, ''])(
  'with DSN %j, Sentry.init is not called',
  async (dsn) => {
    vi.stubEnv('SENTRY_DSN', dsn);
    await load();
    expect(sentry.init).not.toHaveBeenCalled();
    expect(sentry.installFatalHandlers).toHaveBeenCalledOnce();
  },
);

test('previews retain fatal handlers but never report even with a DSN', async () => {
  const marker = canary('review-grant');
  vi.stubEnv('TACTUS_ENV', 'preview');
  vi.stubEnv('SENTRY_DSN', DSN);
  vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '1');
  vi.stubEnv('TACTUS_RELEASE', marker);
  const { reportWorkerFailure, flushWorkerReports } = await load();
  reportWorkerFailure('Worker failed', marker);
  await flushWorkerReports();
  expect(sentry.installFatalHandlers).toHaveBeenCalledOnce();
  expect(sentry.init).not.toHaveBeenCalled();
  expect(sentry.captureMessage).not.toHaveBeenCalled();
  expect(sentry.flush).not.toHaveBeenCalled();
  expectNoCanaries(written, [marker]);
});

test('with a DSN, init gets sendDefaultPii: false and all four hooks', async () => {
  vi.stubEnv('SENTRY_DSN', DSN);
  await load();
  expect(sentry.init).toHaveBeenCalledTimes(1);
  expect(sentry.installFatalHandlers).toHaveBeenCalledOnce();
  expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({
    dsn: DSN,
    environment: 'local',
    release: 'unknown',
    tracesSampleRate: 0,
    debug: false,
    sendDefaultPii: false,
    beforeSend: expect.any(Function) as unknown,
    beforeSendTransaction: expect.any(Function) as unknown,
    beforeBreadcrumb: expect.any(Function) as unknown,
    beforeSendSpan: expect.any(Function) as unknown,
  });
});

test('the environment, release, and sample rate come from the variables', async () => {
  vi.stubEnv('SENTRY_DSN', DSN);
  vi.stubEnv('TACTUS_ENV', 'staging');
  vi.stubEnv('TACTUS_RELEASE', 'abc123');
  vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '0.25');
  await load();
  expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({
    environment: 'staging',
    release: 'abc123',
    tracesSampleRate: 0.25,
  });
});

test.each([undefined, DSN])(
  'an empty sample rate defaults to 0 with DSN %j',
  async (dsn) => {
    vi.stubEnv('SENTRY_DSN', dsn);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '');
    await load();
    if (dsn) expect(sentry.init.mock.calls[0]?.[0].tracesSampleRate).toBe(0);
    else expect(sentry.init).not.toHaveBeenCalled();
  },
);

test.each(['2', '-1', 'half', ' '])(
  'SENTRY_TRACES_SAMPLE_RATE=%j logs a fatal record and exits 1',
  async (rate) => {
    vi.stubEnv('SENTRY_DSN', DSN);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', rate);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await expect(load()).rejects.toThrow('exit');
    expect(exit).toHaveBeenCalledWith(1);
    expect(sentry.init).not.toHaveBeenCalled();
    expect(JSON.parse(written.join(''))).toMatchObject({
      level: 'fatal',
      msg: 'SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1',
    });
  },
);

test.each([
  ['no project ID', 'https://SECRETKEY@o0.ingest.invalid'],
  ['no project ID after the slash', 'https://SECRETKEY@o0.ingest.invalid/'],
  [
    'a project ID that is not a number',
    'https://SECRETKEY@o0.ingest.invalid/abc',
  ],
  ['no public key', 'https://o0.ingest.invalid/SECRETKEY'],
  ['another protocol', 'ftp://SECRETKEY@o0.ingest.invalid/0'],
  ['no URL at all', 'SECRETKEY'],
])(
  'a DSN with %s logs a fatal record without the DSN and exits 1',
  async (_, dsn) => {
    vi.stubEnv('SENTRY_DSN', dsn);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await expect(load()).rejects.toThrow('exit');
    expect(exit).toHaveBeenCalledWith(1);
    expect(sentry.init).not.toHaveBeenCalled();
    expect(JSON.parse(written.join(''))).toMatchObject({
      level: 'fatal',
      msg: 'SENTRY_DSN is not a valid DSN',
    });
    expect(written.join('')).not.toContain('SECRETKEY');
  },
);

test.each([
  ['a port and a path prefix', 'http://key@glitchtip.invalid:8000/errors/3'],
  ['a secret key', 'https://key:secret@o0.ingest.invalid/0'],
  ['an IPv6 host', 'http://key@[::1]:8000/1'],
  // As a secret stored from a file often arrives.
  ['a trailing newline', 'https://key@o0.ingest.invalid/0\n'],
])('a DSN with %s is accepted', async (_, dsn) => {
  vi.stubEnv('SENTRY_DSN', dsn);
  await load();
  expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({ dsn: dsn.trim() });
});

test('the worker starts instrumentation and reports a caught failure without configuration values', async () => {
  const secret = canary('database-url');
  vi.stubEnv('SENTRY_DSN', DSN);
  vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'demo-project');
  vi.stubEnv('DATABASE_URL_WORKER', secret);
  const { argv, exitCode } = process;
  // Keep the worker's shutdown deadline out of the Vitest process.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    process.argv = [process.execPath, 'worker.ts', '--once'];
    await import('./worker.ts');
    expect(process.exitCode).toBe(1);
  } finally {
    vi.useRealTimers();
    process.argv = argv;
    process.exitCode = exitCode;
  }

  const message = 'DATABASE_URL_WORKER must be a postgres:// connection string';
  expect(sentry.init).toHaveBeenCalledOnce();
  expect(sentry.installFatalHandlers).toHaveBeenCalledOnce();
  expect(sentry.captureMessage).toHaveBeenCalledExactlyOnceWith(message, {
    level: 'error',
    tags: { component: 'worker' },
  });
  expect(sentry.flush).toHaveBeenCalledOnce();
  expect(JSON.parse(written.join(''))).toMatchObject({
    level: 'fatal',
    severity: 'CRITICAL',
    message,
  });
  expectNoCanaries([written, sentry.captureMessage.mock.calls], [secret]);
});
