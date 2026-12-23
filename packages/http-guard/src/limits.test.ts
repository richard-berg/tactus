import { spawn } from 'node:child_process';
import {
  brotliCompressSync,
  constants,
  deflateSync,
  gzipSync,
} from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { createGuardedClient } from './index.ts';
import {
  closedPort,
  OPTIONS,
  startServer,
  testClient,
} from './fixtures/server.ts';

const CAP = 64 * 1024;

// Brotli's default quality takes seconds on a CI runner to build a 10 MiB bomb; a low one is as much a bomb.
const fastBrotliCompressSync = (input: Buffer) =>
  brotliCompressSync(input, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
  });

/** Reads until the end or an error, counting what the caller got. */
async function drain(
  response: Response,
): Promise<{ bytes: number; error: unknown }> {
  let bytes = 0;
  try {
    for await (const chunk of response.body ?? [])
      bytes += (chunk as Uint8Array).byteLength;
    return { bytes, error: undefined };
  } catch (error) {
    return { bytes, error };
  }
}

describe('size', () => {
  test('a Content-Length over the cap is refused before the body is read', async () => {
    let closed: Promise<unknown> = Promise.reject(new Error('not requested'));
    closed.catch(() => undefined);
    const server = await startServer((req, res) => {
      closed = new Promise((done) => req.socket.once('close', done));
      res.writeHead(200, { 'content-length': String(CAP + 1) });
      res.write('x');
    });
    await expect(
      testClient([server.port], { maxResponseBytes: CAP }).fetch(server.url),
    ).rejects.toMatchObject({ code: 'response_too_large' });
    await closed;
  });

  test('a chunked body over the cap errors after at most the cap', async () => {
    const server = await startServer((_req, res) => {
      for (let i = 0; i < 10; i += 1) res.write(Buffer.alloc(CAP / 4));
      res.end();
    });
    const response = await testClient([server.port], {
      maxResponseBytes: CAP,
    }).fetch(server.url);
    const { bytes, error } = await drain(response);
    expect(error).toMatchObject({ code: 'response_too_large' });
    expect(bytes).toBeLessThanOrEqual(CAP);
  });

  test.each([
    ['chunked', false],
    ['with a Content-Length', true],
  ])('a body of exactly the cap succeeds (%s)', async (_name, sized) => {
    const server = await startServer((_req, res) => {
      if (!sized) res.write(Buffer.alloc(1));
      res.end(Buffer.alloc(sized ? CAP : CAP - 1));
    });
    const response = await testClient([server.port], {
      maxResponseBytes: CAP,
    }).fetch(server.url);
    expect((await response.arrayBuffer()).byteLength).toBe(CAP);
  });

  test.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', fastBrotliCompressSync],
  ])(
    'a %s bomb that decodes to 10 MiB is response_too_large',
    async (encoding, compress) => {
      const bomb = compress(Buffer.alloc(10 * 1024 * 1024));
      expect(bomb.length).toBeLessThan(CAP);
      const server = await startServer((_req, res) => {
        res.writeHead(200, {
          'content-encoding': encoding,
          'content-length': String(bomb.length),
        });
        res.end(bomb);
      });
      const response = await testClient([server.port], {
        maxResponseBytes: CAP,
      }).fetch(server.url);
      const { bytes, error } = await drain(response);
      expect(error).toMatchObject({ code: 'response_too_large' });
      expect(bytes).toBeLessThanOrEqual(CAP);
    },
  );

  test('a HEAD response may announce a large Content-Length', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(CAP + 1) });
      res.end();
    });
    const response = await testClient([server.port], {
      maxResponseBytes: CAP,
    }).fetch(server.url, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
  });

  test.each([204, 304])('a %i has no body', async (status) => {
    const server = await startServer((_req, res) => {
      res.writeHead(status);
      res.end();
    });
    const response = await testClient([server.port]).fetch(server.url);
    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
  });

  test('a status a Response cannot hold is a GuardError', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(999);
      res.end();
    });
    await expect(
      testClient([server.port]).fetch(server.url),
    ).rejects.toMatchObject({
      name: 'GuardError',
      code: 'connect_failed',
    });
  });
});

