// Test-only: a FixedClock app with a capturing logger, and routes that exercise every problem type.
// Never mounted in the production app or the committed spec.
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import { createApp } from '../app.ts';
import type { AppEnv, RequestContext } from '../context.ts';
import { problemResponses } from '../problems.ts';

export const FIXED_INSTANT = '2026-10-23T12:00:00.123Z';
export const SENTINEL = 'SENTINEL-7f3a';
export const ODD_KEY = 'odd/key~name';
export const SCRIPT_BREAKOUT = '</script><script>alert(1)</script>';
export const ORIGIN = 'http://tactus.test';

export function setup() {
  const clock = new FixedClock(Temporal.Instant.from(FIXED_INSTANT));
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  const app = createApp({ clock, logger });
  return { app, clock, logs };
}

const nested = createRoute({
  method: 'post',
  path: '/api/v1/fixtures/nested',
  operationId: 'postNestedFixture',
  tags: ['fixtures'],
  summary: 'Validates a nested JSON body',
  description: `A description that tries to break out: ${SCRIPT_BREAKOUT}`,
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            a: z.object({ b: z.number() }),
            items: z.array(z.string().max(20)),
            [ODD_KEY]: z.string().optional(),
            pad: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Accepted.',
      content: {
        'application/json': { schema: z.object({ ok: z.boolean() }) },
      },
    },
    ...problemResponses,
  },
});

const thing = createRoute({
  method: 'get',
  path: '/api/v1/fixtures/things/{id}',
  operationId: 'getThingFixture',
  tags: ['fixtures'],
  summary: 'Validates path, query, and header parameters',
  request: {
    params: z.object({ id: z.uuid() }),
    query: z.object({ limit: z.coerce.number().int().min(1).max(100) }),
    headers: z.object({ 'x-thing': z.string().min(1) }),
  },
  responses: {
    200: {
      description: 'Found.',
      content: { 'application/json': { schema: z.object({ id: z.string() }) } },
    },
    ...problemResponses,
  },
});

export class FixtureFailure extends Error {}

/** Mounts the test-only routes on an app from `setup()`. */
export function mountFixtures(
  app: OpenAPIHono<AppEnv>,
  hooks: { onContext?: (ctx: RequestContext) => void } = {},
): void {
  app.openapi(nested, (c) => c.json({ ok: true }, 200));
  app.openapi(thing, (c) => c.json({ id: c.req.valid('param').id }, 200));
  app.get('/api/v1/fixtures/throw', () => {
    throw new Error(`${SENTINEL} in the message`);
  });
  app.get('/api/v1/fixtures/throw-custom', () => {
    throw new FixtureFailure(SENTINEL);
  });
  app.get('/api/v1/fixtures/throw-string', () => {
    const notAnError: unknown = SENTINEL;
    throw notAnError;
  });
  app.get('/api/v1/fixtures/context', (c) => {
    hooks.onContext?.(c.var.ctx);
    return c.json({ requestId: c.var.ctx.requestId });
  });
}

export function request(path: string, init?: RequestInit): Request {
  return new Request(`${ORIGIN}${path}`, init);
}

export function jsonPost(path: string, body: unknown): Request {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const validNested = { a: { b: 1 }, items: ['x'] };
export const VALID_ID = '0192f3a1-0000-7000-8000-000000000000';
