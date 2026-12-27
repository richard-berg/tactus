import type { Clock } from '@tactus/clock';
import type { Logger } from '@tactus/observability';
import type { ErrorReporter } from '@tactus/observability/sentry';

import type { MailAddress, MailProvider } from '@tactus/mail';
import type { PoolClient } from 'pg';

import type { SessionInfo } from './auth/auth.ts';

export type Actor =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'person';
      readonly personId: string;
      readonly sessionId: string;
    };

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
  readonly clock: Clock;
  readonly logger: Logger;
  readonly pool: { connect(): Promise<PoolClient> };
  readonly mail: MailProvider;
  readonly appOrigin: string;
  readonly auth: {
    readonly secret: string;
    readonly mailFrom: MailAddress;
  };
  readonly errorReporter?: ErrorReporter;
}

export interface AppEnv {
  Variables: {
    ctx: RequestContext;
    sessionInfo?: SessionInfo;
  };
}