describe('time', () => {
  const TIMEOUT = 300;
  /** Fails if `work` is still running `timeoutMs` plus 500 ms from now. */
  function inTime<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_done, fail) => {
      timer = setTimeout(() => {
        fail(new Error('too slow'));
      }, TIMEOUT + 500);
    });
    return Promise.race([work, late]).finally(() => {
      clearTimeout(timer);
    });
  }

  test('no headers gives timeout', async () => {
    const server = await startServer(() => undefined);
    await expect(
      inTime(
        testClient([server.port], { timeoutMs: TIMEOUT }).fetch(server.url),
      ),
    ).rejects.toMatchObject({ code: 'timeout', hop: 0, origin: server.url });
  });

  test('a stalled body gives timeout', async () => {
    const server = await startServer((_req, res) => {
      res.write('partial');
    });
    const response = await testClient([server.port], {
      timeoutMs: TIMEOUT,
    }).fetch(server.url);
    await expect(inTime(response.text())).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  test('a body nobody reads until later still times out', async () => {
    const server = await startServer((_req, res) => res.end('all of it'));
    const response = await testClient([server.port], {
      timeoutMs: TIMEOUT,
    }).fetch(server.url);
    await new Promise((done) => setTimeout(done, TIMEOUT + 100));
    await expect(response.text()).rejects.toMatchObject({ code: 'timeout' });
  });

  test('the total covers all hops', async () => {
    const server = await startServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(302, { location: '/again' });
        res.end();
      }, 200);
    });
    await expect(
      inTime(
        testClient([server.port], {
          timeoutMs: TIMEOUT,
          maxRedirects: 10,
        }).fetch(server.url),
      ),
    ).rejects.toMatchObject({ code: 'timeout', hop: 1 });
  });

  test('the total covers a DNS lookup that never answers', async () => {
    const client = testClient(
      [],
      { timeoutMs: TIMEOUT },
      () => new Promise(() => undefined),
    );
    await expect(
      inTime(client.fetch('http://slow.test/')),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  test.each(['before headers', 'during the body'])(
    'a caller abort %s is an AbortError',
    async (when) => {
      const server = await startServer((_req, res) => {
        if (when === 'during the body') res.write('partial');
      });
      const caller = new AbortController();
      const fetching = testClient([server.port]).fetch(server.url, {
        signal: caller.signal,
      });
      let pending: Promise<unknown> = fetching;
      if (when === 'during the body') pending = (await fetching).text();
      setTimeout(() => {
        caller.abort();
      }, 50);
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    },
  );

  test('an already aborted signal, on init or on the Request, never connects', async () => {
    const server = await startServer();
    const client = testClient([server.port]);
    const signal = AbortSignal.abort();
    await expect(client.fetch(server.url, { signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(
      client.fetch(new Request(server.url, { signal })),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(server.connections).toBe(0);
  });
});

test('connect refused gives connect_failed with the system code', async () => {
  const port = await closedPort();
  await expect(
    testClient([port]).fetch(`http://127.0.0.1:${String(port)}/`),
  ).rejects.toMatchObject({
    code: 'connect_failed',
    syscode: 'ECONNREFUSED',
  });
});

describe('options', () => {
  test.each([
    ['timeoutMs', [0, 300_001, 1.5, Number.NaN]],
    ['connectTimeoutMs', [0, 60_001, 2.5]],
    ['maxResponseBytes', [0, 1_073_741_825, Infinity]],
    ['maxRedirects', [-1, 11, 0.5]],
    ['userAgent', ['', 'a\r\nb', 'a\tb', 'é', 'a\x7f']],
  ] as const)('out-of-range %s throws RangeError', (key, values) => {
    for (const value of values) {
      expect(() => createGuardedClient({ ...OPTIONS, [key]: value })).toThrow(
        RangeError,
      );
    }
  });

  test.each([
    { timeoutMs: 1, connectTimeoutMs: 1, maxResponseBytes: 1, maxRedirects: 0 },
    {
      timeoutMs: 300_000,
      connectTimeoutMs: 60_000,
      maxResponseBytes: 1_073_741_824,
      maxRedirects: 10,
    },
  ])('the bounds themselves are accepted: %j', (bounds) => {
    expect(() => createGuardedClient({ ...OPTIONS, ...bounds })).not.toThrow();
  });
});

describe('request bodies and headers', () => {
  test.each([
    ['a ReadableStream', new ReadableStream()],
    ['a Blob', new Blob(['x'])],
  ])('%s body gives unsupported_body', async (_name, body) => {
    const server = await startServer();
    await expect(
      testClient([server.port]).fetch(server.url, {
        method: 'POST',
        body: body as never,
      }),
    ).rejects.toMatchObject({ code: 'unsupported_body' });
    expect(server.connections).toBe(0);
  });

  test('a body on a GET gives unsupported_body', async () => {
    const server = await startServer();
    await expect(
      testClient([server.port]).fetch(server.url, { body: 'x' }),
    ).rejects.toMatchObject({
      code: 'unsupported_body',
    });
  });

  test('a used Request body gives unsupported_body', async () => {
    const server = await startServer();
    const request = new Request(server.url, { method: 'POST', body: 'x' });
    await request.text();
    await expect(
      testClient([server.port]).fetch(request),
    ).rejects.toMatchObject({ code: 'unsupported_body' });
  });

  test('integrity is refused rather than ignored', async () => {
    const server = await startServer();
    await expect(
      testClient([server.port]).fetch(server.url, { integrity: 'sha256-x' }),
    ).rejects.toThrow(TypeError);
    expect(server.connections).toBe(0);
  });
});

test.each(['HTTP_PROXY', 'HTTPS_PROXY'])(
  '%s and NODE_USE_ENV_PROXY are ignored: requests go to the target',
  async (variable) => {
    const proxy = await startServer();
    proxy.requests.length = 0;
    const target = await startServer();
    // A fresh process, because Node reads these variables at startup.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_USE_ENV_PROXY: '1',
      NODE_OPTIONS: '',
      NO_PROXY: '',
      no_proxy: '',
      [variable]: proxy.url,
      [variable.toLowerCase()]: proxy.url,
      TARGET_URL: `${variable === 'HTTP_PROXY' ? 'http' : 'https'}://proxied.test:${String(target.port)}/`,
      TARGET_PORT: String(target.port),
    };
    const child = spawn(
      process.execPath,
      [
        '--conditions=@tactus/source',
        fileURLToPath(new URL('fixtures/proxied-fetch.ts', import.meta.url)),
      ],
      { env, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let output = '';
    child.stdout.on('data', (data: Buffer) => (output += data.toString()));
    await new Promise((done) => child.once('close', done));
    // The target speaks plain HTTP, so the https request fails in TLS, after reaching it.
    expect(output).toBe(variable === 'HTTP_PROXY' ? '200' : 'connect_failed');
    expect(target.connections).toBe(1);
    expect(proxy.connections).toBe(0);
  },
  30_000,
);

test('an already aborted signal on a URL the guard refuses leaves no unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', record);
  try {
    const signal = AbortSignal.abort();
    const client = testClient([]);
    for (const url of ['http://10.0.0.1/', 'http://[', 'http://localhost/']) {
      await expect(client.fetch(url, { signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
    }
    await new Promise((done) => setTimeout(done, 20));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', record);
  }
});

test('a caller abort stops a Request body that never ends', async () => {
  const server = await startServer();
  const caller = new AbortController();
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    body: new ReadableStream(),
    duplex: 'half',
    signal: caller.signal,
  };
  const request = new Request(server.url, init);
  setTimeout(() => {
    caller.abort();
  }, 50);
  await expect(testClient([server.port]).fetch(request)).rejects.toMatchObject({
    name: 'AbortError',
  });
});
