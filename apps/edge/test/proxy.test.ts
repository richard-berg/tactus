import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import worker from '../src/index.ts';

const site = 'https://web.example.test';
const api = 'https://api.example.test';
const env = {
  API_ORIGIN: api,
  EDGE_SECRET: 'synthetic-only-edge-credential-123456',
};
const upstream = vi.fn<(target: URL, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  upstream.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function forwarded() {
  expect(upstream).toHaveBeenCalledTimes(1);
  const call = upstream.mock.calls[0];
  if (!call) throw new Error('missing upstream request');
  // Exercise the Web Request constructor too, including its streaming upload checks.
  return new Request(...call);
}

test('forwards health with the original query, auth and verified IP', async () => {
  const path = '/api/v1/health?q=a%2Fb+%20&q=two&empty=';
  const req = new Request(site + path, {
    headers: { 'CF-Connecting-IP': '192.0.2.7' },
  });
  const res = await worker.fetch(req, env);
  expect(res.status).toBe(204);
  const sent = forwarded();
  expect(sent.url).toBe(api + path);
  expect(sent.method).toBe('GET');
  expect(sent.body).toBeNull();
  expect(sent.cache).toBe('no-store');
  expect(sent.headers.get('x-tactus-edge-auth')).toBe(env.EDGE_SECRET);
  expect(sent.headers.get('x-tactus-client-ip')).toBe('192.0.2.7');
});

test('streams a binary upload and preserves cancellation', async () => {
  const controller = new AbortController();
  const bytes = new Uint8Array([0, 1, 254, 255]);
  const req = new Request(site + '/api/v1/files', {
    method: 'PATCH',
    body: bytes,
    signal: controller.signal,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  await worker.fetch(req, env);
  expect(req.bodyUsed).toBe(false);
  expect(upstream.mock.calls[0]?.[1].body).toBe(req.body);
  const sent = forwarded();
  expect(sent.method).toBe('PATCH');
  expect(sent.headers.get('Content-Type')).toBe('application/octet-stream');
  expect(new Uint8Array(await sent.arrayBuffer())).toEqual(bytes);
  controller.abort();
  expect(sent.signal.aborted).toBe(true);
});

test('replaces spoofed trust headers and preserves session, CSRF and API fields', async () => {
  const original = {
    authorization: 'Bearer synthetic',
    cookie: '__Host-tactus_session=synthetic',
    origin: site,
    'sec-fetch-site': 'same-origin',
    'tactus-as-of': '2026-11-01T12:00:00Z',
    'idempotency-key': 'synthetic',
  };
  const req = new Request(site + '/api/v1/session', {
    headers: {
      ...original,
      Host: 'outside.example.test',
      'X-Tactus-Edge-Auth': 'untrusted',
      'X-Tactus-Client-IP': '198.51.100.2',
      'CF-Connecting-IP': '2001:db8::7',
      'CF-Ray': 'untrusted',
      'cf-other': 'untrusted',
      'X-Forwarded-For': '198.51.100.2',
      'x-forwarded-host': 'outside.example.test',
      'X-Forwarded-Other': 'untrusted',
      Forwarded: 'for=198.51.100.2',
      'X-Real-IP': '198.51.100.2',
      'True-Client-IP': '198.51.100.2',
      'Proxy-Authorization': 'untrusted',
      Connection: 'keep-alive, x-tactus-edge-auth',
      'Keep-Alive': 'timeout=5',
      'Transfer-Encoding': 'chunked',
      'Content-Length': '9',
    },
  });
  req.headers.append('x-tactus-edge-auth', 'duplicate');
  req.headers.append('x-tactus-client-ip', '198.51.100.3');

  await worker.fetch(req, env);
  expect(Object.fromEntries(forwarded().headers)).toEqual({
    ...original,
    'x-tactus-edge-auth': env.EDGE_SECRET,
    'x-tactus-client-ip': '2001:db8::7',
  });
});

test.each([
  undefined,
  '',
  'invalid',
  '192.0.2.1, 192.0.2.2',
  '2001:db8::1%local',
])(
  'omits the client IP when Cloudflare supplies no single address (%s)',
  async (value) => {
    const req = new Request(site + '/api/v1/session', {
      headers: { 'X-Tactus-Client-IP': '198.51.100.2' },
    });
    if (value !== undefined) req.headers.set('cf-connecting-ip', value);
    await worker.fetch(req, env);
    const sent = forwarded();
    expect(sent.headers.has('x-tactus-client-ip')).toBe(false);
    expect(sent.headers.has('cf-connecting-ip')).toBe(false);
  },
);

test.each([301, 302, 303, 307, 308])(
  'returns %i without following it or combining cookies',
  async (status) => {
    const location = 'https://outside.example.test/elsewhere';
    const cookies = [
      '__Host-a=synthetic; Path=/; Secure; HttpOnly; SameSite=Lax',
      '__Host-b=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure',
    ];
    const response = new Response('upstream body', {
      status,
      headers: { location },
    });
    for (const value of cookies) response.headers.append('Set-Cookie', value);
    upstream.mockResolvedValueOnce(response);
    const result = await worker.fetch(new Request(site + '/api/start'), env);
    expect(forwarded().redirect).toBe('manual');
    expect(result).toBe(response);
    expect(result.headers.get('Location')).toBe(location);
    expect(result.headers.getSetCookie()).toEqual(cookies);
    expect(result.bodyUsed).toBe(false);
  },
);

test.each([
  '/api/',
  '/api//outside.example.test/path',
  '/api/%2f%2foutside.example.test/%5C',
  '/api/https://outside.example.test?next=//another.example.test',
])('only the configured authority can receive %s', async (path) => {
  const req = new Request('https://untrusted.example.test' + path, {
    headers: { host: 'outside.example.test' },
  });
  await worker.fetch(req, { ...env, API_ORIGIN: api + ':8443/' });
  expect(forwarded().url).toBe(api + ':8443' + path);
});

test.each([
  '/',
  '/o/choir/rehearsals',
  '/api',
  '/apiary',
  '/API/v1/health',
  '/%61pi/v1/health',
  '/api%2fv1/health',
  '//outside.example.test/api/v1/health',
  '/api/%2e%2e//outside.example.test',
  '/?path=/api/v1/health',
])(
  'direct invocation outside /api/* never contacts the origin (%s)',
  async (path) => {
    const res = await worker.fetch(new Request(site + path), env);
    expect(res.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  },
);

async function expectBadGateway(res: Response) {
  expect(res.status).toBe(502);
  expect(Object.fromEntries(res.headers)).toEqual({
    'cache-control': 'no-store',
  });
  expect(await res.text()).toBe('');
}

test.each([
  '',
  'not a URL',
  'http://api.example.test',
  'http://localhost',
  '//api.example.test',
  'https:api.example.test',
  'https://user:password@api.example.test',
  'https://@api.example.test',
  'https://api.example.test\\@outside.example.test',
  'https://api.example.test:0',
  'https://api.example.test:65536',
  'https://%61pi.example.test',
  api + ' ',
  api + '\n',
  api + '?',
  api + '#',
  api + '/?query',
  api + '/#fragment',
  api + '/prefix',
  api + '//',
  api + '/.',
  api + '/prefix/%2e%2e',
])('fails closed on an invalid HTTPS origin (%j)', async (API_ORIGIN) => {
  const req = new Request(site + '/api/v1/health');
  await expectBadGateway(await worker.fetch(req, { ...env, API_ORIGIN }));
  expect(upstream).not.toHaveBeenCalled();
});

test.each(['', 'x'.repeat(31), env.EDGE_SECRET + ',', env.EDGE_SECRET + '\n'])(
  'rejects a malformed edge credential without calling the origin',
  async (EDGE_SECRET) => {
    const req = new Request(site + '/api/v1/session');
    await expectBadGateway(await worker.fetch(req, { ...env, EDGE_SECRET }));
    expect(upstream).not.toHaveBeenCalled();
  },
);

test.each(['API_ORIGIN', 'EDGE_SECRET'])(
  'rejects a missing %s binding',
  async (name) => {
    const incomplete = { ...env };
    Reflect.deleteProperty(incomplete, name);
    const req = new Request(site + '/api/v1/session');
    await expectBadGateway(await worker.fetch(req, incomplete));
    expect(upstream).not.toHaveBeenCalled();
  },
);

test('a failed fetch exposes no upstream diagnostic, URL or credential', async () => {
  const req = new Request(site + '/api/v1/session?q=synthetic');
  upstream.mockRejectedValueOnce(new Error(req.url + env.EDGE_SECRET));
  await expectBadGateway(await worker.fetch(req, env));
  expect(upstream).toHaveBeenCalledTimes(1);
});
