import { ChoirGeniusConfig } from '@tactus/domain';
import { canary } from '@tactus/observability/testing';
import { describe, expect, it } from 'vitest';
import { ImportError } from '../../framework/import-error.ts';
import {
  ACCOUNTS,
  BASE,
  COOKIE,
  LOGIN,
  LOGIN_HTML,
  LOGOUT,
  fakeCg,
  loginPage,
  redirect,
} from './fixtures/fake-cg.ts';
import {
  withChoirGeniusSession,
  type ChoirGeniusSession,
  type ChoirGeniusSessionContext,
} from './session.ts';

function fields(): URLSearchParams {
  return new URLSearchParams({
    class: 'AccountAccessTable',
    draw: '1',
    start: '0',
    length: '100',
    'columns[0][data]': 'whole_name',
    'search[value]': 'status="@any"',
    'search[regex]': 'false',
  });
}

function check(ctx: ChoirGeniusSessionContext): Promise<void> {
  return withChoirGeniusSession(ctx, () => Promise.resolve());
}

function page(ctx: ChoirGeniusSessionContext): Promise<string> {
  return withChoirGeniusSession(ctx, (session) => session.accounts(fields()));
}

async function failure(work: Promise<unknown>): Promise<ImportError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw new Error('Expected a sanitized import error', { cause: error });
  }

  throw new Error('Expected operation to fail');
}

describe('ChoirGenius configuration boundary', () => {
  it.each([BASE, `${BASE}/`])('accepts %s', (baseUrl) => {
    expect(
      ChoirGeniusConfig.safeParse({
        baseUrl,
        historyFrom: '2025-01-01',
      }).success,
    ).toBe(true);
  });

  it.each([
    'http://example-choir.choirgenius.com',
    'https://example.test',
    'https://choirgenius.com.evil.test',
    'https://admin@example-choir.choirgenius.com',
    'https://example-choir.choirgenius.com:443',
    'https://example-choir.choirgenius.com/user',
    'https://127.0.0.1',
    'https://exаmple-choir.choirgenius.com',
    'https://example-choir.choirgenius.com?next=elsewhere',
    'https://example-choir.choirgenius.com#fragment',
    'https://nested.example.choirgenius.com',
  ])('rejects %s', (baseUrl) => {
    expect(
      ChoirGeniusConfig.safeParse({
        baseUrl,
        historyFrom: '2025-01-01',
      }).success,
    ).toBe(false);
  });

  it('revalidates configuration before sending credentials', async () => {
    const fake = fakeCg();

    const error = await failure(
      check({
        ...fake.ctx,
        config: {
          ...fake.ctx.config,
          baseUrl: 'https://example.test',
        },
      }),
    );

    expect(error.code).toBe('blocked_address');
    expect(fake.calls).toHaveLength(0);
  });
});

