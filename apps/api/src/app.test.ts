import { describe, expect, test } from 'vitest';
import { MAX_BODY_BYTES } from './app.ts';
import type { RequestContext } from './context.ts';
import {
  FIXED_INSTANT,
  jsonPost,
  mountFixtures,
  ODD_KEY,
  request,
  SENTINEL,
  setup,
  VALID_ID,
  validNested,
} from './fixtures/app.ts';
import { ProblemSchema, problemTypeUri, type ProblemSlug } from './problems.ts';

const UUIDV7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fixtureApp() {
  const env = setup();
  mountFixtures(env.app);
  return env;
}

/** Asserts a problem response and returns its parsed body. */
async function expectProblem(res: Response, slug: ProblemSlug, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  const body = ProblemSchema.parse(await res.json());
  expect(body.type).toBe(problemTypeUri(slug));
  expect(body.status).toBe(status);
  expect(body.instance).toBe(
    `urn:uuid:${String(res.headers.get('x-request-id'))}`,
  );
  return body;
}

/** A body of exactly `bytes` bytes that passes the nested fixture's schema. */
function nestedBodyOfSize(bytes: number): string {
  const empty = JSON.stringify({ ...validNested, pad: '' });
  return JSON.stringify({
    ...validNested,
    pad: 'x'.repeat(bytes - empty.length),
  });
}

