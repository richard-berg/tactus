// Error hygiene: no URL path, query, fragment, userinfo, or response body in any GuardError.
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { AppError } from '@tactus/observability';
import { describe, expect, test } from 'vitest';
import { GuardError, type GuardErrorCode } from './index.ts';
import { closedPort, startServer, testClient } from './fixtures/server.ts';

const planted = {
  path: canary('path'),
  query: canary('query'),
  fragment: canary('fragment'),
  user: canary('user'),
  password: canary('password'),
  body: canary('body'),
};
const suffix = `/${planted.path}?q=${planted.query}#${planted.fragment}`;

async function failure(work: Promise<Response>): Promise<GuardError> {
  try {
    const response = await work;
    await response.text();
  } catch (error) {
    if (error instanceof GuardError) return error;
    throw error;
  }
  throw new Error('expected a GuardError');
}

function check(error: GuardError, code: GuardErrorCode, origin: string): void {
  expect(error.code).toBe(code);
  expect(error.origin).toBe(origin);
  expect(error).toBeInstanceOf(AppError);
  expect('cause' in error).toBe(false);
  expectNoCanaries(
    [error, String(error), error.message, error.stack, JSON.stringify(error)],
    Object.values(planted),
  );
}

describe('a GuardError never echoes the URL or a response body', () => {
  test('blocked address', async () => {
    check(
      await failure(testClient([]).fetch(`http://10.0.0.1${suffix}`)),
      'blocked_address',
      'http://10.0.0.1',
    );
  });

  test('blocked host', async () => {
    check(
      await failure(testClient([]).fetch(`http://localhost:81${suffix}`)),
      'blocked_host',
      'http://localhost:81',
    );
  });

  test('credentials', async () => {
    const url = `http://${planted.user}:${planted.password}@example.test${suffix}`;
    check(
      await failure(testClient([]).fetch(url)),
      'credentials_in_url',
      'http://example.test',
    );
  });

  test('a credentialed Request URL, which the Request constructor itself refuses', () => {
    expect(() => new Request(`https://${planted.user}@example.test/`)).toThrow(
      TypeError,
    );
  });

  test('too many redirects, with a body on each hop', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(302, { location: suffix });
      res.end(planted.body);
    });
    const error = await failure(
      testClient([server.port]).fetch(server.url + suffix),
    );
    check(error, 'too_many_redirects', server.url);
  });

  test('a redirect with a body to a blocked address', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(302, { location: `http://10.0.0.1${suffix}` });
      res.end(planted.body);
    });
    check(
      await failure(testClient([server.port]).fetch(server.url + suffix)),
      'blocked_address',
      'http://10.0.0.1',
    );
  });

  test.each([true, false])('too large (Content-Length: %s)', async (sized) => {
    const server = await startServer((_req, res) => {
      const body = planted.body.repeat(10);
      if (!sized) res.write(body);
      res.end(sized ? body : '');
    });
    const client = testClient([server.port], { maxResponseBytes: 64 });
    check(
      await failure(client.fetch(server.url + suffix)),
      'response_too_large',
      server.url,
    );
  });

  test('timeout, with a partial body', async () => {
    const server = await startServer((_req, res) => {
      res.write(planted.body);
    });
    const client = testClient([server.port], { timeoutMs: 100 });
    check(
      await failure(client.fetch(server.url + suffix)),
      'timeout',
      server.url,
    );
  });

  test('connect refused', async () => {
    const port = await closedPort();
    const origin = `http://127.0.0.1:${String(port)}`;
    check(
      await failure(testClient([port]).fetch(origin + suffix)),
      'connect_failed',
      origin,
    );
  });

  test('a malformed response that quotes the body', async () => {
    const server = await startServer((req) => {
      req.socket.end(`${planted.body} is not HTTP\r\n\r\n`);
    });
    check(
      await failure(testClient([server.port]).fetch(server.url + suffix)),
      'connect_failed',
      server.url,
    );
  });

  test('a connection cut mid-body', async () => {
    const server = await startServer((req, res) => {
      res.write(planted.body);
      setTimeout(() => req.socket.destroy(), 20);
    });
    check(
      await failure(testClient([server.port]).fetch(server.url + suffix)),
      'connect_failed',
      server.url,
    );
  });

  test('DNS failure', async () => {
    const client = testClient([], {}, () =>
      Promise.reject(Object.assign(new Error(suffix), { code: 'ENOTFOUND' })),
    );
    check(
      await failure(client.fetch(`http://gone.test${suffix}`)),
      'dns_failure',
      'http://gone.test',
    );
  });

  test('a code that is not a system code is dropped', async () => {
    const client = testClient([], {}, () =>
      Promise.reject(Object.assign(new Error('x'), { code: planted.path })),
    );
    const error = await failure(client.fetch(`http://gone.test${suffix}`));
    check(error, 'dns_failure', 'http://gone.test');
    expect(error.syscode).toBeUndefined();
  });

  test('invalid URL', async () => {
    const error = await failure(testClient([]).fetch(`http://[${suffix}`));
    expect(error.origin).toBeUndefined();
    expect(error.code).toBe('invalid_url');
    expectNoCanaries([error, String(error)], Object.values(planted));
  });
});

test('an invalid header value is not echoed', async () => {
  const value = `${canary('header')}\nx`;
  const error: unknown = await testClient([])
    .fetch('http://10.0.0.1/', { headers: { authorization: value } })
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(TypeError);
  expectNoCanaries(error, [value.slice(0, -2)]);
});
