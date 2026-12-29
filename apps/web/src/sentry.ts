import {
  breadcrumbsIntegration,
  captureException,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
  makeFetchTransport,
  type Breadcrumb,
  type ErrorEvent,
  type EventHint,
  type Exception,
} from '@sentry/browser';
import { SENTRY_PLACEHOLDER_DSN, SENTRY_TUNNEL } from '@tactus/domain/edge';
import {
  scrubBreadcrumb,
  scrubEvent,
  stripUrl,
} from '@tactus/observability/sentry-scrub';
import { z } from 'zod';
import { browserRedactionPolicy as policy } from './redaction-policy.ts';

interface BrowserSentryConfig {
  release: string;
  environment: string;
  enabled: boolean;
}

// The composition root first requires a production build with explicit opt-in.
export function browserSentryConfig(
  host: string,
  release: unknown,
): BrowserSentryConfig {
  const environment =
    host === 'jointactus.com'
      ? 'production'
      : host === 'staging.jointactus.com'
        ? 'staging'
        : 'local';
  const sha = z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .safeParse(release);
  return {
    environment,
    release: sha.data ?? '',
    enabled: environment !== 'local' && sha.success,
  };
}

const id = z.uuid();
const pages = new Set([
  'people',
  'schedule',
  'events',
  'productions',
  'roster',
  'attendance',
]);

function sameOriginUrl(value: string): URL | null {
  try {
    const url = new URL(value, location.origin);
    return url.protocol === location.protocol && url.origin === location.origin
      ? url
      : null;
  } catch {
    return null;
  }
}

// Only reviewed SPA path components and IDs may survive. Redact the org slug
// itself and apply the shared fallback to any other URL, including feeds.
function browserPath(value: unknown) {
  if (typeof value !== 'string') return stripUrl('');
  const url = sameOriginUrl(value);
  if (url) {
    const [, prefix, slug, ...parts] = url.pathname.split('/');
    if (
      prefix === 'o' &&
      slug &&
      parts.every(
        (part) => !part || pages.has(part) || id.safeParse(part).success,
      )
    )
      return ['/o/:slug', ...parts].join('/');
  }
  return stripUrl(value);
}

function browserBreadcrumb(raw: Breadcrumb): Breadcrumb | null {
  const crumb = scrubBreadcrumb(raw, policy);
  if (!crumb) return null;
  const { category, data, timestamp } = crumb;
  const time = typeof timestamp === 'number' ? { timestamp } : {};
  if (category === 'navigation') {
    return {
      category,
      ...time,
      data: {
        from: browserPath(data?.['from']),
        to: browserPath(data?.['to']),
      },
    };
  }
  if (category !== 'fetch') return null;
  const method: unknown = data?.['method'];
  const status: unknown = data?.['status_code'];
  return {
    category,
    ...time,
    type: 'http',
    data: {
      url: browserPath(raw.data?.['url']),
      ...(typeof method === 'string' &&
      /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method)
        ? { method }
        : {}),
      ...(typeof status === 'number' ? { status_code: status } : {}),
    },
  };
}

const errorTypes = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'AggregateError',
  'DOMException',
  'UnhandledRejection',
]);

// Browser exceptions, including errors from dependencies and primitive
// rejections, can put input text in names, messages, functions and source URLs.
function browserException({
  type,
  mechanism,
  stacktrace,
}: Exception): Exception {
  const frames = stacktrace?.frames?.map(({ filename, lineno, colno }) => {
    const url = filename && sameOriginUrl(filename);
    const asset =
      url && /^\/assets\/(index|sentry)-[\w-]{8}\.js$/.test(url.pathname);
    return {
      filename: asset ? url.pathname : '/[redacted]',
      ...(typeof lineno === 'number' ? { lineno } : {}),
      ...(typeof colno === 'number' ? { colno } : {}),
    };
  });
  return {
    type: type && errorTypes.has(type) ? type : 'Error',
    value:
      mechanism?.type === 'auto.browser.global_handlers.onunhandledrejection'
        ? 'Unhandled promise rejection'
        : 'Browser error',
    ...(frames ? { stacktrace: { frames } } : {}),
    ...(mechanism
      ? {
          mechanism: {
            type: 'generic',
            handled: mechanism.handled !== false,
          },
        }
      : {}),
  };
}

function browserEvent(
  event: ErrorEvent,
  hint: EventHint,
  config: BrowserSentryConfig,
): ErrorEvent {
  const clean = scrubEvent(event, hint, policy);
  // Use an allowlist. In particular no request, serialized rejection, user,
  // trace metadata (also copied into envelope headers), or arbitrary context.
  return {
    type: undefined,
    platform: 'javascript',
    level: 'error',
    release: config.release,
    environment: config.environment,
    ...(clean.event_id && /^[a-f0-9]{32}$/.test(clean.event_id)
      ? { event_id: clean.event_id }
      : {}),
    ...(typeof clean.timestamp === 'number'
      ? { timestamp: clean.timestamp }
      : {}),
    exception: {
      values: clean.exception?.values?.map(browserException) ?? [
        { type: 'Error', value: 'Browser error' },
      ],
    },
    // Apply the same allowlist to scope breadcrumbs. The server's URL scrubber
    // alone would also discard reviewed SPA paths from fetch breadcrumbs.
    breadcrumbs:
      event.breadcrumbs?.flatMap((crumb) => browserBreadcrumb(crumb) ?? []) ??
      [],
  };
}

export function initBrowserSentry(config: BrowserSentryConfig): void {
  if (!config.enabled) return;
  const scrubbed = new WeakSet<object>();
  init({
    dsn: SENTRY_PLACEHOLDER_DSN,
    tunnel: SENTRY_TUNNEL,
    release: config.release,
    environment: config.environment,
    debug: false,
    // v10's privacy switch, deprecated for dataCollection in v11.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    sendDefaultPii: false,
    sendClientReports: false,
    tracesSampleRate: 0,
    tracesSampler: () => 0,
    tracePropagationTargets: [],
    beforeSendTransaction: () => null,
    defaultIntegrations: false,
    integrations: [
      breadcrumbsIntegration({
        dom: false,
        console: false,
        xhr: false,
        sentry: false,
        history: true,
        fetch: true,
      }),
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
    ],
    beforeBreadcrumb: browserBreadcrumb,
    beforeSend(event, hint) {
      const safe = browserEvent(event, hint, config);
      delete hint.attachments;
      scrubbed.add(safe);
      return safe;
    },
    transportOptions: {
      fetchOptions: {
        credentials: 'omit',
        mode: 'same-origin',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      },
    },
    transport(options) {
      const transport = makeFetchTransport(options, window.fetch.bind(window));
      return {
        flush: (timeout) => transport.flush(timeout),
        send(envelope) {
          // Internal SDK errors can bypass beforeSend. Exclude them, attachments
          // and every other item that did not go through our error hook.
          const [item] = envelope[1];
          if (
            envelope[1].length !== 1 ||
            item[0].type !== 'event' ||
            typeof item[1] !== 'object' ||
            !scrubbed.has(item[1])
          )
            return Promise.resolve({});
          return transport.send(envelope);
        },
      };
    },
  });
}

export function captureBrowserError(error: unknown): void {
  captureException(error);
}
