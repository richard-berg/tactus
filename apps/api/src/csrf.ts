import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './context.ts';
import { problem } from './problems.ts';

/** Browser writes need at least one same-origin signal and no contradicting signal.
 * Login is protected even before the browser has a cookie. */
export function csrf(appOrigin: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const { method, path } = c.req;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
      return next();
    if (
      c.req.header('Cookie') === undefined &&
      !path.startsWith('/api/v1/auth/')
    )
      return next();
    const origin = c.req.header('Origin');
    const site = c.req.header('Sec-Fetch-Site');
    if (
      (origin === undefined && site === undefined) ||
      (origin !== undefined && origin !== appOrigin) ||
      (site !== undefined && site !== 'same-origin')
    ) {
      return problem(c, 'cross-site-request', {
        detail: 'This request must come from the Tactus web app.',
      });
    }
    await next();
  };
}
