import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test, vi } from 'vitest';
import { guardPreview, previewLink } from '../src/preview-access.ts';

const start = Temporal.Instant.from('2027-01-02T00:00:00Z');
const scope = { pr: 42, instance: '01920000-0000-7000-8000-000000000001' };
const subject = '01920000-0000-7000-8000-000000000002';
const other = '01920000-0000-7000-8000-000000000003';
const target = {
  ...scope,
  origin: 'https://pr-42.preview.example.test',
  repository: 'tactus-project/tactus',
  sameRepository: true,
  open: true,
  synthetic: true,
  mail: 'capture',
};
const session = {
  ...scope,
  subject,
  active: true,
  expiresAt: start.add({ hours: 96 }),
};
const access = {
  ...scope,
  subject,
  kind: 'reviewer',
  revoked: false,
  issuedAt: start,
};
const allowed = { target, session, access };
const paths = [
  '/',
  '/o/example',
  '/assets/app.js',
  '/api/v1/health',
  '/api/v1/people',
  '/api/_sentry',
  '/dev/mail',
];
const request = (path: string, init?: RequestInit) =>
  new Request(target.origin + path, init);
function gateway(current: unknown, now = start) {
  return {
    wallClock: new FixedClock(now),
    lookup: vi
      .fn<(request: Request) => Promise<unknown>>()
      .mockResolvedValue(current),
    serve: vi
      .fn<(resource: typeof scope, req: Request) => Promise<Response>>()
      .mockImplementation(() =>
        Promise.resolve(new Response('synthetic preview')),
      ),
  };
}

test('every path and method needs a current verified entitlement, including assets, health and the inbox', async () => {
  for (const kind of ['contributor', 'agent']) {
    const member = { ...scope, subject, kind, authorized: true };
    const proxy = gateway({ ...allowed, access: member });
    for (const path of paths) {
      for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
        const req = request(path, {
          method,
          headers: {
            'x-forwarded-user': subject,
            'x-tactus-edge-auth': 'synthetic-only',
          },
        });
        const result = await guardPreview(req, proxy);
        expect(result.status).toBe(200);
        expect(result.headers.get('cache-control')).toBe('private, no-store');
        expect(proxy.serve).toHaveBeenLastCalledWith(
          scope,
          expect.any(Request),
        );
        proxy.lookup.mockResolvedValueOnce({
          ...allowed,
          access: { ...member, authorized: false },
        });
        const denied = await guardPreview(req, proxy);
        expect(denied.status).toBe(404);
        expect(await denied.text()).toBe('');
      }
    }
    expect(proxy.serve).toHaveBeenCalledTimes(paths.length * 4);
    expect(proxy.lookup).toHaveBeenCalledTimes(paths.length * 8);
  }
});

test('review link carries no authority, cannot bind a direct origin, and expires at exactly 72 hours', async () => {
  expect(previewLink(target)).toBe(target.origin + '/');
  for (const origin of [
    'https://pr-42---direct.run.app',
    'https://pr-42---direct.run.app.',
    target.origin + '/?invite=SYNTHETIC',
    target.origin + '/#SYNTHETIC',
    'https://SYNTHETIC@pr-42.preview.example.test',
    'http://pr-42.preview.example.test',
  ])
    expect(previewLink({ ...target, origin })).toBeNull();
  const end = start.add({ hours: 72 });
  for (const [now, status] of [
    [start.subtract({ nanoseconds: 1 }), 404],
    [start, 200],
    [end.subtract({ nanoseconds: 1 }), 200],
    [end, 404],
  ] as const) {
    const proxy = gateway(allowed, now);
    expect((await guardPreview(request('/dev/mail'), proxy)).status).toBe(
      status,
    );
  }
  const shorter = gateway(
    { ...allowed, access: { ...access, expiresAt: start.add({ minutes: 5 }) } },
    start.add({ minutes: 5 }),
  );
  expect((await guardPreview(request('/'), shorter)).status).toBe(404);
});

