import dns from 'node:dns';
import { subscribe } from 'node:diagnostics_channel';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  checkUrl,
  createGuardedClient,
  GuardError,
  type GuardErrorCode,
} from './index.ts';
import { OPTIONS, startServer, testClient } from './fixtures/server.ts';

const client = createGuardedClient(OPTIONS);
const lookup = vi.spyOn(dns.promises, 'lookup');
// Node publishes here for every outgoing socket.
const connect = vi.fn();
subscribe('net.client.socket', connect);

beforeEach(() => {
  // No test reaches real DNS.
  lookup.mockReset().mockRejectedValue(new Error('no DNS in tests'));
  connect.mockClear();
});
afterEach(() => {
  expect(connect).not.toHaveBeenCalled();
});

async function code(url: string): Promise<GuardErrorCode | 'resolved'> {
  try {
    await checkUrl(url);
    return 'resolved';
  } catch (error) {
    if (error instanceof GuardError) return error.code;
    throw error;
  }
}

test.each([
  'https://2130706433/',
  'https://0x7f.1/',
  'https://0177.0.0.1/',
  'https://127.1/',
  'https://0x7f000001/',
  'https://017700000001/',
  'https://127.0.0.1./',
  'https://[::1]/',
  'https://[::ffff:127.0.0.1]/',
  'https://[0:0:0:0:0:ffff:7f00:1]/',
])('%s gives blocked_address', async (url) => {
  expect(await code(url)).toBe('blocked_address');
});

test('a zone ID in an IPv6 literal gives invalid_url (WHATWG URL refuses it)', async () => {
  expect(await code('https://[fe80::1%25eth0]/')).toBe('invalid_url');
});

test.each([
  'https://localhost/',
  'https://LOCALHOST./',
  'https://localhost../',
  'https://a.localhost/',
  'https://metadata.google.internal/',
  'https://metadata/',
  'https://metadata./',
  'https://printer.local/',
  'https://router.home.arpa/',
  'https://db.localdomain/',
  'https://./',
])('%s gives blocked_host', async (url) => {
  expect(await code(url)).toBe('blocked_host');
  expect(lookup).not.toHaveBeenCalled();
});

describe('schemes', () => {
  test('http: is blocked by checkUrl and by the production client', async () => {
    expect(await code('http://example.com/')).toBe('blocked_scheme');
    await expect(client.fetch('http://example.com/')).rejects.toMatchObject({
      code: 'blocked_scheme',
      origin: 'http://example.com',
      hop: 0,
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  test.each([
    'ftp://example.com/',
    'file:///etc/passwd',
    'data:text/plain,hi',
    'gopher://example.com/',
    'ws://example.com/',
    'javascript:alert(1)',
  ])('%s gives blocked_scheme', async (url) => {
    expect(await code(url)).toBe('blocked_scheme');
    await expect(client.fetch(url)).rejects.toMatchObject({
      code: 'blocked_scheme',
    });
  });

  test.each(['', 'example.com', '//example.com/', 'https://', 'https://a b/'])(
    '%j gives invalid_url',
    async (url) => {
      expect(await code(url)).toBe('invalid_url');
    },
  );
});

test.each([
  'https://user:pass@example.com/',
  'https://user@example.com/',
  'https://:pass@example.com/',
])('%s gives credentials_in_url', async (url) => {
  expect(await code(url)).toBe('credentials_in_url');
});

test('a public name resolves through dns.promises.lookup, once, and passes', async () => {
  lookup
    .mockReset()
    .mockResolvedValue([{ address: '8.8.8.8', family: 4 }] as never);
  expect(await code('https://public.test/')).toBe('resolved');
  expect(lookup).toHaveBeenCalledExactlyOnceWith('public.test', {
    all: true,
    order: 'verbatim',
  });
});

test('a failed DNS lookup gives dns_failure with its system code', async () => {
  lookup.mockReset().mockRejectedValue(
    Object.assign(new Error('getaddrinfo ENOTFOUND gone.test'), {
      code: 'ENOTFOUND',
    }),
  );
  await expect(checkUrl('https://gone.test/')).rejects.toMatchObject({
    code: 'dns_failure',
    syscode: 'ENOTFOUND',
  });
});

test.each([
  'https://localhost/',
  'https://127.0.0.1/',
  'https://[::1]/',
  'https://169.254.169.254/',
])(
  'the production client rejects %s before DNS or a connection',
  async (url) => {
    await expect(client.fetch(url)).rejects.toBeInstanceOf(GuardError);
    expect(lookup).not.toHaveBeenCalled();
  },
);

test('the production client ignores test switches passed in its options', async () => {
  const sneaky = createGuardedClient({
    ...OPTIONS,
    ...{ allowHttp: true, allowLoopbackPorts: [80, 443] },
  });
  await expect(sneaky.fetch('http://example.com/')).rejects.toMatchObject({
    code: 'blocked_scheme',
  });
  await expect(sneaky.fetch('https://127.0.0.1/')).rejects.toMatchObject({
    code: 'blocked_address',
  });
});

test('the socket counter sees a connection, so the checks above mean something', async () => {
  const server = await startServer();
  await testClient([server.port]).fetch(server.url);
  expect(connect).toHaveBeenCalled();
  connect.mockClear();
});
