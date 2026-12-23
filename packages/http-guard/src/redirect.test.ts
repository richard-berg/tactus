import { describe, expect, test } from 'vitest';
import type { GuardedRequestInit } from './index.ts';
import { startServer, testClient, type TestServer } from './fixtures/server.ts';

/** Server A redirects `/go` to `location`; everything else answers 'ok'. */
function redirecting(location: () => string, status = 302) {
  return startServer((req, res) => {
    if (req.url !== '/go') return res.end('ok');
    res.writeHead(status, {
      location: location(),
      'set-cookie': ['a=1', 'b=2'],
    });
    return res.end('moved');
  });
}

describe('a redirect to a blocked target', () => {
  test.each([
    [
      'another loopback port',
      (_a: TestServer, b: TestServer) => `${b.url}/`,
      'blocked_address',
    ],
    [
      'localhost',
      (a: TestServer) => `http://localhost:${String(a.port)}/`,
      'blocked_host',
    ],
    [
      'the metadata address',
      () => 'http://169.254.169.254/latest/meta-data/',
      'blocked_address',
    ],
    [
      'the mapped metadata address',
      () => 'http://[::ffff:a9fe:a9fe]/',
      'blocked_address',
    ],
    [
      'a scheme-relative metadata address',
      () => '//169.254.169.254/',
      'blocked_address',
    ],
    ['another scheme', () => 'file:///etc/passwd', 'blocked_scheme'],
    [
      'userinfo',
      (a: TestServer) => `http://u:p@127.0.0.1:${String(a.port)}/`,
      'credentials_in_url',
    ],
    ['an unparseable URL', () => 'http://[', 'invalid_url'],
  ])('%s', async (_name, target, code) => {
    const b = await startServer();
    let location = '';
    const a = await redirecting(() => location);
    location = target(a, b);
    await expect(
      testClient([a.port]).fetch(`${a.url}/go`),
    ).rejects.toMatchObject({ code, hop: 1 });
    expect(b.connections).toBe(0);
    expect(a.requests).toHaveLength(1);
  });
});

test('maxRedirects hops succeed and one more gives too_many_redirects', async () => {
  const server = await startServer((req, res) => {
    const n = Number(req.url?.slice(1));
    if (n === 0) return res.end('done');
    res.writeHead(302, { location: `/${String(n - 1)}` });
    return res.end();
  });
  const client = testClient([server.port], { maxRedirects: 3 });
  expect(await (await client.fetch(`${server.url}/3`)).text()).toBe('done');
  await expect(client.fetch(`${server.url}/4`)).rejects.toMatchObject({
    code: 'too_many_redirects',
    hop: 4,
  });
});

test('maxRedirects 0 follows nothing', async () => {
  const server = await redirecting(() => '/ok');
  await expect(
    testClient([server.port], { maxRedirects: 0 }).fetch(`${server.url}/go`),
  ).rejects.toMatchObject({ code: 'too_many_redirects', hop: 1 });
});

async function followed(status: number, init: GuardedRequestInit | Request) {
  const server = await redirecting(() => '/next', status);
  const client = testClient([server.port]);
  const url = `${server.url}/go`;
  const response =
    init instanceof Request
      ? await client.fetch(new Request(url, init))
      : await client.fetch(url, init);
  await response.text();
  const [first, second] = server.requests;
  if (!first || !second) throw new Error('expected two requests');
  return { first, second };
}

const BYTES = new Uint8Array([0, 1, 2, 255, 10, 13]);
const BINARY = {
  method: 'POST',
  body: BYTES,
  headers: { 'content-type': 'application/x-test' },
};

describe('method and body', () => {
  test.each([307, 308])(
    '%i replays a POST body byte for byte',
    async (status) => {
      const { first, second } = await followed(status, BINARY);
      for (const seen of [first, second]) {
        expect(seen.method).toBe('POST');
        expect([...seen.body]).toEqual([...BYTES]);
        expect(seen.headers['content-type']).toBe('application/x-test');
      }
    },
  );

  test.each([301, 302, 303])(
    '%i turns a POST into a GET with no body',
    async (status) => {
      const { second } = await followed(status, BINARY);
      expect(second.method).toBe('GET');
      expect(second.body).toHaveLength(0);
      expect(second.headers['content-type']).toBeUndefined();
      expect(second.headers['content-length']).toBeUndefined();
    },
  );

  test('303 turns a PUT into a GET, and keeps a HEAD', async () => {
    expect(
      (await followed(303, { method: 'PUT', body: 'x' })).second.method,
    ).toBe('GET');
    expect((await followed(303, { method: 'HEAD' })).second.method).toBe(
      'HEAD',
    );
  });

  test.each([301, 302])('%i keeps a PUT and its body', async (status) => {
    const { second } = await followed(status, { method: 'PUT', body: 'x' });
    expect(second.method).toBe('PUT');
    expect(second.body.toString()).toBe('x');
  });

  test('a lowercase post is a POST', async () => {
    expect(
      (await followed(302, { method: 'post', body: 'x' })).second.method,
    ).toBe('GET');
  });

  test('a Request input with a body is replayed on a 307', async () => {
    const request = new Request('http://unused.test/', {
      method: 'POST',
      body: 'from request',
    });
    const { second } = await followed(307, request);
    expect(second.method).toBe('POST');
    expect(second.body.toString()).toBe('from request');
    expect(second.headers['content-type']).toBe('text/plain;charset=UTF-8');
  });

  test('a URLSearchParams body is sent form-encoded on both hops', async () => {
    const { second } = await followed(307, {
      method: 'POST',
      body: new URLSearchParams({ a: 'b c' }),
    });
    expect(second.body.toString()).toBe('a=b+c');
    expect(second.headers['content-type']).toBe(
      'application/x-www-form-urlencoded;charset=UTF-8',
    );
  });
});

