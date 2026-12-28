import { Temporal } from '@tactus/clock';
import { ChoirGeniusConfig, ChoirGeniusCredentials } from '@tactus/domain';
import { Hono } from 'hono';
import type { GuardedHttp } from '../../../framework/connector.ts';
import type { ChoirGeniusSessionContext } from '../session.ts';

export const BASE = 'https://example-choir.choirgenius.com';
export const LOGIN = '/user/login';
export const LOGOUT = '/user/logout';
export const ACCOUNTS = '/g4datatables_ajax_data_router';
export const COOKIE = 'SSESS00000000000000000000000000000000';

export const LOGIN_HTML = `
  <form action="/user/login" method="post" id="user-login">
    <div>
      <input type="hidden" name="form_build_id" value="example-build">
      <input type="hidden" name="form_id" value="user_login">
      <input type="text" name="name">
      <input type="password" name="pass">
      <input type="submit" name="op" value="Log in">
    </div>
  </form>
`;

export interface Exchange {
  url: URL;
  method: string;
  headers: Headers;
  body: string;
  at: number;
  signal: AbortSignal;
  redirect: string | undefined;
}

interface Options {
  schedule?: {
    respond: (
      request: Exchange,
      response: Response,
      sessionNumber: number,
    ) => Response;
  };
  username?: string;
  password?: string;
  override?(
    request: Exchange,
    response: Response,
  ): Response | Promise<Response>;
}

export function redirect(
  location: string,
  cookies: readonly string[] = [],
): Response {
  const headers = new Headers({ location });

  for (const cookie of cookies) headers.append('set-cookie', cookie);

  return new Response(null, { status: 302, headers });
}

export function loginPage(): Response {
  return new Response(LOGIN_HTML, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

export function fakeCg(options: Options = {}) {
  const app = new Hono();
  const controller = new AbortController();
  const calls: Exchange[] = [];
  const sleeps: number[] = [];

  let now = 0;
  let active = 0;
  let maximumActive = 0;
  let loginAttempts = 0;
  let session = '';

  const clock = {
    now: () => Temporal.Instant.fromEpochMilliseconds(now),
  };

  const credentials = ChoirGeniusCredentials.parse({
    username: options.username ?? 'synthetic-admin',
    password: options.password ?? 'synthetic-password',
  });

  app.get(LOGIN, () => {
    const response = loginPage();
    response.headers.append('set-cookie', 'PRE=build; Path=/; Secure');
    return response;
  });

  app.post(LOGIN, async (c) => {
    loginAttempts += 1;

    const fields = new URLSearchParams(await c.req.text());
    const cookies = c.req.header('cookie') ?? '';

    if (
      !c.req
        .header('content-type')
        ?.startsWith('application/x-www-form-urlencoded') ||
      fields.get('name') !== credentials.username ||
      fields.get('pass') !== credentials.password ||
      fields.get('form_id') !== 'user_login' ||
      fields.get('form_build_id') !== 'example-build' ||
      !cookies.split('; ').includes('PRE=build')
    ) {
      return loginPage();
    }

    session = `synthetic-${String(loginAttempts)}`;

    return redirect(`${BASE}/`, [
      `${COOKIE}=${session}; Path=/; Secure; HttpOnly`,
    ]);
  });

  app.get(LOGOUT, () => {
    session = '';
    return new Response(null, { status: 204 });
  });

  app.use('*', async (c, next) => {
    const cookies = (c.req.header('cookie') ?? '').split('; ');

    if (session === '' || !cookies.includes(`${COOKIE}=${session}`)) {
      return redirect(LOGIN);
    }

    await next();
  });

  // Transport probes only. Account rendering and parsing belong elsewhere.
  app.post(ACCOUNTS, () => Response.json({ data: [], recordsFiltered: '0' }));

  app.get(
    '/user/:uid',
    () =>
      new Response('<main>synthetic profile</main>', {
        headers: { 'content-type': 'text/html' },
      }),
  );

  const http: GuardedHttp = {
    async fetch(input, init = {}) {
      const url = new URL(input);
      const signal = init.signal;

      if (signal === undefined) {
        throw new Error('Missing request signal');
      }

      const body =
        typeof init.body === 'string'
          ? init.body
          : init.body instanceof URLSearchParams
            ? init.body.toString()
            : init.body instanceof Uint8Array
              ? new TextDecoder().decode(init.body)
              : '';

      const request: Exchange = {
        url,
        method: init.method ?? 'GET',
        headers: new Headers(init.headers),
        body,
        at: now,
        signal,
        redirect: init.redirect,
      };

      calls.push(request);

      if (url.origin !== BASE) {
        throw new Error('Unexpected request origin');
      }

      active += 1;
      maximumActive = Math.max(maximumActive, active);

      try {
        // No listening server, DNS resolution, dispatcher or socket.
        const baseResponse = await app.request(url.href, {
          method: request.method,
          headers: request.headers,
          signal,
          redirect: 'manual',
          ...(request.method === 'POST' ? { body } : {}),
        });

        const response =
          options.schedule?.respond(request, baseResponse, loginAttempts) ??
          baseResponse;
        if (options.override !== undefined) {
          return await options.override(request, response);
        }

        return response;
      } finally {
        active -= 1;
      }
    },
  };

  const ctx: ChoirGeniusSessionContext = {
    config: ChoirGeniusConfig.parse({
      baseUrl: BASE,
      historyFrom: '2025-01-01',
    }),
    credentials,
    clock,
    signal: controller.signal,
    http,
    sleep(ms) {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
  };

  return {
    ctx,
    controller,
    calls,
    sleeps,

    get loginAttempts() {
      return loginAttempts;
    },

    get maximumActive() {
      return maximumActive;
    },

    requests(path: string) {
      return calls.filter((call) => call.url.pathname === path);
    },

    advance(ms: number) {
      now += ms;
    },
  };
}