describe('ChoirGenius authentication', () => {
  it('uses the captured hidden inputs and a manual credential POST', async () => {
    const fake = fakeCg({
      username: 'synthetic+admin@example.test',
      password: 'synthetic &+= password',
    });

    await check(fake.ctx);

    expect(fake.calls.map((call) => [call.method, call.url.pathname])).toEqual([
      ['GET', LOGIN],
      ['POST', LOGIN],
      ['GET', LOGOUT],
    ]);

    const post = fake.requests(LOGIN).find((call) => call.method === 'POST');
    if (post === undefined) throw new Error('Missing login POST');

    expect(Object.fromEntries(new URLSearchParams(post.body))).toEqual({
      name: fake.ctx.credentials.username,
      pass: fake.ctx.credentials.password,
      form_id: 'user_login',
      form_build_id: 'example-build',
    });

    expect(post.headers.get('content-type')).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(post.headers.get('cookie')).toBe('PRE=build');

    for (const call of fake.calls) {
      expect(call.redirect).toBe('manual');
      expect(call.signal).toBe(fake.ctx.signal);
      expect(call.url.origin).toBe(BASE);
      expect(call.url.search).toBe('');
    }

    expect(fake.loginAttempts).toBe(1);
  });

  it('never repeats a rejected password and still attempts logout', async () => {
    const fake = fakeCg();

    const error = await failure(
      check({
        ...fake.ctx,
        credentials: {
          ...fake.ctx.credentials,
          password: 'synthetic-wrong-password',
        },
      }),
    );

    expect(error.code).toBe('auth_failed');
    expect(error.retryable).toBe(false);
    expect(fake.loginAttempts).toBe(1);
    expect(fake.requests(LOGOUT)).toHaveLength(1);
    expect(fake.requests(ACCOUNTS)).toHaveLength(0);
  });

  it.each([
    { name: 'login form', reply: () => loginPage() },
    {
      name: 'redirect back to login',
      reply: () =>
        redirect('/user/login?destination=home', [`${COOKIE}=synthetic`]),
    },
    {
      name: 'redirect without session cookie',
      reply: () => redirect('/', ['OTHER=synthetic']),
    },
    {
      name: 'redirect with invalid session name',
      reply: () => redirect('/', ['SSESSxyz=synthetic']),
    },
    {
      name: 'redirect with deleted session',
      reply: () => redirect('/', [`${COOKIE}=gone; Max-Age=0`]),
    },
    {
      name: 'redirect without location',
      reply: () => new Response(null, { status: 302 }),
    },
    {
      name: 'ambiguous service failure',
      reply: () => new Response(null, { status: 503 }),
    },
    {
      name: 'successful status without redirect',
      reply: () =>
        new Response('Welcome', {
          headers: { 'set-cookie': `${COOKIE}=synthetic` },
        }),
    },
  ])('rejects $name without replaying credentials', async ({ reply }) => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === LOGIN && request.method === 'POST'
          ? reply()
          : response;
      },
    });

    expect((await failure(check(fake.ctx))).code).toBe('auth_failed');
    expect(fake.loginAttempts).toBe(1);
    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it('requires the captured login form before submitting credentials', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === LOGIN && request.method === 'GET'
          ? new Response('<form><input name="pass"></form>')
          : response;
      },
    });

    expect((await failure(check(fake.ctx))).code).toBe('auth_failed');
    expect(fake.loginAttempts).toBe(0);
  });

  it('does not submit unrelated hidden inputs or execute scripts', async () => {
    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname !== LOGIN || request.method !== 'GET') {
          return response;
        }

        return new Response(
          `<script>throw new Error("synthetic")</script>
           <form><input type="hidden" name="name" value="wrong"></form>
           ${LOGIN_HTML.replace(
             '</form>',
             '<input type="hidden" name="other" value="drop"></form>',
           )}`,
          { headers: response.headers },
        );
      },
    });

    await check(fake.ctx);

    const post = fake.calls.find((call) => call.method === 'POST');
    if (post === undefined) throw new Error('Missing login POST');

    expect(new URLSearchParams(post.body).has('other')).toBe(false);
  });
});