describe('routing', () => {
  test('GET /api/v1/health returns exactly { status: "ok" }', async () => {
    const { app } = setup();
    const res = await app.request('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.text()).toBe('{"status":"ok"}');
  });

  test.each([
    ['GET', '/api/v1/nope'],
    ['DELETE', '/api/v1/health'],
    ['GET', '/'],
    ['POST', '/api/v1/openapi.json'],
  ])('%s %s is a 404 not-found problem', async (method, path) => {
    const { app } = setup();
    await expectProblem(await app.request(path, { method }), 'not-found', 404);
  });
});

describe('request context', () => {
  test('handlers read the injected clock, an anonymous actor, and the request ID', async () => {
    const { app, clock } = setup();
    let seen: RequestContext | undefined;
    mountFixtures(app, { onContext: (ctx) => (seen = ctx) });
    const res = await app.request('/api/v1/fixtures/context');
    expect(res.status).toBe(200);
    expect(seen?.clock).toBe(clock);
    expect(seen?.actor).toEqual({ kind: 'anonymous' });
    expect(seen?.requestId).toBe(res.headers.get('x-request-id'));
  });

  test('ctx.log is bound to the request ID', async () => {
    const { app, logs } = setup();
    let seen: RequestContext | undefined;
    mountFixtures(app, { onContext: (ctx) => (seen = ctx) });
    const res = await app.request('/api/v1/fixtures/context');
    seen?.log.info('from a handler');
    expect(logs.records()).toEqual([
      {
        level: 'info',
        time: FIXED_INSTANT,
        msg: 'from a handler',
        requestId: res.headers.get('x-request-id'),
      },
    ]);
  });
});

describe('request IDs', () => {
  const big = 'x'.repeat(MAX_BODY_BYTES + 1);
  const cases: [
    string,
    (app: ReturnType<typeof setup>['app']) => Promise<Response>,
  ][] = [
    ['health', async (app) => app.request('/api/v1/health')],
    ['the spec', async (app) => app.request('/api/v1/openapi.json')],
    ['the docs page', async (app) => app.request('/api/docs')],
    ['a docs asset', async (app) => app.request('/api/docs/assets/init.js')],
    [
      '400',
      async (app) =>
        app.request(
          request('/api/v1/fixtures/nested', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{',
          }),
        ),
    ],
    ['404', async (app) => app.request('/api/v1/nope')],
    [
      '413',
      async (app) => app.request(jsonPost('/api/v1/fixtures/nested', big)),
    ],
    [
      '415',
      async (app) =>
        app.request(
          request('/api/v1/fixtures/nested', { method: 'POST', body: 'text' }),
        ),
    ],
    [
      '422',
      async (app) => app.request(jsonPost('/api/v1/fixtures/nested', {})),
    ],
    ['500', async (app) => app.request('/api/v1/fixtures/throw')],
  ];

  test.each(cases)(
    '%s carries a lowercase UUIDv7 from the clock',
    async (_, send) => {
      const { app, clock } = fixtureApp();
      const id = (await send(app)).headers.get('x-request-id') ?? '';
      expect(id).toMatch(UUIDV7);
      const ms = parseInt(id.replaceAll('-', '').slice(0, 12), 16);
      expect(ms).toBe(clock.now().epochMilliseconds);
    },
  );

  test('an inbound X-Request-Id is ignored', async () => {
    const { app } = setup();
    const forged = '0192f3a1-0000-7000-8000-00000000beef';
    const res = await app.request('/api/v1/health', {
      headers: { 'X-Request-Id': forged },
    });
    expect(res.headers.get('x-request-id')).toMatch(UUIDV7);
    expect(res.headers.get('x-request-id')).not.toBe(forged);
  });

  test('two requests get two IDs', async () => {
    const { app } = setup();
    const a = await app.request('/api/v1/health');
    const b = await app.request('/api/v1/health');
    expect(a.headers.get('x-request-id')).not.toBe(
      b.headers.get('x-request-id'),
    );
  });
});

describe('problems', () => {
  test('malformed JSON is a 400 malformed-request', async () => {
    const { app } = fixtureApp();
    const res = await app.request(
      request('/api/v1/fixtures/nested', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: `{"a": "${SENTINEL}`,
      }),
    );
    const text = await res.clone().text();
    await expectProblem(res, 'malformed-request', 400);
    expect(text).not.toContain(SENTINEL);
  });

  test('a body over 1 MiB is a 413, streamed or with Content-Length', async () => {
    const { app } = fixtureApp();
    const body = nestedBodyOfSize(MAX_BODY_BYTES + 1);
    await expectProblem(
      await app.request(jsonPost('/api/v1/fixtures/nested', JSON.parse(body))),
      'payload-too-large',
      413,
    );
    await expectProblem(
      await app.request(
        request('/api/v1/fixtures/nested', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(body.length),
          },
          body,
        }),
      ),
      'payload-too-large',
      413,
    );
  });

  test('a body of exactly 1 MiB is not rejected for size', async () => {
    const { app } = fixtureApp();
    const body = nestedBodyOfSize(MAX_BODY_BYTES);
    expect(new TextEncoder().encode(body).length).toBe(MAX_BODY_BYTES);
    const res = await app.request(
      request('/api/v1/fixtures/nested', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      }),
    );
    expect(res.status).toBe(200);
  });

  test.each([
    ['text/plain', 'text/plain', JSON.stringify(validNested)],
    [
      'a +json type',
      'application/merge-patch+json',
      JSON.stringify(validNested),
    ],
    [
      'a missing Content-Type with a body',
      undefined,
      new TextEncoder().encode(JSON.stringify(validNested)),
    ],
    ['a missing Content-Type and no body', undefined, undefined],
  ])('%s is a 415 unsupported-media-type', async (_, contentType, body) => {
    const { app } = fixtureApp();
    const req = request('/api/v1/fixtures/nested', {
      method: 'POST',
      ...(contentType === undefined
        ? {}
        : { headers: { 'Content-Type': contentType } }),
      ...(body === undefined ? {} : { body }),
    });
    expect(req.headers.get('content-type')).toBe(contentType ?? null);
    await expectProblem(await app.request(req), 'unsupported-media-type', 415);
  });

  test('application/json with a charset is accepted', async () => {
    const { app } = fixtureApp();
    const res = await app.request(
      request('/api/v1/fixtures/nested', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(validNested),
      }),
    );
    expect(res.status).toBe(200);
  });

  test('a body schema failure is a 422 with one error per issue', async () => {
    const { app } = fixtureApp();
    const res = await app.request(
      jsonPost('/api/v1/fixtures/nested', {
        a: { b: 'two' },
        items: [3],
        [ODD_KEY]: 4,
      }),
    );
    const body = await expectProblem(res, 'validation-failed', 422);
    expect(body.errors).toEqual([
      {
        pointer: '/body/a/b',
        code: 'invalid_type',
        message: 'Expected number',
      },
      {
        pointer: '/body/items/0',
        code: 'invalid_type',
        message: 'Expected string',
      },
      {
        pointer: '/body/odd~1key~0name',
        code: 'invalid_type',
        message: 'Expected string',
      },
    ]);
  });

  test.each([
    [
      `/api/v1/fixtures/things/${VALID_ID}?limit=abc`,
      { 'x-thing': 'ok' },
      '/query/limit',
    ],
    [
      '/api/v1/fixtures/things/not-a-uuid?limit=5',
      { 'x-thing': 'ok' },
      '/path/id',
    ],
    [`/api/v1/fixtures/things/${VALID_ID}?limit=5`, {}, '/headers/x-thing'],
  ])('%s fails at %j with pointer %s', async (path, headers, pointer) => {
    const { app } = fixtureApp();
    const body = await expectProblem(
      await app.request(path, { headers }),
      'validation-failed',
      422,
    );
    expect(body.errors?.map((e) => e.pointer)).toEqual([pointer]);
  });

  test('valid path, query, and header parameters pass', async () => {
    const { app } = fixtureApp();
    const res = await app.request(
      `/api/v1/fixtures/things/${VALID_ID}?limit=5`,
      {
        headers: { 'X-Thing': 'ok' },
      },
    );
    expect(res.status).toBe(200);
  });

  test('rejected values never appear in a 422', async () => {
    const { app } = fixtureApp();
    const responses = [
      await app.request(
        jsonPost('/api/v1/fixtures/nested', {
          a: { b: SENTINEL },
          items: [`${SENTINEL}-too-long-for-the-schema`],
          [ODD_KEY]: [SENTINEL],
        }),
      ),
      await app.request(
        `/api/v1/fixtures/things/${SENTINEL}?limit=${SENTINEL}`,
        {
          headers: { 'x-thing': '' },
        },
      ),
      await app.request(
        `/api/v1/fixtures/things/${VALID_ID}?limit=${SENTINEL}`,
        {
          headers: { 'x-thing': SENTINEL },
        },
      ),
    ];
    for (const res of responses) {
      expect(res.status).toBe(422);
      expect(await res.text()).not.toContain(SENTINEL);
    }
  });

  test('an unhandled error is a generic 500, logged once with fixed fields only', async () => {
    const { app, logs } = fixtureApp();
    const res = await app.request('/api/v1/fixtures/throw');
    const text = await res.clone().text();
    const body = await expectProblem(res, 'internal-error', 500);
    expect(body.detail).toBe(
      'An unexpected error occurred. Quote the instance when reporting it.',
    );
    expect(text).not.toContain(SENTINEL);
    expect(logs.records()).toEqual([
      {
        level: 'error',
        time: FIXED_INSTANT,
        msg: 'unhandled error',
        requestId: res.headers.get('x-request-id'),
        method: 'GET',
        route: '/api/v1/fixtures/throw',
        status: 500,
        errorName: 'Error',
      },
    ]);
    expect(logs.text()).not.toContain(SENTINEL);
  });

  test.each([
    ['/api/v1/fixtures/throw-custom', 'FixtureFailure'],
    ['/api/v1/fixtures/throw-string', 'String'],
  ])('%s logs errorName %s and no message', async (path, errorName) => {
    const { app, logs } = fixtureApp();
    const res = await app.request(path);
    await expectProblem(res, 'internal-error', 500);
    expect(logs.records()).toMatchObject([{ errorName, status: 500 }]);
    expect(logs.text()).not.toContain(SENTINEL);
  });

  test('4xx responses log nothing', async () => {
    const { app, logs } = fixtureApp();
    await app.request('/api/v1/nope');
    await app.request(jsonPost('/api/v1/fixtures/nested', {}));
    await app.request(
      request('/api/v1/fixtures/nested', { method: 'POST', body: 'x' }),
    );
    await app.request(
      request('/api/v1/fixtures/nested', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      }),
    );
    await app.request(
      jsonPost('/api/v1/fixtures/nested', 'x'.repeat(MAX_BODY_BYTES)),
    );
    expect(logs.text()).toBe('');
  });
});

describe('CORS', () => {
  test('no response sends Access-Control-Allow-* headers, including a preflight', async () => {
    const { app } = fixtureApp();
    const origin = { Origin: 'https://evil.example' };
    const responses = [
      await app.request('/api/v1/health', { headers: origin }),
      await app.request('/api/v1/nope', { headers: origin }),
      await app.request('/api/v1/fixtures/throw', { headers: origin }),
      await app.request('/api/v1/health', {
        method: 'OPTIONS',
        headers: {
          ...origin,
          'Access-Control-Request-Method': 'GET',
        },
      }),
      await app.request(
        request('/api/v1/fixtures/nested', {
          method: 'OPTIONS',
          headers: {
            ...origin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type',
          },
        }),
      ),
    ];
    for (const res of responses) {
      const cors = [...res.headers.keys()].filter((name) =>
        name.toLowerCase().startsWith('access-control-'),
      );
      expect(cors).toEqual([]);
    }
    expect(responses[3]?.status).toBe(404);
  });
});
