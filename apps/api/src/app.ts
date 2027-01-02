import { timeContext } from '@tactus/clock';
import { OpenAPIHono } from '@hono/zod-openapi';
import {
  postgresError,
  CommandConflictError,
  CommandForbidden,
  CommandInputError,
  CommandNotFound,
  CommandRejected,
  TimeTravelActiveError,
} from '@tactus/commands';
import { PolicyHistoryUnavailable, uuidv7 } from '@tactus/db';
import {
  noopErrorReporter,
  type ErrorReporter,
} from '@tactus/observability/sentry';
import type { Context, Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { csrf } from './csrf.ts';
import { edgeAuth, isHealthProbe } from './edge-auth.ts';
import { securityHeaders } from './security-headers.ts';
import { createAuth } from './auth/auth.ts';
import { sessionMiddleware } from './auth/middleware.ts';
import {
  registerPasskeys,
  startPasskeySignIn,
  finishPasskeySignIn,
} from './routes/passkeys.ts';
import { limitSignIn, type AuthLimit } from './auth/limits.ts';
import {
  createPostgresRateLimiter,
  rateLimitSecret,
} from './rate-limit/index.ts';
import {
  registerAuth,
  requestEmailCode,
  verifyEmailCode,
} from './routes/auth.ts';
import {
  matchedRoute,
  type AppDeps,
  type AppEnv,
  type RequestContext,
} from './context.ts';
import { registerDocs } from './docs.ts';
import { timeTravel, timeTravelHeaders } from './time-travel.ts';
import { openApiDocument, AS_OF_HEADER, AS_OF_LIMIT } from './openapi.ts';
import {
  issueCodeMessage,
  pointerFor,
  problem,
  ProblemSchema,
  problemTypes,
  toValidationErrors,
  type ProblemSlug,
} from './problems.ts';
import { registerReminderRules } from './routes/reminder-rules.ts';
import { registerMessageTemplates } from './routes/message-templates.ts';
import { registerOrgs } from './routes/orgs.ts';
import { registerRosters } from './routes/rosters.ts';
import { registerSchedule } from './routes/schedule.ts';
import { registerPeople } from './routes/people.ts';
import { registerAttendanceEvents } from './routes/attendance-events.ts';
import { registerAttendancePolicy } from './routes/attendance-policy.ts';
import { registerAttendancePolicyVersions } from './routes/attendance-policy-versions.ts';
import { registerPipeline } from './routes/pipeline.ts';
import { registerReplays } from './routes/replays.ts';
import { registerReports } from './routes/reports.ts';
import { registerPreRehearsal } from './routes/pre-rehearsal.ts';
import { registerRehearsalDebrief } from './routes/rehearsal-debrief.ts';
import { productReports } from './reports.ts';
import { registerEvaluation } from './routes/evaluation.ts';
import { registerImports } from './routes/imports.ts';
import { orgContext } from './org.ts';
import { getHealth, registerHealth } from './routes/health.ts';

/** 1 MiB, applied before any parsing. */
export const MAX_BODY_BYTES = 1_048_576;
const REQUEST_ID_HEADER = 'X-Request-Id';
const INTERNAL_ERROR_DETAIL =
  'An unexpected error occurred. Quote the instance when reporting it.';

/**
 * Builds the API. It holds no module-level state, so tests can build as many as they need; the
 * composition root (`main.ts`) supplies the real clock and logger.
 */
export function createApp(deps: AppDeps): OpenAPIHono<AppEnv> {
  const auth = createAuth(deps);
  const reporter = deps.errorReporter ?? noopErrorReporter;
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      // JSON operations accept exactly application/json; the library lets `+json` types and an
      // empty body without a Content-Type through.
      if (result.target === 'json' && !isJson(c.req.header('content-type'))) {
        return problem(
          c,
          'unsupported-media-type',
          details['unsupported-media-type'],
        );
      }
      if (!result.success) {
        return problem(c, 'validation-failed', {
          errors: toValidationErrors(result.target, result.error),
        });
      }
      return undefined;
    },
  });

  app.use(async (c, next) => {
    const requestId = uuidv7(deps.clock);
    const ctx: RequestContext = {
      ...timeContext(deps.clock, null),
      requestId,
      actor: { kind: 'anonymous' },
      log: deps.logger.child({ requestId }),
    };
    c.set('ctx', ctx);
    c.set('pool', deps.pool);
    await next();
    c.res.headers.set(REQUEST_ID_HEADER, requestId);
  });

  app.use(securityHeaders);
  app.use('/api/v1/*', timeTravelHeaders);
  // First gate, inside the request ID and response header wrappers.
  const { edgeSecret } = deps.auth;
  if (edgeSecret !== undefined) app.use(edgeAuth(edgeSecret, deps.logger));
  app.use(csrf(deps.appOrigin));
  app.use(async (c, next) => {
    try {
      await next();
    } catch (thrown) {
      // Hono hands only Error instances to onError; anything else ends up here.
      c.res = internalError(c, thrown, reporter);
    }
  });

  app.use(accessLog);
  const session = sessionMiddleware(auth);
  app.use((c, next) => {
    // The public liveness exception must never allow a session lookup or refresh.
    if (edgeSecret !== undefined && isHealthProbe(c)) return next();
    // Sign-in operations are anonymous. Even a returning browser must pass
    // the limiter before any lookup, including an existing session.
    if (
      c.req.method === 'POST' &&
      (c.req.path === requestEmailCode.path ||
        c.req.path === verifyEmailCode.path ||
        c.req.path === startPasskeySignIn.path ||
        c.req.path === finishPasskeySignIn.path)
    )
      return next();
    return session(c, next);
  });
  app.use('/api/v1/orgs/:orgId/*', orgContext(deps));
  app.use('/api/v1/*', timeTravel);

  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c: Context<AppEnv>) => problem(c, 'payload-too-large'),
    }),
  );

  app.notFound((c) => problem(c, 'not-found'));

  app.onError((err, c) => {
    const fromCommand = commandProblem(c, err);
    if (fromCommand !== undefined) return fromCommand;
    if (err instanceof HTTPException) {
      const slug = FROM_HTTP_EXCEPTION.find(
        (candidate) => problemTypes[candidate].status === err.status,
      );
      if (slug !== undefined) return problem(c, slug, details[slug] ?? {});
    }
    return internalError(c, err, reporter);
  });

  app.openAPIRegistry.register('Problem', ProblemSchema);
  app.openAPIRegistry.registerComponent('parameters', 'TactusAsOf', {
    name: AS_OF_HEADER,
    in: 'header',
    required: false,
    description:
      'Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision.',
    schema: { type: 'string', format: 'date-time', maxLength: AS_OF_LIMIT },
  });
  registerHealth(app);
  const secret = rateLimitSecret(deps.auth.secret);
  const authLimit: AuthLimit = (c, policy, email) =>
    limitSignIn(
      c,
      createPostgresRateLimiter({
        pool: deps.pool,
        wallClock: deps.clock,
        secret,
        requestId: c.var.ctx.requestId,
      }),
      deps.auth.clientIpHeader,
      policy,
      email,
    );
  registerAuth(app, auth, authLimit);
  registerPasskeys(app, auth, authLimit);
  registerOrgs(app);
  registerPeople(app);
  registerSchedule(app);
  registerRosters(app);
  registerEvaluation(app);
  const reports = deps.reports ?? productReports();
  registerReports(app, reports);
  registerReplays(app, deps, reports);
  registerPreRehearsal(app);
  registerAttendanceEvents(app);
  registerAttendancePolicy(app);
  registerAttendancePolicyVersions(app);
  registerPipeline(app);
  registerRehearsalDebrief(app);
  registerReminderRules(app);
  registerMessageTemplates(app, deps, secret);
  registerImports(app, deps.imports, deps.secretWriter);

  app.get('/api/v1/openapi.json', (c) => c.json(openApiDocument(app)));
  registerDocs(app, () => openApiDocument(app));

  return app;
}