describe('ChoirGenius cookie and redirect confinement', () => {
  it('keeps only host-bound cookies and honors deletion', async () => {
    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname === LOGIN && request.method === 'POST') {
          response.headers.append(
            'set-cookie',
            'EXACT=ok; Domain=example-choir.choirgenius.com',
          );
          response.headers.append(
            'set-cookie',
            'WIDE=never; Domain=.choirgenius.com',
          );
          response.headers.append(
            'set-cookie',
            'OTHER=never; Domain=other.choirgenius.com',
          );
          response.headers.append(
            'set-cookie',
            'FOREIGN=never; Domain=example.test',
          );
          response.headers.append('set-cookie', 'PRE=gone; Max-Age=0');
          response.headers.append('set-cookie', 'TOKEN=a=b=c; Secure');
        }

        return response;
      },
    });

    await page(fake.ctx);

    const request = fake.requests(ACCOUNTS).at(0);
    const cookie = request?.headers.get('cookie') ?? '';

    expect(cookie).toContain(`${COOKIE}=synthetic-1`);
    expect(cookie).toContain('EXACT=ok');
    expect(cookie).toContain('TOKEN=a=b=c');
    expect(cookie).not.toContain('never');
    expect(cookie).not.toContain('PRE=');
  });

  it('rejects a wider-domain cookie as login evidence', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === LOGIN && request.method === 'POST'
          ? redirect('/', [`${COOKIE}=synthetic; Domain=.choirgenius.com`])
          : response;
      },
    });

    expect((await failure(check(fake.ctx))).code).toBe('auth_failed');
  });

  it.each([
    'https://other.choirgenius.com/',
    'https://example.test/',
    '//example.test/',
    'http://example-choir.choirgenius.com/',
    'https://example-choir.choirgenius.com:8443/',
    'https://user@example-choir.choirgenius.com/',
  ])('refuses a login redirect to %s', async (target) => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === LOGIN && request.method === 'POST'
          ? redirect(target, [`${COOKIE}=synthetic`])
          : response;
      },
    });

    expect((await failure(check(fake.ctx))).code).toBe('unexpected_response');
    expect(fake.loginAttempts).toBe(1);
    expect(fake.calls.every((call) => call.url.origin === BASE)).toBe(true);
  });

  it('never follows an account redirect to another host', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === ACCOUNTS
          ? redirect('https://other.choirgenius.com/user/login')
          : response;
      },
    });

    expect((await failure(page(fake.ctx))).code).toBe('unexpected_response');
    expect(fake.loginAttempts).toBe(1);
    expect(fake.requests(ACCOUNTS)).toHaveLength(1);
    expect(fake.calls.every((call) => call.url.origin === BASE)).toBe(true);
  });

  it('does not share cookies between runs', async () => {
    const fake = fakeCg();

    await check(fake.ctx);
    await check(fake.ctx);

    const initialRequests = fake
      .requests(LOGIN)
      .filter((request) => request.method === 'GET');

    expect(initialRequests).toHaveLength(2);

    for (const request of initialRequests) {
      expect(request.headers.has('cookie')).toBe(false);
    }
  });

  it.each(['../logout', '//example.test', '12?secret=1', '12/34', ''])(
    'rejects an unsafe profile identifier',
    async (uid) => {
      const fake = fakeCg();

      const error = await failure(
        withChoirGeniusSession(fake.ctx, (session) => session.profile(uid)),
      );

      expect(error.code).toBe('unexpected_response');
      expect(fake.calls).toHaveLength(3);
    },
  );
});

describe('ChoirGenius session renewal', () => {
  it.each(['redirect', 'form'])(
    'renews once after a login %s and replays the original request',
    async (mode) => {
      let attempts = 0;

      const fake = fakeCg({
        override(request, response) {
          if (request.url.pathname !== ACCOUNTS) return response;
          attempts += 1;

          if (attempts !== 1) return response;

          return mode === 'redirect'
            ? redirect('/user/login?destination=accounts')
            : loginPage();
        },
      });

      await expect(page(fake.ctx)).resolves.toContain('recordsFiltered');

      expect(fake.loginAttempts).toBe(2);
      expect(fake.requests(ACCOUNTS)).toHaveLength(2);

      const [first, second] = fake.requests(ACCOUNTS);

      expect(first?.body).toBe(fields().toString());
      expect(second?.body).toBe(first?.body);
      expect(second?.headers.get('cookie')).toContain('synthetic-2');
      expect(second?.headers.get('cookie')).not.toContain('synthetic-1');
      expect(fake.requests(LOGOUT)).toHaveLength(1);
    },
  );

  it('fails after a second session loss across separate operations', async () => {
    let attempts = 0;

    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname === ACCOUNTS) {
          attempts += 1;
          if (attempts === 1) return redirect(LOGIN);
        }

        if (request.url.pathname === '/user/42') return loginPage();

        return response;
      },
    });

    const error = await failure(
      withChoirGeniusSession(fake.ctx, async (session) => {
        await session.accounts(fields());
        await session.profile('42');
      }),
    );

    expect(error.code).toBe('auth_failed');
    expect(fake.loginAttempts).toBe(2);
    expect(fake.requests('/user/42')).toHaveLength(1);
    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it('does not retry rejected renewal credentials', async () => {
    let posts = 0;

    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname === LOGIN && request.method === 'POST') {
          posts += 1;
          if (posts === 2) return loginPage();
        }

        return request.url.pathname === ACCOUNTS ? redirect(LOGIN) : response;
      },
    });

    expect((await failure(page(fake.ctx))).code).toBe('auth_failed');
    expect(fake.loginAttempts).toBe(2);
    expect(fake.requests(ACCOUNTS)).toHaveLength(1);
  });
});

