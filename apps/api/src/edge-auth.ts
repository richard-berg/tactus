import { createHash, timingSafeEqual } from 'node:crypto';
import type { Logger } from '@tactus/observability';
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoute, type AppEnv } from './context.ts';
import { problem } from './problems.ts';
import { getHealth } from './routes/health.ts';

/** Hono routes HEAD through GET and decodes escapes in the routing path. */
export function isHealthProbe(c: Context<AppEnv>): boolean {
  return (
    c.req.method === 'GET' &&
    c.req.path === getHealth.path &&
    URL.parse(c.req.url)?.pathname === getHealth.path
  );
}

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

export function edgeAuth(
  secret: string,
  logger: Logger,
): MiddlewareHandler<AppEnv> {
  const expected = digest(secret);
  return async (c, next) => {
    if (isHealthProbe(c)) return next();

    const supplied = c.req.header('x-tactus-edge-auth');
    if (supplied !== undefined && timingSafeEqual(digest(supplied), expected))
      return next();

    logger.warn(
      { route: matchedRoute(c) ?? 'unmatched' },
      'edge auth rejected',
    );
    return problem(c, 'forbidden');
  };
}
