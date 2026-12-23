import type { Clock } from '@tactus/clock';
import type { Logger } from '@tactus/observability';
import type { ErrorReporter } from '@tactus/observability/sentry';

/** Who is making the request. #71 adds signed-in people and credentials. */
export type Actor = { readonly kind: 'anonymous' };

/**
 * Everything a handler needs about the current request, built fresh for each one before any other
 * middleware runs. It doesn't depend on Hono. #144 widens it with the org and the actor (X8), and #59
 * with time travel.
 */
export interface RequestContext {
  /** The injected clock. Read time only through it. */
  readonly clock: Clock;
  /** A lowercase UUIDv7, also sent as `X-Request-Id` and in every problem's `instance`. */
  readonly requestId: string;
  readonly actor: Actor;
  /** The app's logger, bound to `requestId`. */
  readonly log: Logger;
}

export interface AppDeps {
  clock: Clock;
  logger: Logger;
  /** Where unhandled errors go. Defaults to nowhere. */
  errorReporter?: ErrorReporter;
}

/** The Hono environment: handlers read the context as `c.var.ctx`. */
export interface AppEnv {
  Variables: { ctx: RequestContext };
}