test('a cached session cannot survive revocation, closure, reopening, identity changes or late expiry', async () => {
  const proxy = gateway(allowed);
  const req = request('/');
  expect((await guardPreview(req, proxy)).status).toBe(200);
  for (const current of [
    null,
    { ...allowed, session: null },
    { ...allowed, session: { ...session, expiresAt: start } },
    { ...allowed, session: { ...session, active: false } },
    { ...allowed, session: { ...session, subject: other } },
    { ...allowed, session: { ...session, pr: 43 } },
    { ...allowed, access: { ...access, revoked: true } },
    { ...allowed, access: { ...access, pr: 43 } },
    { ...allowed, access: { ...access, instance: other } },
    { ...allowed, target: { ...target, open: false } },
    { ...allowed, target: { ...target, instance: other } },
    { ...allowed, target: { ...target, sameRepository: false } },
    { ...allowed, target: { ...target, synthetic: false } },
    { ...allowed, target: { ...target, mail: 'live' } },
  ]) {
    proxy.lookup.mockResolvedValueOnce(current);
    expect((await guardPreview(req, proxy)).status).toBe(404);
  }
  proxy.lookup.mockImplementationOnce(() => {
    proxy.wallClock = new FixedClock(start.add({ hours: 72 }));
    return Promise.resolve(allowed);
  });
  expect((await guardPreview(req, proxy)).status).toBe(404);
  expect(proxy.serve).toHaveBeenCalledTimes(1);
});

test('cross-PR and direct origin requests stay denied even with a valid session', async () => {
  const proxy = gateway(allowed);
  for (const host of [
    'pr-43.preview.example.test',
    'pr-42---direct.run.app',
    'pr-42---direct.run.app.',
    'pr-42.preview.example.test.evil.test',
  ]) {
    for (const path of paths) {
      const req = new Request('https://' + host + path, {
        headers: { 'x-forwarded-host': new URL(target.origin).host },
      });
      expect((await guardPreview(req, proxy)).status).toBe(404);
    }
  }
  expect(proxy.serve).not.toHaveBeenCalled();
});

test('keeps broker credentials outside PR code and blocks cache and service worker persistence', async () => {
  const proxy = gateway(allowed);
  const marker = 'SYNTHETIC-PRIVATE';
  const appCookie = '__Host-tactus_session=fixture';
  const req = request('/api/v1/synthetic?limit=2', {
    method: 'POST',
    body: 'fixture',
    headers: {
      cookie: '__Host-review=' + marker + '; ' + appCookie,
      authorization: 'Bearer ' + marker,
      referer: 'https://trusted.example.test/' + marker,
      'x-review-session': marker,
      origin: target.origin,
    },
  });
  proxy.serve.mockImplementationOnce(async (resource, incoming) => {
    const headers = new Headers({
      'cache-control': 'public',
      'cdn-cache-control': 'public',
      'cloudflare-cdn-cache-control': 'public',
      'surrogate-control': 'max-age=86400',
      'access-control-allow-origin': 'https://pr-43.preview.example.test',
      'access-control-allow-credentials': 'true',
      'referrer-policy': 'unsafe-url',
    });
    headers.append('Set-Cookie', '__Host-review=spoof');
    headers.append('Set-Cookie', appCookie);
    return new Response(
      JSON.stringify({
        resource,
        url: incoming.url,
        headers: [...incoming.headers],
        body: await incoming.text(),
      }),
      { headers },
    );
  });
  const result = await guardPreview(req, proxy);
  expect(await result.json()).toEqual({
    resource: scope,
    url: req.url,
    body: 'fixture',
    headers: [
      ['content-type', 'text/plain;charset=UTF-8'],
      ['cookie', appCookie],
      ['origin', target.origin],
    ],
  });
  expect(result.headers.getSetCookie()).toEqual([appCookie]);
  for (const name of [
    'cdn-cache-control',
    'cloudflare-cdn-cache-control',
    'surrogate-control',
    'access-control-allow-origin',
    'access-control-allow-credentials',
  ])
    expect(result.headers.has(name)).toBe(false);
  expect(result.headers.get('referrer-policy')).toBe('no-referrer');
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(result.headers.get('content-security-policy')).toContain(
    "worker-src 'none'",
  );
  const worker = request('/sw.js', { headers: { 'service-worker': 'script' } });
  expect((await guardPreview(worker, proxy)).status).toBe(404);
  expect(proxy.serve).toHaveBeenCalledTimes(1);
});

test('unexpected broker and dispatch failures disclose nothing', async () => {
  const proxy = gateway(allowed);
  const privateError = new Error('SYNTHETIC-PRIVATE');
  proxy.lookup.mockRejectedValueOnce(privateError);
  proxy.serve.mockRejectedValueOnce(privateError);
  for (let i = 0; i < 2; i++) {
    const result = await guardPreview(request('/'), proxy);
    expect(result.status).toBe(404);
    expect(await result.text()).toBe('');
    expect(JSON.stringify([...result.headers])).not.toContain(
      privateError.message,
    );
  }
  expect(proxy.serve).toHaveBeenCalledTimes(1);
});
