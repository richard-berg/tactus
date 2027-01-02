import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { expect, test, vi } from 'vitest';
import { createApp, MAX_BODY_BYTES } from './app.ts';
import { FIXED_INSTANT, request, setup } from './fixtures/app.ts';
import { PROBLEM_CONTENT_TYPE, problemTypeUri } from './problems.ts';

const secret = canary('edge-secret');
const wrong = canary('edge-header');
const header = 'X-Tactus-Edge-Auth';
const cookie = '__Host-tactus_session=synthetic';
const spec = '/api/v1/openapi.json';
const health = '/api/v1/health';

function locked() {
  const { deps } = setup();
  const connect = vi.spyOn(deps.pool, 'connect');
  // Include access records so a second log on a rejected request fails the test.
  const logs = captureLogs();
  const app = createApp({
    ...deps,
    auth: { ...deps.auth, edgeSecret: secret },
    logger: createLogger({
      clock: deps.clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    }),
  });
  return { app, connect, logs };
}

async function expectForbidden(res: Response) {
  expect(res.status).toBe(403);
  expect(res.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  const id = res.headers.get('X-Request-Id');
  expect(id).toBeTruthy();
  expect(await res.json()).toEqual({
    type: problemTypeUri('forbidden'),
    title: 'Forbidden',
    status: 403,
    instance: 'urn:uuid:' + String(id),
  });
}

test.each([undefined, '', 'short', wrong, secret.toUpperCase(), secret + 'x'])(
  'rejects a missing or incorrect edge credential',
  async (value) => {
    const { app } = locked();
    const headers = new Headers();
    if (value !== undefined) headers.set(header, value);
    await expectForbidden(await app.request(spec, { headers }));
  },
);

test.each([
  ['/dev/mail', 'GET'],
  ['/api/v1/auth/email-code', 'POST'],
  ['/api/v1/auth/email-code/verify', 'POST'],
  ['/api/_sentry', 'POST'],
])(
  'a reviewer credential cannot unlock a direct request to %s',
  async (path, method) => {
    const { app, logs, connect } = locked();
    const grant = canary('review-grant');
    const req = request(path + '?grant=' + grant, {
      method,
      headers: {
        Authorization: 'Bearer ' + grant,
        Cookie: '__Host-review=' + grant,
        Referer: 'https://preview.example.test/?grant=' + grant,
        'X-Forwarded-Host': 'staging.jointactus.com',
        'Sec-Fetch-Site': 'same-origin',
      },
      ...(method === 'POST' ? { body: grant } : {}),
    });
    const res = await app.request(req);
    await expectForbidden(res);
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(req.bodyUsed).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expectNoCanaries(
      [logs.records(), Object.fromEntries(res.headers)],
      [grant],
    );
  },
);

test('rejects duplicate fields before CSRF and body parsing', async () => {
  const { app } = locked();
  const req = request('/api/v1/auth/email-code', {
    method: 'POST',
    headers: { [header]: secret, 'Content-Type': 'application/json' },
    body: '{',
  });
  req.headers.append('x-tactus-edge-auth', secret);
  await expectForbidden(await app.request(req));
  expect(req.bodyUsed).toBe(false);
});

test('rejects even a same-origin request before applying the body limit', async () => {
  const { app } = locked();
  const body = 'x'.repeat(MAX_BODY_BYTES + 1);
  const req = request('/api/v1/auth/email-code', {
    method: 'POST',
    headers: {
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      'Content-Length': String(body.length),
    },
    body,
  });
  await expectForbidden(await app.request(req));
  expect(req.bodyUsed).toBe(false);
});

test('rejects before session lookup and logs only the route pattern once', async () => {
  const { app, logs, connect } = locked();
  const id = canary('path');
  const query = canary('query');
  const res = await app.request(`/api/v1/orgs/${id}/me?q=${query}`, {
    headers: { [header]: wrong, Cookie: cookie },
  });
  await expectForbidden(res);
  expect(connect).not.toHaveBeenCalled();
  expect(logs.records()).toEqual([
    {
      level: 'warn',
      time: FIXED_INSTANT,
      msg: 'edge auth rejected',
      route: '/api/v1/orgs/:orgId/me',
    },
  ]);
  expectNoCanaries(logs.text(), [secret, wrong, id, query]);
});

test('protects unknown paths without logging them', async () => {
  const { app, logs } = locked();
  const path = canary('unknown');
  await expectForbidden(await app.request('/' + path));
  expect(logs.records()).toMatchObject([{ route: 'unmatched' }]);
  expectNoCanaries(logs.text(), [secret, path]);
});

test('a matching credential admits requests and leaves session authentication in place', async () => {
  const { app, logs } = locked();
  const headers = { [header]: secret };
  expect((await app.request(spec, { headers })).status).toBe(200);
  expect((await app.request('/api/v1/session', { headers })).status).toBe(401);
  expect(logs.records()).toMatchObject([
    { msg: 'request' },
    { msg: 'request' },
  ]);
  expectNoCanaries(logs.text(), [secret]);
});

test('public GET health probes ignore session cookies', async () => {
  const { app, logs, connect } = locked();
  expect((await app.request(health)).status).toBe(200);
  const res = await app.request(health + '?probe=1', {
    headers: { Cookie: cookie },
  });
  expect(await res.json()).toEqual({ status: 'ok' });
  expect(res.headers.has('Set-Cookie')).toBe(false);
  expect(connect).not.toHaveBeenCalled();
  expect(logs.records()).toEqual([]);
});

test.each([
  ['HEAD', health],
  ['POST', health],
  ['OPTIONS', health],
  ['GET', health + '/'],
  ['GET', health + 'z'],
  ['GET', '/api/v1/%68ealth'],
  ['GET', '/api/docs'],
])('requires edge auth for %s %s', async (method, path) => {
  const { app } = locked();
  expect((await app.request(path, { method })).status).toBe(403);
});

test('without the setting, missing or incorrect credentials have no effect', async () => {
  const { app, logs } = setup();
  expect((await app.request(spec)).status).toBe(200);
  const res = await app.request('/api/docs', { headers: { [header]: wrong } });
  expect(res.status).toBe(200);
  expect(logs.records()).toEqual([]);
});