describe('ChoirGenius transport retries', () => {
  it.each([502, 503, 504])(
    'makes exactly three attempts for HTTP %i',
    async (status) => {
      const fake = fakeCg({
        override(request, response) {
          return request.url.pathname === ACCOUNTS
            ? new Response(null, { status })
            : response;
        },
      });

      const error = await failure(page(fake.ctx));

      expect(error.code).toBe('unreachable');
      expect(error.retryable).toBe(true);
      expect(fake.requests(ACCOUNTS).map((request) => request.at)).toEqual([
        1_000, 2_000, 6_000,
      ]);
      expect(fake.requests(LOGOUT)).toHaveLength(1);
    },
  );

  it.each(['connect_failed', 'dns_failure'])(
    'retries guard network failure %s twice',
    async (code) => {
      let attempts = 0;

      const fake = fakeCg({
        override(request, response) {
          if (request.url.pathname === ACCOUNTS) {
            attempts += 1;

            if (attempts <= 2) {
              throw Object.assign(new Error('Synthetic network failure'), {
                code,
              });
            }
          }

          return response;
        },
      });

      await expect(page(fake.ctx)).resolves.toContain('recordsFiltered');
      expect(fake.requests(ACCOUNTS).map((request) => request.at)).toEqual([
        1_000, 2_000, 6_000,
      ]);
    },
  );

  it('never replays a login POST after an ambiguous network failure', async () => {
    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname === LOGIN && request.method === 'POST') {
          throw Object.assign(new Error('Synthetic connection failure'), {
            code: 'connect_failed',
          });
        }

        return response;
      },
    });

    expect((await failure(check(fake.ctx))).code).toBe('unreachable');
    expect(fake.loginAttempts).toBe(1);
    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it.each([
    { header: '2', delay: 2_000 },
    { header: '999', delay: 60_000 },
    { header: '0', delay: 500 },
    { header: 'invalid', delay: 1_000 },
    { header: 'Thu, 01 Jan 1970 00:00:04 GMT', delay: 3_000 },
  ])('honors Retry-After $header', async ({ header, delay }) => {
    let attempts = 0;

    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname !== ACCOUNTS) return response;

        attempts += 1;

        return attempts === 1
          ? new Response(null, {
              status: 429,
              headers: { 'retry-after': header },
            })
          : response;
      },
    });

    await page(fake.ctx);

    expect(fake.requests(ACCOUNTS).map((request) => request.at)).toEqual([
      1_000,
      1_000 + delay,
    ]);
  });

  it('raises retryable rate_limited on the second 429', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === ACCOUNTS
          ? new Response(null, {
              status: 429,
              headers: { 'retry-after': '2' },
            })
          : response;
      },
    });

    const error = await failure(page(fake.ctx));

    expect(error.code).toBe('rate_limited');
    expect(error.retryable).toBe(true);
    expect(fake.requests(ACCOUNTS)).toHaveLength(2);
  });

  it.each([400, 401, 403, 404, 500, 501])(
    'does not retry HTTP %i',
    async (status) => {
      const fake = fakeCg({
        override(request, response) {
          return request.url.pathname === ACCOUNTS
            ? new Response(null, { status })
            : response;
        },
      });

      expect((await failure(page(fake.ctx))).code).toBe('unexpected_response');
      expect(fake.requests(ACCOUNTS)).toHaveLength(1);
    },
  );
});

