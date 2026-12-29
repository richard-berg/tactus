import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { SessionInfoSchema, type Auth } from '../auth/auth.ts';
import { authLimits, type AuthLimit } from '../auth/limits.ts';
import { requirePerson, sessionHeaders } from '../auth/middleware.ts';
import type { AppEnv } from '../context.ts';
import { problem, problemResponses } from '../problems.ts';

const email = z.string().trim().max(254).pipe(z.email().toLowerCase());
const requestBody = z.object({ email });
const verifyBody = requestBody.extend({
  code: z.string().regex(/^[0-9]{6}$/),
});

export const rateLimited = {
  description: 'Too many requests',
  content: problemResponses['4XX'].content,
  headers: {
    'Retry-After': {
      required: true,
      schema: { type: 'integer', minimum: 1 },
      description: 'Seconds to wait before retrying.',
    },
    'RateLimit-Policy': {
      required: true,
      schema: { type: 'string' },
      description: 'The affected policy and hourly quota.',
    },
    RateLimit: {
      required: true,
      schema: { type: 'string' },
      description: 'Available requests and window in seconds.',
    },
  },
} as const;

export const sessionResponse = {
  description: 'The signed-in person and session.',
  content: { 'application/json': { schema: SessionInfoSchema } },
};

export const requestEmailCode = createRoute({
  method: 'post',
  path: '/api/v1/auth/email-code',
  operationId: 'requestEmailCode',
  tags: ['auth'],
  summary: 'Request an email sign-in code',
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: requestBody } },
    },
  },
  responses: {
    202: { description: 'The request was accepted.' },
    429: rateLimited,
    ...problemResponses,
  },
});

export const verifyEmailCode = createRoute({
  method: 'post',
  path: '/api/v1/auth/email-code/verify',
  operationId: 'verifyEmailCode',
  tags: ['auth'],
  summary: 'Exchange an email code for a session',
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: verifyBody } },
    },
  },
  responses: {
    200: sessionResponse,
    429: rateLimited,
    ...problemResponses,
  },
});

export const getSession = createRoute({
  method: 'get',
  path: '/api/v1/session',
  operationId: 'getSession',
  tags: ['auth'],
  summary: 'Get the current session',
  responses: {
    200: sessionResponse,
    ...problemResponses,
  },
});

export const signOut = createRoute({
  method: 'delete',
  path: '/api/v1/session',
  operationId: 'signOut',
  tags: ['auth'],
  summary: 'End the current session',
  responses: {
    204: { description: 'The session cookie was cleared.' },
    ...problemResponses,
  },
});

export function registerAuth(
  app: OpenAPIHono<AppEnv>,
  auth: Auth,
  limit: AuthLimit,
): void {
  app.openapi(requestEmailCode, async (c) => {
    const { email } = c.req.valid('json');
    const denied = await limit(c, authLimits.requestEmailCode, email);
    if (denied) return denied;
    await auth.requestCode(c.var.ctx, email);
    return c.body(null, 202);
  });

  app.openapi(verifyEmailCode, async (c) => {
    const { email, code } = c.req.valid('json');
    const denied = await limit(c, authLimits.verifyEmailCode, email);
    if (denied) return denied;
    const result = await auth.verifyCode(c.var.ctx, email, code);

    if (!result) {
      return problem(c, 'invalid-code', {
        detail: 'The code is wrong or has expired. Request a new code.',
      });
    }

    c.header('Cache-Control', 'private, no-store');
    c.header('Set-Cookie', result.cookie, { append: true });
    return c.json(result.info, 200);
  });

  app.openapi(getSession, (c) => {
    c.header('Cache-Control', 'private, no-store');
    const denied = requirePerson(c);
    if (denied) return denied;

    const info = c.var.sessionInfo;
    if (!info) throw new Error('missing signed-in session');
    return c.json(info, 200);
  });

  app.openapi(signOut, async (c) => {
    const cookie = await auth.signOut(c.var.ctx, sessionHeaders(c, auth));
    c.header('Set-Cookie', cookie, { append: true });
    return c.body(null, 204);
  });
}
