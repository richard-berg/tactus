import type { ReportKindRegistry } from '@tactus/notify';
import type { Permissions, CommandContext } from '@tactus/commands';
import type { OrgStatus } from '@tactus/domain';
import type { Clock, TimeContext } from '@tactus/clock';
import type { Logger } from '@tactus/observability';
import type { ImportApiRegistration } from '@tactus/import/api';
import type { SecretWriter } from '@tactus/secrets';
import type { ErrorReporter } from '@tactus/observability/sentry';

import type { MailProvider, OrgMailer } from '@tactus/mail';
import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { PoolClient } from 'pg';

import type { SessionInfo } from './auth/auth.ts';
import type { AppConfig } from './config.ts';

export type Actor =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'person';
      readonly personId: string;
      readonly sessionId: string;
    };

export interface OrgContext {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: OrgStatus;
  readonly locale: string;
  readonly timeZone: string;
}

/**
 * Everything a handler needs about the current request, built fresh for each one before any other
 * middleware runs. It doesn't depend on Hono.
 */
export interface RequestContext extends TimeContext {
  /** A lowercase UUIDv7, also sent as `X-Request-Id` and in every problem's `instance`. */
  readonly requestId: string;
  readonly actor: Actor;
  readonly org?: OrgContext;
  readonly orgPersonId?: string;
  readonly permissions?: Permissions;
  /** The app's logger, bound to `requestId`. */
  readonly log: Logger;
}

/** Translate a session actor to the database's person actor. */
export function commandContext(
  ctx: RequestContext,
  orgId: string | null,
): Omit<CommandContext, 'source'> {
  if (ctx.actor.kind !== 'person') throw new Error('Missing person actor');
  return {
    actor: { kind: 'person', id: ctx.actor.personId },
    requestId: ctx.requestId,
    clock: ctx.clock,
    wallClock: ctx.wallClock,
    timeTravel: ctx.timeTravel,
    orgId,
  };
}

export interface AppDeps {
  readonly reports?: ReportKindRegistry;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly pool: { connect(): Promise<PoolClient> };
  readonly mail: MailProvider;
  readonly orgMailer: OrgMailer;
  readonly appOrigin: string;
  readonly notifyMailDomain?: string | undefined;
  readonly auth: AppConfig['auth'];
  readonly errorReporter?: ErrorReporter;
  readonly imports?: ImportApiRegistration;
  readonly secretWriter?: SecretWriter;
}

export interface AppEnv {
  Bindings: { incoming?: { socket: { remoteAddress?: string | undefined } } };
  Variables: {
    ctx: RequestContext;
    pool: AppDeps['pool'];
    sessionInfo?: SessionInfo;
  };
}

/** The handler's registered pattern, safe to log even before it runs. */
export function matchedRoute(c: Context<AppEnv>): string | null {
  const handlers = matchedRoutes(c).filter((route) => route.method !== 'ALL');
  return handlers.at(-1)?.path ?? null;
}