describe('ChoirGenius guard and body limits', () => {
  it.each([
    { guard: 'invalid_url', expected: 'blocked_address' },
    { guard: 'blocked_scheme', expected: 'blocked_address' },
    { guard: 'credentials_in_url', expected: 'blocked_address' },
    { guard: 'blocked_host', expected: 'blocked_address' },
    { guard: 'blocked_address', expected: 'blocked_address' },
    { guard: 'redirect_not_allowed', expected: 'blocked_address' },
    { guard: 'too_many_redirects', expected: 'blocked_address' },
    { guard: 'response_too_large', expected: 'too_large' },
    { guard: 'timeout', expected: 'timeout' },
    { guard: 'unsupported_body', expected: 'unexpected_response' },
  ])('maps $guard without retaining its cause', async ({ guard, expected }) => {
    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname === ACCOUNTS) {
          throw Object.assign(new Error('Synthetic guard failure'), {
            code: guard,
          });
        }

        return response;
      },
    });

    const error = await failure(page(fake.ctx));

    expect(error.code).toBe(expected);
    expect(error.retryable).toBe(guard === 'timeout');
    expect(error.cause).toBeUndefined();
    expect(fake.requests(ACCOUNTS)).toHaveLength(1);
  });

  it.each([
    { guard: 'response_too_large', expected: 'too_large', retryable: false },
    { guard: 'timeout', expected: 'timeout', retryable: true },
  ])(
    'maps $guard raised during body consumption',
    async ({ guard, expected, retryable }) => {
      const fake = fakeCg({
        override(request, response) {
          if (request.url.pathname !== ACCOUNTS) return response;

          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.error(
                  Object.assign(new Error('Synthetic stream failure'), {
                    code: guard,
                  }),
                );
              },
            }),
          );
        },
      });

      const error = await failure(page(fake.ctx));

      expect(error).toMatchObject({ code: expected, retryable });
      expect(error.cause).toBeUndefined();
      expect(fake.requests(ACCOUNTS)).toHaveLength(1);
    },
  );

  it('rejects an oversized declared body before consuming it', async () => {
    let disposed = false;

    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname !== ACCOUNTS) return response;

        return new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              disposed = true;
            },
          }),
          { headers: { 'content-length': '8388609' } },
        );
      },
    });

    expect((await failure(page(fake.ctx))).code).toBe('too_large');
    expect(disposed).toBe(true);
  });

  it('counts streamed bytes independently of Content-Length', async () => {
    let disposed = false;

    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname !== ACCOUNTS) return response;

        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(8 * 1024 * 1024));
              controller.enqueue(new Uint8Array(1));
            },
            cancel() {
              disposed = true;
            },
          }),
        );
      },
    });

    expect((await failure(page(fake.ctx))).code).toBe('too_large');
    expect(disposed).toBe(true);
    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it('accepts exactly 8 MiB', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === ACCOUNTS
          ? new Response('x'.repeat(8 * 1024 * 1024))
          : response;
      },
    });

    expect((await page(fake.ctx)).length).toBe(8 * 1024 * 1024);
  });

  it('rejects invalid UTF-8 without retrying', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === ACCOUNTS
          ? new Response(new Uint8Array([0xc3, 0x28]))
          : response;
      },
    });

    expect((await failure(page(fake.ctx))).code).toBe('unexpected_response');
    expect(fake.requests(ACCOUNTS)).toHaveLength(1);
  });
});