function isJson(contentType: string | undefined): boolean {
  return (
    contentType?.split(';')[0]?.trim().toLowerCase() === 'application/json'
  );
}

/** Problems Hono's own middleware raises as HTTPExceptions. */
const FROM_HTTP_EXCEPTION = [
  'malformed-request',
  'payload-too-large',
  'unsupported-media-type',
] as const satisfies ProblemSlug[];

const details: Partial<Record<ProblemSlug, { detail: string }>> = {
  'malformed-request': { detail: 'The request body could not be parsed.' },
  'unsupported-media-type': { detail: 'Send the body as application/json.' },
};

/**
 * The problem for a command error (#28). Each `detail` is a fixed literal; nothing echoes input.
 * `CommandWithoutEventError` and `CommandMisuseError` are bugs, so they fall through to a 500.
 */
function commandProblem(c: Context<AppEnv>, err: Error): Response | undefined {
  const attemptedWrite =
    c.var.ctx.timeTravel !== null && postgresError(err)?.code === '25006';
  if (attemptedWrite) {
    c.var.ctx.log.warn(
      { method: c.req.method, route: matchedRoute(c) },
      'write attempted during time travel',
    );
  }
  if (attemptedWrite || err instanceof TimeTravelActiveError) {
    return problem(c, 'time-travel-read-only', {
      detail: 'Changes are refused while viewing the org as of another time.',
    });
  }
  if (err instanceof CommandInputError) {
    return problem(c, 'validation-failed', {
      errors: err.issues.map((issue) => ({
        pointer: pointerFor('/body', issue.path),
        code: issue.code,
        message: issueCodeMessage(issue.code),
      })),
    });
  }
  if (err instanceof CommandForbidden) {
    return problem(c, 'forbidden', {
      detail: 'You do not have permission to do this.',
    });
  }
  if (err instanceof CommandNotFound) return problem(c, 'not-found');
  if (err instanceof PolicyHistoryUnavailable) {
    return problem(c, 'command-rejected', {
      detail: 'Attendance policy history is unavailable for this instant.',
      status: 409,
      code: 'policy_history_unavailable',
    });
  }
  if (err instanceof CommandRejected) {
    return problem(c, 'command-rejected', {
      detail: 'The change was refused.',
      status: err.status,
      code: err.code,
      ...(err.problemDetails === undefined
        ? {}
        : { details: err.problemDetails }),
    });
  }
  if (err instanceof CommandConflictError) {
    return problem(c, 'command-rejected', {
      detail: 'The change conflicts with existing data.',
      code: err.code,
    });
  }
  return undefined;
}

