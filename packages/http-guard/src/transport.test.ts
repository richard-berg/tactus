import { describe, expect, test, vi } from 'vitest';
import { createGuardedClient } from './index.ts';
import { createDispatcher, dispatcherOptions } from './transport.ts';
import { OPTIONS } from './fixtures/client.ts';

vi.mock(import('./transport.ts'), { spy: true });

describe('the undici dispatcher', () => {
  test('gets connectTimeoutMs and the pinned lookup on its connector, without HTTP/2', () => {
    const lookup = vi.fn();
    expect(dispatcherOptions(1234, lookup)).toMatchObject({
      allowH2: false,
      connect: { lookup, timeout: 1234 },
    });
  });

  test('connectTimeoutMs defaults to 10 000', () => {
    createGuardedClient(OPTIONS);
    expect(createDispatcher).toHaveBeenLastCalledWith(10_000);
    createGuardedClient({ ...OPTIONS, connectTimeoutMs: 500 });
    expect(createDispatcher).toHaveBeenLastCalledWith(500);
  });

  test('the lookup answers only for pinned names, with exactly the vetted addresses', async () => {
    const dispatcher = createDispatcher(1000);
    const ask = (host: string, all: boolean) =>
      new Promise((done) => {
        dispatcher.lookup(host, { all }, (error, address, family) => {
          done(error ? 'refused' : all ? address : [address, family]);
        });
      });
    expect(await ask('a.test', true)).toBe('refused');
    const release = dispatcher.pin('a.test', [
      '8.8.8.8',
      '2606:4700:4700::1111',
    ]);
    expect(await ask('a.test', true)).toEqual([
      { address: '8.8.8.8', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ]);
    expect(await ask('a.test', false)).toEqual(['8.8.8.8', 4]);
    const releaseSecond = dispatcher.pin('a.test', ['1.1.1.1']);
    release();
    release(); // a second call must not drop the other holder's pin
    expect(await ask('a.test', false)).toEqual(['1.1.1.1', 4]);
    releaseSecond();
    expect(await ask('a.test', true)).toBe('refused');
  });
});

test("a GuardedClient satisfies #51's GuardedHttp (checked by typecheck)", () => {
  interface GuardedHttp {
    fetch(
      input: string | URL,
      init?: {
        method?: string;
        headers?: HeadersInit;
        body?: string | Uint8Array | URLSearchParams | null;
        redirect?: 'follow' | 'manual' | 'error';
        signal?: AbortSignal;
      },
    ): Promise<Response>;
  }
  const http: GuardedHttp = createGuardedClient(OPTIONS);
  expect(Object.keys(http)).toEqual(['fetch']);
});

test('an https to http redirect is blocked_scheme without allowHttp', async () => {
  // A fake transport: there's no local server with a trusted certificate.
  const send = vi.fn(() =>
    Promise.resolve({
      status: 302,
      statusText: 'Found',
      headers: [['location', 'http://8.8.8.8/']] as [string, string][],
      body: null,
    }),
  );
  vi.mocked(createDispatcher).mockReturnValueOnce({
    lookup: vi.fn(),
    pin: () => () => {},
    send,
  });
  await expect(
    createGuardedClient(OPTIONS).fetch('https://8.8.8.8/'),
  ).rejects.toMatchObject({ code: 'blocked_scheme', hop: 1 });
  expect(send).toHaveBeenCalledOnce();
});
