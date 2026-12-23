import { describe, expect, test, vi } from 'vitest';
import type { Resolver } from './testing.ts';
import { startServer, testClient } from './fixtures/server.ts';

const answers = (...addresses: string[]) =>
  Promise.resolve(
    addresses.map((address) => ({
      address,
      family: address.includes(':') ? (6 as const) : (4 as const),
    })),
  );

describe.each([
  ['a blocked address', ['10.0.0.1'], 'blocked_address'],
  ['[public, blocked]', ['8.8.8.8', '10.0.0.1'], 'blocked_address'],
  ['[blocked, public]', ['10.0.0.1', '8.8.8.8'], 'blocked_address'],
  [
    '[allowed loopback, blocked]',
    ['127.0.0.1', '169.254.169.254'],
    'blocked_address',
  ],
  ['an unparseable answer', ['fe80::1%eth0'], 'blocked_address'],
  ['another loopback address', ['127.0.0.2'], 'blocked_address'],
  ['no answer', [], 'dns_failure'],
])('a name that resolves to %s', (_name, addresses, code) => {
  test(`is ${code}, with no connection`, async () => {
    const server = await startServer();
    const client = testClient([server.port], {}, () => answers(...addresses));
    await expect(
      client.fetch(`http://name.test:${String(server.port)}/`),
    ).rejects.toMatchObject({ code });
    expect(server.connections).toBe(0);
  });
});

test('rebinding: the vetted address is the one connected to, and a later answer is vetted again', async () => {
  const server = await startServer();
  const resolve = vi.fn<Resolver>(() => answers('169.254.169.254'));
  resolve.mockImplementationOnce(() => answers('127.0.0.1'));
  const client = testClient([server.port], {}, resolve);
  const url = `http://rebind.test:${String(server.port)}/`;

  const response = await client.fetch(url);
  expect(await response.text()).toBe('ok');
  expect(resolve).toHaveBeenCalledExactlyOnceWith('rebind.test');
  expect(server.requests).toHaveLength(1);
  expect(server.requests[0]?.localAddress).toBe('127.0.0.1');
  expect(server.requests[0]?.headers.host).toBe(
    `rebind.test:${String(server.port)}`,
  );

  await expect(client.fetch(url)).rejects.toMatchObject({
    code: 'blocked_address',
  });
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(server.requests).toHaveLength(1);
});

test('concurrent requests to one name all connect', async () => {
  const server = await startServer();
  const client = testClient([server.port]);
  const url = `http://many.test:${String(server.port)}/`;
  const texts = await Promise.all(
    Array.from({ length: 8 }, async () => (await client.fetch(url)).text()),
  );
  expect(texts).toEqual(Array(8).fill('ok'));
});

test('[::1] on an allowed port passes the guard', async () => {
  // Nothing listens on ::1 here, so reaching the connect step is the proof.
  const server = await startServer();
  await expect(
    testClient([server.port]).fetch(`http://[::1]:${String(server.port)}/`),
  ).rejects.toMatchObject({ code: 'connect_failed' });
});

test('a loopback port that is not allowed is blocked', async () => {
  const server = await startServer();
  await expect(testClient([]).fetch(server.url)).rejects.toMatchObject({
    code: 'blocked_address',
    origin: server.url,
  });
  expect(server.connections).toBe(0);
});
