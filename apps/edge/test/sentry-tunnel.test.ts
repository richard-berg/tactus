import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import worker from '../src/index.ts';

const endpoint = 'https://staging.jointactus.com/api/_sentry';
const grant = 'synthetic-reviewer-grant';
const preview = 'https://pr-42.preview.example.test';
const dsn = 'https://synthetic@ingest.example.test:8443/1234';
const api = {
  API_ORIGIN: 'https://api.example.test',
  EDGE_SECRET: 'synthetic-only-edge-credential-123456',
};
const env = { ...api, SENTRY_BROWSER_DSN: dsn };
const eventId = 'a'.repeat(32);
const sentAt = '2027-01-02T00:00:00.000Z';
const header = JSON.stringify({
  dsn: 'https://public@tunnel.invalid/0',
  event_id: eventId,
  sent_at: sentAt,
  trace: { baggage: grant },
  request: { url: preview + '/?grant=' + grant },
});
const body = header + '\n{"type":"event"}\n{}';
const limit = 200 * 1024;
const upstream = vi.fn<(target: URL, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  upstream.mockReset().mockResolvedValue(new Response('private diagnostic'));
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function post(
  payload: BodyInit | null = body,
  headers?: Record<string, string>,
) {
  const init = {
    method: 'POST',
    body: payload,
    duplex: 'half',
    headers: headers ?? {},
  };
  return new Request(
    endpoint + '?project=456&grant=' + grant + '#' + grant,
    init,
  );
}

test('rewrites only the header, preserving opaque bytes without client headers or API secrets', async () => {
  const payload = new Uint8Array([
    ...new TextEncoder().encode(header),
    10,
    0,
    255,
    10,
  ]);
  const request = post(payload, {
    Origin: 'https://staging.jointactus.com',
    Authorization: 'Bearer ' + grant,
    Cookie: '__Host-review=' + grant,
    Referer: preview + '/?grant=' + grant,
    'X-Review': grant,
    'CF-Connecting-IP': '192.0.2.3',
    'X-Tactus-Edge-Auth': 'synthetic',
    'Content-Type': 'text/plain',
  });
  const res = await worker.fetch(request, env);
  expect(res.status).toBe(200);
  expect(res.body).toBeNull();
  expect(upstream).toHaveBeenCalledTimes(1);
  const call = upstream.mock.calls[0];
  if (!call) throw new Error('missing upstream request');
  const sent = new Request(...call);
  expect(sent.url).toBe('https://ingest.example.test:8443/api/1234/envelope/');
  expect(sent.method).toBe('POST');
  expect(sent.redirect).toBe('manual');
  expect(sent.credentials).toBe('omit');
  expect(sent.referrerPolicy).toBe('no-referrer');
  expect(sent.cache).toBe('no-store');
  expect(Object.fromEntries(sent.headers)).toEqual({
    'content-type': 'application/x-sentry-envelope',
  });
  const bytes = new Uint8Array(await sent.arrayBuffer());
  expect(JSON.parse(new TextDecoder().decode(bytes.slice(0, -4)))).toEqual({
    event_id: eventId,
    sent_at: sentAt,
    dsn,
  });
  expect([...bytes.slice(-4)]).toEqual([10, 0, 255, 10]);
});

test.each([
  [preview, preview],
  ['https://pr-42---tactus-preview.example.run.app', preview],
  ['https://jointactus.com.example.test', preview],
  [
    'https://staging.jointactus.com:8443',
    'https://staging.jointactus.com:8443',
  ],
  ['http://jointactus.com', 'http://jointactus.com'],
  ['https://jointactus.com', preview],
  ['https://staging.jointactus.com', 'null'],
])(
  'drops %s from %s before reading an envelope, even with a binding',
  async (target, origin) => {
    const request = new Request(target + '/api/_sentry?grant=' + grant, {
      method: 'POST',
      headers: { Origin: origin, Cookie: '__Host-review=' + grant },
      body: body + grant,
    });
    const res = await worker.fetch(request, env);
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    expect(Object.fromEntries(res.headers)).toEqual({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    expect(request.bodyUsed).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  },
);

test('an absent DSN drops the request without reading the body or contacting the API', async () => {
  const request = post();
  expect((await worker.fetch(request, api)).status).toBe(204);
  expect(request.bodyUsed).toBe(false);
  expect(upstream).not.toHaveBeenCalled();
});

test.each(['GET', 'OPTIONS', 'PUT', 'DELETE', 'HEAD'])(
  '%s never falls through to the API',
  async (method) => {
    const result = await worker.fetch(new Request(endpoint, { method }), env);
    expect(result.status).toBe(405);
    expect(result.headers.get('Allow')).toBe('POST');
    expect(upstream).not.toHaveBeenCalled();
  },
);

test('trailing slashes cannot send an envelope to the API', async () => {
  const request = new Request(endpoint + '/', { body, method: 'POST' });
  expect((await worker.fetch(request, env)).status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
});

test.each([
  null,
  '',
  header,
  header + '\n',
  '\n{}',
  'oops\n{}',
  'null\n{}',
  body.replace(eventId, grant),
  body.replace(sentAt, grant),
  '{}\n{}',
  '{"dsn":"https://attacker@outside.example.test/1"}\n{}',
  new Uint8Array([
    ...new TextEncoder().encode(header.slice(0, -3)),
    255,
    34,
    125,
    10,
    0,
  ]),
])('rejects absent or malformed envelope headers (%#)', async (payload) => {
  const res = await worker.fetch(post(payload), env);
  expect(res.status).toBe(400);
  expect(res.body).toBeNull();
  expect(upstream).not.toHaveBeenCalled();
});

test('accepts exactly 200 KiB and rejects a single byte more, counting UTF-8 bytes', async () => {
  const full = body.padEnd(limit - 2, ' ') + 'é';
  expect((await worker.fetch(post(full), env)).status).toBe(200);
  expect((await worker.fetch(post(full + 'x'), env)).status).toBe(413);
  expect(upstream).toHaveBeenCalledTimes(1);
});

test('stops reading an oversized stream even when Content-Length lies', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.enqueue(new Uint8Array(limit));
    },
    cancel,
  });
  const res = await worker.fetch(post(stream, { 'Content-Length': '1' }), env);
  expect(res.status).toBe(413);
  expect(cancel).toHaveBeenCalledOnce();
  expect(upstream).not.toHaveBeenCalled();
});

