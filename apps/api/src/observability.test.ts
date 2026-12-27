// The access log and error reporting (#50).
import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import type { ErrorReporter } from '@tactus/observability/sentry';
import { canary, captureLogs } from '@tactus/observability/testing';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.ts';
import { setup as baseSetup, jsonPost, mountFixtures } from './fixtures/app.ts';

function setup(capture?: ErrorReporter['capture']) {
  const captured: Parameters<ErrorReporter['capture']>[] = [];
  const logs = captureLogs();
  const clock = new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z'));
  const app = createApp({
    ...baseSetup().deps,
    clock,
    logger: createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    }),
    errorReporter: {
      capture: (err, ctx) => {
        captured.push([err, ctx]);
        capture?.(err, ctx);
      },
    },
  });
  app.get('/api/v1/things/:id', (c) => c.text('ok'));
  mountFixtures(app);
  const records = (msg: string) =>
    logs.records().filter((r) => (r as { msg: string }).msg === msg);
  return { app, logs, captured, records };
}

describe('error reporting', () => {
  test('a thrown error is captured once, with the request ID, method, and route', async () => {
    const { app, captured, records } = setup();
    const res = await app.request('/api/v1/fixtures/throw');
    const requestId = res.headers.get('x-request-id');
    expect(res.status).toBe(500);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.[0]).toBeInstanceOf(Error);
    expect(captured[0]?.[1]).toEqual({
      requestId,
      method: 'GET',
      route: '/api/v1/fixtures/throw',
    });
    expect(records('unhandled error')).toEqual([
      {
        level: 'error',
        time: '2026-11-01T12:00:00Z',
        msg: 'unhandled error',
        requestId,
        method: 'GET',
        route: '/api/v1/fixtures/throw',
        status: 500,
        errorName: 'Error',
      },
    ]);
  });

  test('a thrown non-Error is captured once too', async () => {
    const { app, captured, records } = setup();
    const res = await app.request('/api/v1/fixtures/throw-string');
    expect(res.status).toBe(500);
    expect(captured).toHaveLength(1);
    expect(records('request')).toMatchObject([{ status: 500 }]);
  });

  test('a 4xx is not captured', async () => {
    const { app, captured } = setup();
    await app.request('/api/v1/nope');
    await app.request(jsonPost('/api/v1/fixtures/nested', {}));
    expect(captured).toEqual([]);
  });

  test('a failing reporter does not change the 500', async () => {
    const { app, records } = setup(() => {
      throw new Error('reporter down');
    });
    const res = await app.request('/api/v1/fixtures/throw');
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(records('unhandled error')).toHaveLength(1);
  });
});

describe('access log', () => {
  test('one request record, with the route pattern and never the path or query', async () => {
    const { app, logs } = setup();
    const token = canary('token');
    const res = await app.request(`/api/v1/things/abc?token=${token}`);
    expect(logs.records()).toEqual([
      {
        level: 'info',
        time: '2026-11-01T12:00:00Z',
        msg: 'request',
        requestId: res.headers.get('x-request-id'),
        method: 'GET',
        route: '/api/v1/things/:id',
        status: 200,
        durationMs: expect.any(Number) as number,
      },
    ]);
    expect(logs.text()).not.toContain('abc');
    expect(logs.text()).not.toContain(token);
  });

  test.each([
    ['/api/v1/secret-path', 'unmatched', 404],
    ['/api/v1/fixtures/throw', '/api/v1/fixtures/throw', 500],
  ])('%s is logged once, as route %s with %i', async (path, route, status) => {
    const { app, records } = setup();
    await app.request(path);
    expect(records('request')).toMatchObject([{ route, status }]);
  });

  test('a 2xx health check writes nothing', async () => {
    const { app, logs } = setup();
    expect((await app.request('/api/v1/health')).status).toBe(200);
    expect(logs.text()).toBe('');
  });

  test('a non-2xx health check is logged', async () => {
    const { app, records } = setup();
    // Over the body limit, so the health route answers 413.
    await app.request('/api/v1/health', {
      method: 'GET',
      headers: { 'Content-Length': '2000000' },
    });
    await app.request('/api/v1/health', { method: 'POST' });
    expect(records('request').length).toBeGreaterThan(0);
    expect(records('request').at(-1)).toMatchObject({ status: 404 });
  });
});
