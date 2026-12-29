import { z } from 'zod';
import { Temporal, timeContext, type Clock } from '@tactus/clock';
import { CommandForbidden, TimeTravelActiveError } from '@tactus/commands';
import { encodeInstant, truncateInstant } from '@tactus/db';
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { AppEnv } from './context.ts';
import { AS_OF_HEADER, AS_OF_LIMIT, postRead } from './openapi.ts';
import { orgRead } from './org.ts';
import { issueCodeMessage, problem } from './problems.ts';

const format = z
  .string()
  .max(AS_OF_LIMIT)
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i,
  );
type ParseCode = 'invalid_format' | 'too_big' | 'too_small';

export function parseAsOf(
  value: string,
  wallClock: Clock,
): { ok: true; instant: Temporal.Instant } | { ok: false; code: ParseCode } {
  if (!format.safeParse(value).success)
    return { ok: false, code: 'invalid_format' };
  let instant: Temporal.Instant;
  try {
    instant = Temporal.Instant.from(value);
  } catch {
    return { ok: false, code: 'invalid_format' };
  }
  if (instant.epochNanoseconds < 0n) return { ok: false, code: 'too_small' };
  if (Temporal.Instant.compare(instant, wallClock.now()) > 0)
    return { ok: false, code: 'too_big' };
  return { ok: true, instant: truncateInstant(instant) };
}

function invalid(c: Context<AppEnv>, code: ParseCode | 'invalid_value') {
  return problem(c, 'validation-failed', {
    errors: [
      {
        pointer: '/headers/tactus-as-of',
        code,
        message: issueCodeMessage(code),
      },
    ],
  });
}

/** Wrap even early returns from CSRF and org resolution. Echo only an authorized instant. */
export const timeTravelHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const headers = c.res.headers;
  headers.append('Vary', AS_OF_HEADER);
  const { timeTravel } = c.var.ctx;
  if (timeTravel) {
    headers.set(AS_OF_HEADER, encodeInstant(timeTravel.instant));
    headers.set('Cache-Control', 'private, no-store');
  }
};

export const timeTravel: MiddlewareHandler<AppEnv> = async (c, next) => {
  const value = c.req.header(AS_OF_HEADER);
  if (value === undefined) return next();
  const { ctx } = c.var;
  if (!ctx.org) return invalid(c, 'invalid_value');
  const parsed = parseAsOf(value, ctx.wallClock);
  if (!parsed.ok) return invalid(c, parsed.code);
  if (ctx.actor.kind !== 'person') throw new CommandForbidden();
  await orgRead(c, 'admin:read', () => Promise.resolve());

  const { instant } = parsed;
  c.set('ctx', {
    ...ctx,
    ...timeContext(ctx.wallClock, { instant }),
    log: ctx.log.child({ asOf: encodeInstant(instant) }),
  });

  const { method } = c.req;
  if (method !== 'GET' && method !== 'HEAD') {
    // Only the first matched POST may opt in, even if a second pattern also matches.
    const first = matchedRoutes(c).find((route) => route.method === 'POST');
    if (method !== 'POST' || first?.handler !== postRead)
      throw new TimeTravelActiveError();
  }
  return next();
};