/**
 * One `request` record for each request, with the route's pattern, never its path or query. A
 * successful health check writes none: the platform sends one every few seconds.
 */
async function accessLog(c: Context<AppEnv>, next: Next): Promise<void> {
  const start = performance.now();
  // A thrown non-Error passes through here to the error boundary, which answers 500.
  let status: number = problemTypes['internal-error'].status;
  try {
    await next();
    status = c.res.status;
  } finally {
    const { method } = c.req;
    const route = matchedRoute(c);
    const healthy =
      method === 'GET' &&
      route === getHealth.path &&
      status >= 200 &&
      status < 300;
    if (!healthy) {
      c.var.ctx.log.info(
        {
          method,
          route: route ?? 'unmatched',
          status,
          durationMs: Math.round(performance.now() - start),
        },
        'request',
      );
    }
  }
}

/**
 * Logs fixed fields only: never the message, stack, cause, headers, or body (ADR-017). The reporter
 * gets the error itself, which its hooks scrub.
 */
function internalError(
  c: Context<AppEnv>,
  thrown: unknown,
  reporter: ErrorReporter,
): Response {
  const route = matchedRoute(c);
  try {
    reporter.capture(thrown, {
      requestId: c.var.ctx.requestId,
      method: c.req.method,
      ...(route === null ? {} : { route }),
    });
  } catch {
    // Reporting is best-effort: the response and the log record don't depend on it.
  }
  c.var.ctx.log.error(
    {
      method: c.req.method,
      route,
      status: problemTypes['internal-error'].status,
      errorName: errorName(thrown),
    },
    'unhandled error',
  );
  return problem(c, 'internal-error', { detail: INTERNAL_ERROR_DETAIL });
}

function errorName(thrown: unknown): string {
  try {
    const name: unknown = (
      Object.getPrototypeOf(thrown) as {
        constructor?: { name?: unknown };
      } | null
    )?.constructor?.name;
    return typeof name === 'string' && name !== '' ? name : typeof thrown;
  } catch {
    return typeof thrown;
  }
}
