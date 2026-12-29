// The Sentry SDK's setup (#50, ADR-018). The hooks here are the only path to Sentry.
import {
  captureException,
  extraErrorDataIntegration,
  flush,
  isInitialized,
  type NodeOptions,
} from '@sentry/node';
import type { Logger } from './logger.ts';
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
    // SENTRY_DEBUG would let the SDK print raw exceptions before beforeSend scrubs them.
    debug: false,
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
      // The SDK's process handlers print the original reason to stderr, outside redaction.
      // The composition roots install our own handlers even when there's no DSN.
      ...defaults.filter(
        ({ name }) =>
          !['Console', 'OnUnhandledRejection', 'OnUncaughtException'].includes(
            name,
          ),
      ),
      extraErrorDataIntegration({ depth: 3 }),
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

/** Install once, before loading the API or worker. Never let Node print a thrown value. */
export function installFatalHandlers(log: Logger): void {
  let exiting = false;
  const exit = () => process.exit(1);
  function fatal(
    reason: unknown,
    origin: 'unhandledRejection' | 'uncaughtException',
  ) {
    if (exiting) return;
    exiting = true;
    // A worker flush deadline may already be pending and exit before ours.
    process.exitCode = 1;
    try {
      const message =
        origin === 'unhandledRejection'
          ? 'unhandled rejection'
          : 'uncaught exception';
      log.fatal(message);
      if (!isInitialized()) return exit();

      // Preserve the SDK's fatal, unhandled event and its scrubbers. Arbitrary rejection
      // values can include bare strings that key-based redaction cannot recognize.
      captureException(
        reason instanceof Error ? reason : new Error('non-Error thrown'),
        {
          captureContext: { level: 'fatal' },
          mechanism: { handled: false, type: origin },
        },
      );
      // Even a stuck transport or an open server must not keep the process alive.
      setTimeout(exit, 2000);
      void flush(2000).then(exit, exit);
    } catch {
      exit();
    }
  }
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', (reason) => {
    fatal(reason, 'unhandledRejection');
  });
}