describe('ChoirGenius scheduling and lifecycle', () => {
  it('serializes concurrent callers and spaces every request', async () => {
    const fake = fakeCg();

    await withChoirGeniusSession(fake.ctx, async (session) => {
      await Promise.all([
        session.accounts(fields()),
        session.profile('10'),
        session.profile('11'),
        session.profile('12'),
      ]);
    });

    expect(fake.maximumActive).toBe(1);
    expect(fake.calls.map((call) => call.at)).toEqual([
      0, 500, 1_000, 1_500, 2_000, 2_500, 3_000,
    ]);

    expect(fake.calls.map((call) => call.url.pathname)).toEqual([
      LOGIN,
      LOGIN,
      ACCOUNTS,
      '/user/10',
      '/user/11',
      '/user/12',
      LOGOUT,
    ]);
  });

  it('waits for body consumption before starting the next request', async () => {
    let finish: (() => void) | undefined;
    let started: (() => void) | undefined;

    const bodyStarted = new Promise<void>((resolve) => {
      started = resolve;
    });

    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname !== ACCOUNTS) return response;

        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              finish = () => {
                controller.enqueue(new TextEncoder().encode('{}'));
                controller.close();
              };
              started?.();
            },
          }),
        );
      },
    });

    const run = withChoirGeniusSession(fake.ctx, async (session) => {
      await Promise.all([session.accounts(fields()), session.profile('42')]);
    });

    await bodyStarted;

    expect(fake.requests('/user/42')).toHaveLength(0);

    if (finish === undefined) throw new Error('Missing stream completion');

    finish();
    await run;

    expect(fake.requests('/user/42')).toHaveLength(1);
  });

  it('accounts for time already elapsed on the injected clock', async () => {
    const fake = fakeCg();

    await withChoirGeniusSession(fake.ctx, async (session) => {
      await session.accounts(fields());
      fake.advance(350);
      await session.profile('42');
    });

    expect(fake.sleeps).toContain(150);
    expect(fake.requests('/user/42').at(0)?.at).toBe(1_500);
  });

  it('does not start a pre-aborted run', async () => {
    const fake = fakeCg();
    fake.controller.abort();

    expect((await failure(check(fake.ctx))).code).toBe('cancelled');
    expect(fake.calls).toHaveLength(0);
  });

  it('stops between pages without starting another request', async () => {
    const fake = fakeCg();

    const error = await failure(
      withChoirGeniusSession(fake.ctx, async (session) => {
        await session.accounts(fields());
        fake.controller.abort();
        await session.accounts(fields());
      }),
    );

    expect(error.code).toBe('cancelled');
    expect(fake.requests(ACCOUNTS)).toHaveLength(1);
    expect(fake.requests(LOGOUT)).toHaveLength(0);
  });

  it('interrupts a pending injected backoff without a real timer', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === ACCOUNTS
          ? new Response(null, { status: 503 })
          : response;
      },
    });

    const ctx: ChoirGeniusSessionContext = {
      ...fake.ctx,
      sleep(ms) {
        if (ms !== 1_000) return fake.ctx.sleep(ms);

        fake.controller.abort();
        return new Promise<void>(() => {});
      },
    };

    expect((await failure(page(ctx))).code).toBe('cancelled');
    expect(fake.requests(ACCOUNTS)).toHaveLength(1);
  });

  it('preserves a callback failure when logout also fails', async () => {
    const fake = fakeCg({
      override(request, response) {
        if (request.url.pathname === LOGOUT) {
          throw new Error('Synthetic logout failure');
        }

        return response;
      },
    });

    const error = await failure(
      withChoirGeniusSession(fake.ctx, () =>
        Promise.reject(new ImportError('unexpected_response')),
      ),
    );

    expect(error.code).toBe('unexpected_response');
    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it('ignores logout failures after successful work', async () => {
    const fake = fakeCg({
      override(request, response) {
        return request.url.pathname === LOGOUT
          ? new Response(null, { status: 503 })
          : response;
      },
    });

    await expect(
      withChoirGeniusSession(fake.ctx, () => Promise.resolve(42)),
    ).resolves.toBe(42);

    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it('rejects use of a session after its callback returns', async () => {
    const fake = fakeCg();
    let retained: ChoirGeniusSession | undefined;

    await withChoirGeniusSession(fake.ctx, (session) => {
      retained = session;
      return Promise.resolve();
    });

    if (retained === undefined) throw new Error('Missing session');

    expect((await failure(retained.profile('42'))).code).toBe(
      'unexpected_response',
    );
    expect(fake.requests('/user/42')).toHaveLength(0);
  });
});

describe('ChoirGenius error confidentiality', () => {
  it('discards credentials, profile values and raw transport causes', async () => {
    const username = canary('username');
    const password = canary('password');
    const profile = canary('profile');

    const fake = fakeCg({
      username,
      password,
      override(request, response) {
        if (request.url.pathname === ACCOUNTS) {
          const error = Object.assign(
            new Error('Synthetic transport failure'),
            {
              code: 'blocked_address',
              cause: { username, password, profile },
              responseBody: profile,
            },
          );

          throw error;
        }

        return response;
      },
    });

    const error = await failure(page(fake.ctx));

    expect(error.code).toBe('blocked_address');
    expect(error.cause).toBeUndefined();

    const rendered = [
      error.message,
      error.stack ?? '',
      JSON.stringify(error),
    ].join('\n');

    for (const secret of [username, password, profile]) {
      expect(rendered).not.toContain(secret);
    }

    for (const request of fake.calls) {
      expect(request.url.href).not.toContain(username);
      expect(request.url.href).not.toContain(password);

      if (request.url.pathname !== LOGIN) {
        expect(request.body).not.toContain(username);
        expect(request.body).not.toContain(password);
      }
    }

    // The adapter's context excludes log entirely. It has no logging sink.
  });

  it('sanitizes an arbitrary callback failure and logs out', async () => {
    const profile = canary('profile');
    const fake = fakeCg();

    const error = await failure(
      withChoirGeniusSession(fake.ctx, () => {
        return Promise.reject(
          Object.assign(new Error('Synthetic parser failure'), {
            profile,
          }),
        );
      }),
    );

    expect(error.code).toBe('unexpected_response');
    expect(JSON.stringify(error)).not.toContain(profile);
    expect(error.cause).toBeUndefined();
    expect(fake.requests(LOGOUT)).toHaveLength(1);
  });

  it('does not expose an arbitrary abort reason', async () => {
    const secret = canary('secret');
    const fake = fakeCg();

    fake.controller.abort(secret);

    const error = await failure(check(fake.ctx));

    expect(error.code).toBe('cancelled');
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(error.cause).toBeUndefined();
  });
});

it('refuses a partial document even if the response body looks complete', async () => {
  const fake = fakeCg({
    override: (request, response) =>
      request.url.pathname === ACCOUNTS
        ? new Response('{}', { status: 206 })
        : response,
  });
  expect((await failure(page(fake.ctx))).code).toBe('unexpected_response');
});

it('does not submit credentials again on a partial login page', async () => {
  const fake = fakeCg({
    override: (request, response) =>
      request.url.pathname === ACCOUNTS
        ? new Response(LOGIN_HTML, { status: 206 })
        : response,
  });
  expect((await failure(page(fake.ctx))).code).toBe('unexpected_response');
  expect(fake.loginAttempts).toBe(1);
});

it('does not post credentials when a login challenge is missing its controls', async () => {
  const fake = fakeCg({
    override: (request, response) =>
      request.url.pathname === LOGIN && request.method === 'GET'
        ? new Response(LOGIN_HTML.replace('name="pass"', 'name="other"'))
        : response,
  });
  expect((await failure(check(fake.ctx))).code).toBe('auth_failed');
  expect(fake.loginAttempts).toBe(0);
});
it('does not renew on a partial login form in a successful data document', async () => {
  const fake = fakeCg({
    override: (request, response) =>
      request.url.pathname === ACCOUNTS
        ? new Response('<form id="user-login"></form>')
        : response,
  });
  expect((await failure(page(fake.ctx))).code).toBe('auth_failed');
  expect(fake.loginAttempts).toBe(1);
});
