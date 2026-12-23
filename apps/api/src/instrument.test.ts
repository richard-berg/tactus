// `node --import ./dist/instrument.js` (#50): Sentry starts only with a DSN, and a bad setting ends
// the process.
import type { NodeOptions } from '@sentry/node';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  init: vi.fn<(options: NodeOptions) => void>(),
}));
vi.mock('@sentry/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/node')>()),
  init: sentry.init,
}));

const DSN = 'https://public@o0.ingest.invalid/0';
let written: string[];

beforeEach(() => {
  vi.resetModules();
  sentry.init.mockClear();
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
  },
);

test('with a DSN, init gets sendDefaultPii: false and all four hooks', async () => {
  vi.stubEnv('SENTRY_DSN', DSN);
  await load();
  expect(sentry.init).toHaveBeenCalledTimes(1);
  expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({
    dsn: DSN,
    environment: 'local',
    release: 'unknown',
    tracesSampleRate: 0,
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

test.each(['2', '-1', 'half', ''])(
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
