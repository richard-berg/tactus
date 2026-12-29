import { SENTRY_TUNNEL } from '@tactus/domain/edge';
import { proxy } from './proxy.ts';
import { sentryTunnel } from './sentry-tunnel.ts';

type Bindings = Parameters<typeof proxy>[1] & { SENTRY_BROWSER_DSN?: string };

// Static assets and SPA navigation go through the assets layer and its _headers.
export default {
  fetch(request: Request, env: Bindings): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === SENTRY_TUNNEL)
      return sentryTunnel(request, env.SENTRY_BROWSER_DSN);
    if (path.startsWith(SENTRY_TUNNEL + '/'))
      return Promise.resolve(new Response(null, { status: 404 }));
    return proxy(request, env);
  },
};
