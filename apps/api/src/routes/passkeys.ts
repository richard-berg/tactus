import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Auth } from '../auth/auth.ts';
import { authLimits, type AuthLimit } from '../auth/limits.ts';
import { requirePerson, sessionHeaders } from '../auth/middleware.ts';
import {
  assertionBody,
  registrationBody,
  requestOptions,
  creationOptions,
  summary,
} from '../auth/passkeys.ts';
import type { AppEnv } from '../context.ts';
import { problem, problemResponses } from '../problems.ts';
import { rateLimited, sessionResponse } from './auth.ts';

function json<T extends z.ZodType>(schema: T) {
  return { content: { 'application/json': { schema } } };
}
const startPasskeyRegistration = createRoute({
  method: 'post',
  path: '/api/v1/passkeys/registration-options',
  operationId: 'startPasskeyRegistration',
  tags: ['auth'],
  summary: 'Prepare a discoverable passkey for the current person',
  responses: {
    200: {
      description: 'WebAuthn creation options.',
      ...json(creationOptions),
    },
    ...problemResponses,
  },
});
const finishPasskeyRegistration = createRoute({
  method: 'post',
  path: '/api/v1/passkeys',
  operationId: 'finishPasskeyRegistration',
  tags: ['auth'],
  summary: 'Verify and save a new passkey',
  request: { body: { required: true, ...json(registrationBody) } },
  responses: {
    201: { description: 'The registered passkey.', ...json(summary) },
    ...problemResponses,
  },
});
const listPasskeys = createRoute({
  method: 'get',
  path: '/api/v1/passkeys',
  operationId: 'listPasskeys',
  tags: ['auth'],
  summary: 'List the current person’s passkeys',
  responses: {
    200: {
      description: 'Registered passkeys.',
      ...json(z.object({ items: z.array(summary) })),
    },
    ...problemResponses,
  },
});
const deletePasskey = createRoute({
  method: 'delete',
  path: '/api/v1/passkeys/{passkeyId}',
  operationId: 'deletePasskey',
  tags: ['auth'],
  summary: 'Remove a passkey from the current account',
  request: { params: z.object({ passkeyId: z.uuid() }) },
  responses: { 204: { description: 'Passkey removed.' }, ...problemResponses },
});
export const startPasskeySignIn = createRoute({
  method: 'post',
  path: '/api/v1/auth/passkey/options',
  operationId: 'startPasskeySignIn',
  tags: ['auth'],
  summary: 'Prepare a passkey sign-in without an email address',
  responses: {
    200: { description: 'WebAuthn request options.', ...json(requestOptions) },
    429: rateLimited,
    ...problemResponses,
  },
});
export const finishPasskeySignIn = createRoute({
  method: 'post',
  path: '/api/v1/auth/passkey/verify',
  operationId: 'finishPasskeySignIn',
  tags: ['auth'],
  summary: 'Exchange a passkey assertion for a session',
  request: { body: { required: true, ...json(assertionBody) } },
  responses: { 200: sessionResponse, 429: rateLimited, ...problemResponses },
});

function challengeHeaders(
  c: Context<AppEnv>,
  auth: Auth,
  registration = false,
) {
  const headers = registration ? sessionHeaders(c, auth) : new Headers();
  const challenge = c.req
    .header('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(auth.challengeName + '='));
  if (challenge) headers.append('cookie', challenge);
  return headers;
}

export function registerPasskeys(
  app: OpenAPIHono<AppEnv>,
  auth: Auth,
  limit: AuthLimit,
) {
  const smallBody = bodyLimit({
    maxSize: 16 * 1024,
    onError: (c: Context<AppEnv>) => problem(c, 'payload-too-large'),
  });
  app.use(finishPasskeyRegistration.path, smallBody);
  app.use(finishPasskeySignIn.path, smallBody);
  const privatePasskeys: MiddlewareHandler<AppEnv> = async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    return requirePerson(c) ?? next();
  };
  app.use('/api/v1/passkeys/*', privatePasskeys);
  app.openapi(startPasskeyRegistration, async (c) => {
    const result = await auth.startRegistration(
      c.var.ctx,
      sessionHeaders(c, auth),
    );
    if (!result) return problem(c, 'unauthenticated');
    c.header('Set-Cookie', result.cookie, { append: true });
    return c.json(result.options, 200);
  });
  app.openapi(finishPasskeyRegistration, async (c) => {
    const key = await auth.finishRegistration(
      c.var.ctx,
      challengeHeaders(c, auth, true),
      c.req.valid('json'),
    );
    if (key === undefined) return problem(c, 'unauthenticated');
    return key ? c.json(key, 201) : problem(c, 'passkey-failed');
  });
  app.openapi(listPasskeys, async (c) => {
    const items = await auth.listPasskeys(c.var.ctx, sessionHeaders(c, auth));
    if (items === undefined) return problem(c, 'unauthenticated');
    return c.json({ items }, 200);
  });
  app.openapi(deletePasskey, async (c) => {
    const removed = await auth.deletePasskey(
      c.var.ctx,
      sessionHeaders(c, auth),
      c.req.valid('param').passkeyId.toLowerCase(),
    );
    if (removed === undefined) return problem(c, 'unauthenticated');
    return removed ? c.body(null, 204) : problem(c, 'not-found');
  });
  app.openapi(startPasskeySignIn, async (c) => {
    const denied = await limit(c, authLimits.startPasskeySignIn);
    if (denied) return denied;
    const result = await auth.startAuthentication(c.var.ctx);
    c.header('Cache-Control', 'private, no-store');
    c.header('Set-Cookie', result.cookie, { append: true });
    return c.json(result.options, 200);
  });
  app.openapi(finishPasskeySignIn, async (c) => {
    const denied = await limit(c, authLimits.finishPasskeySignIn);
    if (denied) return denied;
    const result = await auth.finishAuthentication(
      c.var.ctx,
      challengeHeaders(c, auth),
      c.req.valid('json'),
    );
    if (!result) return problem(c, 'passkey-failed');
    c.header('Cache-Control', 'private, no-store');
    c.header('Set-Cookie', result.cookie, { append: true });
    return c.json(result.info, 200);
  });
}
