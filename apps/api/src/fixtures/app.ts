// Test-only: a FixedClock app with a capturing logger, and routes that exercise every problem type.
// Never mounted in the production app or the committed spec.
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  reportPermissions,
  CommandConflictError,
  CommandForbidden,
  CommandInputError,
  CommandMisuseError,
  CommandNotFound,
  CommandRejected,
  CommandWithoutEventError,
  TimeTravelActiveError,
} from '@tactus/commands';
import { createReportKindRegistry } from '@tactus/notify';
import { rsvpListReportKind } from '@tactus/notify/testing';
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

import { randomBytes } from 'node:crypto';
import { createOrgMailer } from '@tactus/mail';
import { createRecordingMailProvider } from '@tactus/mail/testing';
import { SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import type { Pool } from 'pg';
import type { AppDeps } from '../context.ts';
import { registerAuthFixture } from './auth.ts';
import { mountTimeTravelFixtures } from './time-travel.ts';

type FixtureOptions = Pick<
  AppDeps,
  'imports' | 'secretWriter' | 'errorReporter' | 'notifyMailDomain'
> & {
  captureRequests?: boolean;
};

function buildFixture(
  pool: AppDeps['pool'],
  clock: FixedClock,
  mail = createRecordingMailProvider(),
  appOrigin = 'https://tactus.test',
  { captureRequests, ...options }: FixtureOptions = {
    notifyMailDomain: 'mail.example.test',
  },
) {
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: {
      write(line) {
        if (captureRequests || !line.includes('"msg":"request"'))
          logs.destination.write(line);
      },
    },
  });

  const deps = {
    ...options,
    reports: createReportKindRegistry([rsvpListReportKind], reportPermissions),
    clock,
    logger,
    pool,
    mail,
    orgMailer: createOrgMailer({ provider: mail, logger }),
    appOrigin,
    auth: {
      secret: randomBytes(32).toString('hex'),
      mailFrom: {
        name: 'Tactus',
        address: 'login@mail.example.test',
      },
    },
  } satisfies AppDeps;

  const app = createApp(deps);
  return { app, clock, logger, logs, mail, pool, deps };
}

export function setup(appOrigin = 'https://tactus.test') {
  return buildFixture(
    {
      connect() {
        return Promise.reject(new Error('unexpected database connection'));
      },
    },
    new FixedClock(Temporal.Instant.from(FIXED_INSTANT)),
    undefined,
    appOrigin,
  );
}

export function setupWithDb(
  freshDb: { appPool(): Pool },
  mail = createRecordingMailProvider(),
  appOrigin = 'https://tactus.test',
  options?: FixtureOptions,
) {
  const pool = freshDb.appPool();
  const fixture = buildFixture(
    pool,
    new FixedClock(SYNTHETIC_NOW),
    mail,
    appOrigin,
    options,
  );
  registerAuthFixture(fixture.app, fixture.deps);
  return { ...fixture, pool };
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

/** Each command error (#28), keyed by the fixture route that throws it. */
export const COMMAND_ERRORS = {
  'time-travel': () => new TimeTravelActiveError(),
  input: () =>
    new CommandInputError([
      { path: ['a', 'b'], code: 'invalid_type' },
      { path: ['odd/key~name', 0], code: 'too_big' },
    ]),
  forbidden: () => new CommandForbidden(),
  'not-found': () => new CommandNotFound(),
  rejected: () =>
    new CommandRejected('group_cycle', {
      problemDetails: { groupId: '0192f3a1-0000-7000-8000-0000000000aa' },
    }),
  'rejected-422': () =>
    new CommandRejected('invalid_initial_state', { status: 422 }),
  conflict: () => new CommandConflictError('synthetic_parent_label_key'),
  'without-event': () => new CommandWithoutEventError(),
  misuse: () => new CommandMisuseError('nested_for_org'),
} as const;

/** Mounts the test-only routes on an app from `setup()`. */
export function mountFixtures(
  app: OpenAPIHono<AppEnv>,
  hooks: { onContext?: (ctx: RequestContext) => void } = {},
): void {
  mountTimeTravelFixtures(app, hooks.onContext);
  app.get('/api/v1/fixtures/cache', (c) =>
    c.text('fixture', 200, {
      'Content-Security-Policy': "default-src 'self'",
      'Cache-Control': 'public, max-age=60',
      'X-Powered-By': 'fixture',
    }),
  );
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
  for (const [kind, make] of Object.entries(COMMAND_ERRORS)) {
    app.get(`/api/v1/fixtures/command-error/${kind}`, () => {
      throw make();
    });
  }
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
    headers: {
      'Content-Type': 'application/json',
      ...(path.startsWith('/api/v1/auth/')
        ? { 'Sec-Fetch-Site': 'same-origin' }
        : {}),
    },
    body: JSON.stringify(body),
  });
}

export const validNested = { a: { b: 1 }, items: ['x'] };
export const VALID_ID = '0192f3a1-0000-7000-8000-000000000000';
