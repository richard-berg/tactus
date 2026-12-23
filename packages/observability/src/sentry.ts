// The Sentry SDK's setup (#50, ADR-018). The hooks here are the only path to Sentry.
import {
  captureException,
  extraErrorDataIntegration,
  onUnhandledRejectionIntegration,
  type NodeOptions,
} from '@sentry/node';
import type { RedactionPolicy } from './redact.ts';
import { scrubBreadcrumb, scrubEvent, scrubSpan } from './sentry-scrub.ts';

export function sentryOptions(o: {
  dsn: string;
  environment: string;
  release: string;
  tracesSampleRate: number;
  policy: RedactionPolicy;
  transport?: NodeOptions['transport'];
}): NodeOptions {
  const { policy, transport } = o;
  return {
    dsn: o.dsn,
    environment: o.environment,
    release: o.release,
    tracesSampleRate: o.tracesSampleRate,
    // Without a sampler, a caller's `sentry-trace` header marked as sampled overrides the rate, so
    // anyone could have requests traced at rate 0.
    tracesSampler: () => o.tracesSampleRate,
    // Deprecated for `dataCollection` in v11; this is still v10's switch for "collect the least".
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    sendDefaultPii: false,
    includeLocalVariables: false,
    maxBreadcrumbs: 50,
    // No `sentry-trace` or `baggage` headers on outgoing requests: baggage names the DSN's key
    // and the release, and no service of ours reads them.
    tracePropagationTargets: [],
    integrations: (defaults) => [
      ...defaults.filter((integration) => integration.name !== 'Console'),
      extraErrorDataIntegration({ depth: 3 }),
      // Keeps Node's behaviour: an unhandled rejection ends the process. The default only warns,
      // printing the reason with `console`.
      onUnhandledRejectionIntegration({ mode: 'strict' }),
    ],
    beforeSend: (event, hint) => scrubEvent(event, hint, policy),
    beforeSendTransaction: (event, hint) => scrubEvent(event, hint, policy),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb, policy),
    beforeSendSpan: (span) => scrubSpan(span, policy),
    ...(transport === undefined ? {} : { transport }),
  };
}

export interface ErrorReporter {
  capture(
    err: unknown,
    ctx: { requestId: string; method?: string; route?: string },
  ): void;
}

/** Sends errors to Sentry. Call `Sentry.init(sentryOptions(…))` first. */
export function createSentryReporter(): ErrorReporter {
  return {
    capture(err, ctx) {
      captureException(err, { tags: { ...ctx } });
    },
  };
}

export const noopErrorReporter: ErrorReporter = { capture: () => undefined };