test('rejects oversized Content-Length before reading the stream', async () => {
  const request = post(body, { 'Content-Length': String(limit + 1) });
  expect((await worker.fetch(request, env)).status).toBe(413);
  expect(request.bodyUsed).toBe(false);
  expect(upstream).not.toHaveBeenCalled();
});

test.each([
  '',
  'http://key@ingest.example.test/12',
  'https://ingest.example.test/1',
  'https://key:password@ingest.example.test/12',
  'https://key@outside.example.test@ingest.example.test/12',
  'https://key@ingest.example.test\\@outside.example.test/12',
  'https://key@%69ngest.example.test/12',
  'https://key@ingest.example.test:0/12',
  'https://key@ingest.example.test:65536/12',
  'https://public@tunnel.invalid/0',
  dsn + '/',
  dsn + '?',
  dsn + '#',
  dsn + '/%2e%2e/4',
  dsn + '\n',
  dsn + 'abc',
])('invalid ingest binding fails closed (%#)', async (SENTRY_BROWSER_DSN) => {
  const res = await worker.fetch(post(), { ...api, SENTRY_BROWSER_DSN });
  expect(res.status).toBe(502);
  expect(res.body).toBeNull();
  expect(upstream).not.toHaveBeenCalled();
});

test.each([302, 307, 429, 503])(
  'relays upstream status %i without redirects, cookies or diagnostics',
  async (status) => {
    upstream.mockResolvedValueOnce(
      new Response(dsn + grant, {
        status,
        headers: {
          Location: preview + '/?grant=' + grant,
          'Retry-After': '90',
          'Set-Cookie': 'sid=synthetic',
        },
      }),
    );
    const res = await worker.fetch(post(), env);
    expect(res.status).toBe(status);
    expect(res.body).toBeNull();
    expect(Object.fromEntries(res.headers)).toEqual({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      ...(status === 429 ? { 'retry-after': '90' } : {}),
    });
    expect(upstream).toHaveBeenCalledTimes(1);
  },
);

test('a 429 cannot reflect a grant via Retry-After', async () => {
  upstream.mockResolvedValueOnce(
    new Response(grant, { status: 429, headers: { 'Retry-After': grant } }),
  );
  const res = await worker.fetch(post(), env);
  expect(res.status).toBe(429);
  expect(res.headers.has('Retry-After')).toBe(false);
  expect(res.body).toBeNull();
});

test('a failed transport returns an empty 502 without logging diagnostics', async () => {
  const diagnostic = vi.fn();
  vi.stubGlobal('console', {
    log: diagnostic,
    warn: diagnostic,
    info: diagnostic,
    error: diagnostic,
    debug: diagnostic,
  });
  upstream.mockRejectedValueOnce(new Error(dsn + grant));
  const res = await worker.fetch(post(), env);
  expect(diagnostic).not.toHaveBeenCalled();
  expect(res.status).toBe(502);
  expect(res.body).toBeNull();
  expect(Object.fromEntries(res.headers)).toEqual({
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  });
  expect(upstream).toHaveBeenCalledTimes(1);
});
