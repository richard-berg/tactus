import { decodeMime } from '@tactus/mail/testing';
import { dbTest } from '@tactus/test-db';
import { SYNTHETIC_NOW, withNow } from '@tactus/test-db/fixtures';
import { expect, test, vi } from 'vitest';
import {
  jsonPost,
  mountFixtures,
  setup,
  setupWithDb,
  validNested,
} from './fixtures/app.ts';
import { sessionCookieFor } from './fixtures/auth.ts';
import { PROBLEM_CONTENT_TYPE, problemTypeUri } from './problems.ts';

const appOrigin = 'https://jointactus.test';
const evil = 'https://evil.example';
const path = '/api/v1/fixtures/nested';
const login = '/api/v1/auth/email-code';
const session = '/api/v1/session';
const theme = 'theme=dark';

test.each([
  [theme, appOrigin, 'same-origin', 200],
  [theme, appOrigin, undefined, 200],
  [theme, undefined, 'same-origin', 200],
  [theme, undefined, undefined, 403],
  [theme, evil, 'cross-site', 403],
  [theme, evil, undefined, 403],
  [theme, evil, 'same-origin', 403],
  [theme, appOrigin, 'same-site', 403],
  [theme, appOrigin, 'cross-site', 403],
  [theme, appOrigin, 'none', 403],
  [theme, 'null', undefined, 403],
  [theme, 'https://jointactus.test:8000', undefined, 403],
  [theme, 'http://jointactus.test', undefined, 403],
  [theme, 'https://other.jointactus.test', undefined, 403],
  [theme, '', undefined, 403],
  ['', undefined, undefined, 403],
  [undefined, evil, 'cross-site', 200],
  [undefined, undefined, undefined, 200],
] as const)(
  'POST cookie=%s origin=%s site=%s gives %i',
  async (cookie, origin, site, status) => {
    const { app } = setup(appOrigin);
    mountFixtures(app);
    const req = jsonPost(path, validNested);
    if (cookie !== undefined) req.headers.set('Cookie', cookie);
    else if (origin !== undefined)
      req.headers.set('Authorization', 'Bearer synthetic');
    if (origin !== undefined) req.headers.set('Origin', origin);
    if (site !== undefined) req.headers.set('Sec-Fetch-Site', site);
    expect((await app.request(req)).status).toBe(status);
  },
);

test.each(['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'])(
  '%s with cross-site cookie',
  async (method) => {
    const { app } = setup();
    const res = await app.request('/api/v1/health', {
      method,
      headers: { cookie: theme, origin: evil, 'Sec-Fetch-Site': 'cross-site' },
    });
    if (['GET', 'HEAD', 'OPTIONS'].includes(method))
      expect(res.status).not.toBe(403);
    else expect(res.status).toBe(403);
  },
);

test.each([0, 2 ** 21])(
  'rejects before validation, parsing and session lookup (%i bytes)',
  async (size) => {
    const { app, deps, logs } = setup();
    mountFixtures(app);
    const connect = vi.spyOn(deps.pool, 'connect');
    const req = jsonPost(path, { pad: 'x'.repeat(size) });
    req.headers.set('Cookie', '__Host-tactus_session=synthetic');
    req.headers.set('Origin', 'https://marker-25.example');
    req.headers.set('Sec-Fetch-Site', 'marker-25-site');
    const res = await app.request(req);
    expect(res.status).toBe(403);
    expect(res.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const id = res.headers.get('X-Request-Id');
    expect(id).toBeTruthy();
    expect(await res.json()).toEqual({
      type: problemTypeUri('cross-site-request'),
      title: 'Cross-site request rejected',
      status: 403,
      detail: 'This request must come from the Tactus web app.',
      instance: 'urn:uuid:' + String(id),
    });
    expect(req.bodyUsed).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(logs.records()).toEqual([]);
  },
);

function sessionCookie(response: Response, secure: boolean, clearing = false) {
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(1);
  const [pair, ...attributes] = (cookies[0] ?? '').split(/;\s*/);
  if (!pair) throw new Error('Expected a session cookie');
  expect(pair.split('=')[0]).toBe(
    secure ? '__Host-tactus_session' : 'tactus_session',
  );
  expect(attributes).toContain('Path=/');
  expect(attributes.includes('Secure')).toBe(secure);
  expect(attributes.some((a) => /^domain=/i.test(a))).toBe(false);
  if (clearing) expect(attributes).toContain('Max-Age=0');
  else {
    expect(attributes).toContain('HttpOnly');
    expect(attributes).toContain('SameSite=Lax');
  }
  return pair;
}

for (const origin of [appOrigin, 'http://localhost:8080']) {
  dbTest(
    'login CSRF, session and clearing attributes for ' + origin,
    async ({ freshDb }) => {
      const db = await freshDb.migrator();
      const id = '01920000-0000-7000-8000-000000007101';
      const email = 'operator@example.test';
      await withNow(db, () =>
        db.query(
          `insert into person (id, given_name, family_name, login_email, hide_declined_events)
       values ($1,'Synthetic','Operator',$2,false)`,
          [id, email],
        ),
      );
      vi.useFakeTimers({
        toFake: ['Date'],
        now: SYNTHETIC_NOW.epochMilliseconds,
      });
      try {
        const { app, mail } = setupWithDb(freshDb, undefined, origin);
        function post(url: string, body: unknown, from?: string) {
          const req = jsonPost(url, body);
          req.headers.delete('Sec-Fetch-Site');
          if (from !== undefined) req.headers.set('Origin', from);
          return app.request(req);
        }
        expect((await post(login, { email })).status).toBe(403);
        expect((await post(login, { email }, evil)).status).toBe(403);
        expect(mail.sent).toHaveLength(0);
        expect((await post(login, { email }, origin)).status).toBe(202);
        const message = mail.sent[0];
        if (!message) throw new Error('Expected synthetic mail');
        const code = (await decodeMime(message.raw)).text.match(
          /\b\d{6}\b/,
        )?.[0];
        if (!code) throw new Error('Expected synthetic code');
        const verify = login + '/verify';
        expect((await post(verify, { email, code }, evil)).status).toBe(403);
        const signed = await post(verify, { email, code }, origin);
        expect(signed.status).toBe(200);
        const secure = origin === appOrigin;
        const cookie = sessionCookie(signed, secure);
        const logout = (value: string, from: string) =>
          app.request(session, {
            method: 'DELETE',
            headers: { cookie: value, origin: from },
          });
        const cleared = await logout(cookie, origin);
        expect(cleared.status).toBe(204);
        sessionCookie(cleared, secure, true);
        const other = await sessionCookieFor(app, id);
        expect((await logout(other, evil)).status).toBe(403);
        expect((await logout(other, origin)).status).toBe(204);
      } finally {
        vi.useRealTimers();
      }
    },
  );
}