describe('headers', () => {
  const secrets = {
    authorization: 'Bearer t',
    cookie: 'c=1',
    'proxy-authorization': 'Basic x',
    'x-other': 'kept',
  };

  test.each([
    ['b.test', undefined],
    ['a.test', 'kept'],
  ])('a redirect from a.test to %s', async (host, kept) => {
    let port = 0;
    const server = await redirecting(
      () => `http://${host}:${String(port)}/next`,
    );
    port = server.port;
    await testClient([port]).fetch(`http://a.test:${String(port)}/go`, {
      headers: secrets,
    });
    const headers = server.requests[1]?.headers;
    expect(headers?.['x-other']).toBe('kept');
    expect(headers?.authorization).toBe(kept && secrets.authorization);
    expect(headers?.cookie).toBe(kept && secrets.cookie);
    expect(headers?.['proxy-authorization']).toBe(
      kept && secrets['proxy-authorization'],
    );
    expect(server.requests[0]?.headers.authorization).toBe(
      secrets.authorization,
    );
  });

  test('User-Agent is the client’s on every hop, and a caller cannot set Host', async () => {
    const server = await redirecting(() => '/next');
    await testClient([server.port]).fetch(`${server.url}/go`, {
      headers: {
        'user-agent': 'caller',
        host: 'evil.test',
        'content-length': '999',
      },
    });
    for (const seen of server.requests) {
      expect(seen.headers['user-agent']).toBe('tactus-test/1.0');
      expect(seen.headers.host).toBe(`127.0.0.1:${String(server.port)}`);
      expect(seen.headers['content-length']).toBeUndefined();
    }
    expect(server.requests).toHaveLength(2);
  });

  test.each([
    ['content-length', '999'],
    ['transfer-encoding', 'chunked'],
    ['connection', 'close'],
    ['keep-alive', 'timeout=9'],
    ['expect', '100-continue'],
    ['upgrade', 'h2c'],
    ['te', 'trailers'],
    ['trailer', 'x-late'],
  ])('a caller’s %s is dropped, and the request works', async (name, value) => {
    const server = await startServer();
    const response = await testClient([server.port]).fetch(server.url, {
      method: 'POST',
      body: 'x',
      headers: { [name]: value },
    });
    expect(response.status).toBe(200);
    expect(server.requests[0]?.headers[name]).not.toBe(value);
    expect(server.requests[0]?.body.toString()).toBe('x');
  });

  test('no cookie jar: a Set-Cookie is not sent back', async () => {
    const server = await redirecting(() => '/next');
    await testClient([server.port]).fetch(`${server.url}/go`);
    expect(server.requests[1]?.headers.cookie).toBeUndefined();
  });
});

describe('redirect modes and the response', () => {
  test('manual returns the 302 with Location and Set-Cookie readable', async () => {
    const server = await redirecting(() => 'http://169.254.169.254/x');
    const response = await testClient([server.port]).fetch(`${server.url}/go`, {
      redirect: 'manual',
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('http://169.254.169.254/x');
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(response.redirected).toBe(false);
    expect(await response.text()).toBe('moved');
  });

  test('a Request’s own redirect mode is honored', async () => {
    const server = await redirecting(() => '/next');
    const response = await testClient([server.port]).fetch(
      new Request(`${server.url}/go`, { redirect: 'manual' }),
    );
    expect(response.status).toBe(302);
  });

  test('error gives redirect_not_allowed', async () => {
    const server = await redirecting(() => '/next');
    await expect(
      testClient([server.port]).fetch(`${server.url}/go`, {
        redirect: 'error',
      }),
    ).rejects.toMatchObject({ code: 'redirect_not_allowed', hop: 0 });
    expect(server.requests).toHaveLength(1);
  });

  test('url is the final URL and redirected says whether a redirect was followed', async () => {
    const server = await redirecting(() => '/next?x=1');
    const client = testClient([server.port]);
    const after = await client.fetch(`${server.url}/go#frag`);
    expect(after).toBeInstanceOf(Response);
    expect(after.url).toBe(`${server.url}/next?x=1`);
    expect(after.redirected).toBe(true);
    expect(after.clone().url).toBe(after.url);
    expect(after.clone().redirected).toBe(true);
    const direct = await client.fetch(`${server.url}/direct`);
    expect(direct.url).toBe(`${server.url}/direct`);
    expect(direct.redirected).toBe(false);
  });
});
