// The Sentry hooks' scrubbers (#50; ADR-017, invariant 10). SDK-agnostic: only types come from
// @sentry/core, so browser error reporting (#147) can reuse them. Events are redacted by key, like
// log fields, and everything that could carry a request body, cookie, or query string is removed.
// None of them throws or drops an event.
import type { Breadcrumb, Event, EventHint, SpanJSON } from '@sentry/core';
import {
  redact,
  REDACTED,
  trailingFrames,
  type RedactionPolicy,
} from './redact.ts';

// Browser callers can construct the policy without loading the Node logger.
export { redactionPolicy, type RedactionPolicy } from './redact.ts';

type Bag = Record<string, unknown>;
type Exception = NonNullable<NonNullable<Event['exception']>['values']>[number];
type Frame = NonNullable<
  NonNullable<Exception['stacktrace']>['frames']
>[number];

/** Keys in breadcrumb, span, and trace data that hold a URL. */
const URL_KEYS = new Set([
  'url',
  'http.url',
  'http.target',
  'http.route',
  'http.request.url',
  'url.full',
  'url.original',
  'url.path',
  'path',
  'http.path',
  'request_uri',
  'path_info',
  'original_url',
  'http.request.path',
  'http.request.uri',
  'http.request.target',
  'http.request.full_url',
  'sentry.transaction',
]);
/**
 * Keys that hold only a query string, a fragment, a body, or cookies. The SDK records each cookie
 * under its own name, which redaction by key can't match.
 */
const DROPPED_KEYS =
  /^(query_string|(http|url)\.(query|fragment)|http\.(request|response)\.(body|header\.(set[-_])?cookie)(\..*)?)$/;
/** Headers the SDK records as span attributes, one key each. */
const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\.(.+)$/;
/** Headers whose value is a URL. */
const URL_HEADERS =
  /^(referer|(?:content[-_])?location|link|refresh|x[-_](?:original|forwarded|rewrite)[-_]ur[il])$/i;
/** Header names that say they hold a credential: `redact()` knows only the exact ones. */
const CREDENTIAL_HEADERS =
  /auth(?!ority)|token|secret|session|passw|key|jwt|assertion|cookie|signature|credential|[cx]srf/i;
const MAX_ERRORS = 100;

const HTTP_METHOD =
  /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)\s+/i;
const HTTP_ORIGIN = /^https?:\/\/[^/?#\\\s]+/i;

/**
 * Only emit reviewed route patterns and fixed fallback text.
 * Personal feed URLs contain credentials, even when they omit the .ics extension.
 * Unknown paths, including future credential-bearing routes, fail closed.
 * Never derive a safe segment from its length, encoding or apparent contents.
 */
function routePattern(path: string): string {
  if (path === '/' || path === '/healthz' || path === '/readyz') return path;
  if (/^\/feeds\/[^/\\\s]+$/.test(path)) return '/feeds/:token';
  return '/[redacted]';
}

/**
 * Scrub absolute URLs, request targets and HTTP transaction names.
 * Discard the authority too, so malformed userinfo cannot survive.
 * Applying this twice gives the same result.
 */
export function stripUrl(url: string): string {
  const cut = url.search(/[?#]/);
  const target = (cut < 0 ? url : url.slice(0, cut)).trim();
  const method = HTTP_METHOD.exec(target)?.[1];
  const path = target.replace(HTTP_METHOD, '').replace(HTTP_ORIGIN, '');
  const pattern = routePattern(path);

  return method === undefined ? pattern : `${method.toUpperCase()} ${pattern}`;
}

/** Preserve ordinary operation names while scrubbing path-bearing names. */
function scrubName(value: string, policy: RedactionPolicy): string {
  if (HTTP_METHOD.test(value) || /[/\\]|%2f|%5c|\.ics(?:$|[?#])/i.test(value)) {
    return safe(stripUrl(value), policy);
  }
  const cut = value.search(/[?#]/);
  return safe(cut < 0 ? value : value.slice(0, cut), policy);
}

/** Unexpected URL attribute shapes must never pass through unchanged. */
function scrubUrlValue(value: unknown): string {
  return typeof value === 'string' ? stripUrl(value) : REDACTED;
}
function isBag(value: unknown): value is Bag {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Sentry's integrations copy an error's properties into plain objects, where `redact()` can't
 * recognize a Drizzle error by its class. Its `params` go, by shape.
 */
function dropParams(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropParams);
  if (!isBag(value)) return value;
  const drizzle = typeof value['query'] === 'string';
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(drizzle && key === 'params'))
      .map(([key, item]) => [key, dropParams(item)]),
  );
}

/**
 * A redacted, JSON-safe copy. It keeps the value's shape, except that redacted or unserializable
 * parts become strings, which Sentry accepts anywhere in an event.
 */
function safe<T>(value: T, policy: RedactionPolicy): T {
  return dropParams(redact(value, policy)) as T;
}

/** `data` of a breadcrumb, a span, or the trace context. */
function scrubData<T>(data: T, policy: RedactionPolicy): T {
  const redacted: unknown = safe(data, policy);
  if (!isBag(redacted)) return redacted as T;
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(redacted)) {
    const normalized = key.toLowerCase();
    if (DROPPED_KEYS.test(normalized)) continue;

    const header = HEADER_ATTRIBUTE.exec(normalized)?.[1];
    if (header !== undefined) {
      entries.push([key, scrubHeaders({ [header]: value }, policy)[header]]);
    } else if (URL_KEYS.has(normalized)) {
      entries.push([key, scrubUrlValue(value)]);
    } else {
      entries.push([key, value]);
    }
  }
  return Object.fromEntries(entries) as T;
}

/** Preserve a few fixed negotiation values. Raw headers (even User-Agent)
 * can contain absolute URLs, proxy paths or escaped transaction names. */
function scrubHeaders(headers: unknown, policy: RedactionPolicy): Bag {
  const redacted = safe(headers, policy);
  if (!isBag(redacted)) return {};
  return Object.fromEntries(
    Object.entries(redacted).map(([key, value]) => {
      if (CREDENTIAL_HEADERS.test(key)) return [key, REDACTED];
      if (URL_HEADERS.test(key)) return [key, scrubUrlValue(value)];
      if (typeof value === 'string') {
        if (
          /^(?:accept|content[-_]type)$/i.test(key) &&
          /^(?:text\/(?:html|plain)|application\/json|\*\/\*)$/i.test(value)
        )
          return [key, value];
        if (/^user[-_]agent$/i.test(key) && /^[a-z0-9_-]+$/i.test(value))
          return [key, value];
        if (/^content[-_]length$/i.test(key) && /^\d+$/.test(value))
          return [key, value];
      }
      return [key, REDACTED];
    }),
  );
}
/** Drops `console` breadcrumbs, which hold whatever was printed. */
export function scrubBreadcrumb(
  breadcrumb: Breadcrumb,
  policy: RedactionPolicy,
): Breadcrumb | null {
  try {
    if (breadcrumb.category === 'console') return null;

    const { message, data, category } = breadcrumb;
    const http =
      breadcrumb.type === 'http' ||
      category === 'xhr' ||
      category === 'http' ||
      category === 'fetch';

    return {
      ...breadcrumb,
      ...(message === undefined
        ? {}
        : {
            message: http ? stripUrl(message) : safe(message, policy),
          }),
      ...(data === undefined ? {} : { data: scrubData(data, policy) }),
    };
  } catch {
    return { message: REDACTED };
  }
}

function hasHttpData(data: unknown): boolean {
  return (
    isBag(data) &&
    Object.keys(data).some(
      (key) =>
        URL_KEYS.has(key.toLowerCase()) || /^(?:http|url)(?:\.|$)/i.test(key),
    )
  );
}

export function scrubSpan(span: SpanJSON, policy: RedactionPolicy): SpanJSON {
  try {
    const { description, data, links } = span;
    return {
      ...span,
      ...(description === undefined
        ? {}
        : {
            description:
              /^http(?:\.|$)/i.test(span.op ?? '') ||
              (!span.op && hasHttpData(data))
                ? stripUrl(description)
                : scrubName(description, policy),
          }),
      data: scrubData(data, policy),
      ...(links === undefined
        ? {}
        : {
            links: safe(links, policy).map((link) => ({
              ...link,
              ...(link.attributes === undefined
                ? {}
                : { attributes: scrubData(link.attributes, policy) }),
            })),
          }),
    };
  } catch {
    const { span_id, trace_id, start_timestamp, timestamp } = span;
    return {
      span_id,
      trace_id,
      start_timestamp,
      ...(timestamp === undefined ? {} : { timestamp }),
      data: {},
    };
  }
}

function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/**
 * `error` and every error reachable from it the ways Sentry finds them: through `cause`, an `errors`
 * array on any error, and the properties of a thrown object that isn't an error.
 */
function errorsFrom(...roots: unknown[]): Error[] {
  const found = new Set<Error>();
  const queue = [...roots];
  while (queue.length > 0 && found.size < MAX_ERRORS) {
    const next = queue.shift();
    if (!isError(next)) {
      if (roots.includes(next) && isBag(next)) {
        queue.push(...Object.values(next).filter(isError));
      }
      continue;
    }
    if (found.has(next)) continue;
    found.add(next);
    queue.push(next.cause);
    if ('errors' in next && Array.isArray(next.errors)) {
      queue.push(...(next.errors as unknown[]));
    }
  }
  return [...found];
}

/**
 * For a thrown object that isn't an error, Sentry's value is its `message`, or a sentence that holds
 * it. Such an object can be a database error's copy, so its message is redacted as that error's is.
 */
function withoutMessageOf(
  value: string,
  thrown: unknown,
  policy: RedactionPolicy,
): string {
  if (isError(thrown) || !isBag(thrown)) return value;
  const { message } = thrown;
  if (typeof message !== 'string' || message === '') return value;
  const redacted = redact(thrown, policy);
  const safeMessage = isBag(redacted) ? redacted['message'] : undefined;
  return value.replaceAll(message, () =>
    typeof safeMessage === 'string' ? safeMessage : REDACTED,
  );
}

/** An exception's `value` is an error's message, possibly cut short with `...`. */
function isMessageOf(value: string, message: string): boolean {
  if (value === message) return true;
  return value.endsWith('...') && message.startsWith(value.slice(0, -3));
}

/**
 * The redacted form of an exception value: the message of the matching error after `redact()`,
 * which knows the error's class and fields. Without one, `redact()` of the string.
 */
function exceptionValue(
  value: string,
  errors: Error[],
  thrown: unknown,
  policy: RedactionPolicy,
): string {
  for (const error of errors) {
    if (!isMessageOf(value, error.message)) continue;
    const redacted = redact(error, policy);
    if (isBag(redacted) && typeof redacted['message'] === 'string') {
      return redacted['message'];
    }
    return REDACTED;
  }
  return safe(withoutMessageOf(value, thrown, policy), policy);
}

/**
 * The real stack-frame lines of the errors: those after the message. Sentry's parser matches `at `
 * anywhere in a line, so a message holding a value can become a frame.
 */
function frameLines(errors: Error[]): string[] {
  return errors.flatMap(({ message, stack }) => {
    if (typeof stack !== 'string') return [];
    const at = message === '' ? -1 : stack.indexOf(message);
    const after = at < 0 ? 0 : at + message.length;
    return stack.slice(trailingFrames(stack, after)).split('\n').slice(1);
  });
}

function isRealFrame(frame: Frame, lines: string[]): boolean {
  const { filename, lineno, colno, function: name } = frame;
  const location =
    lineno === undefined
      ? ''
      : `:${String(lineno)}:${colno === undefined ? '' : String(colno)}`;
  // Sentry strips `file://`, and writes `?` or `Type.?` for a function it can't name.
  const method = name?.split('.').at(-1) ?? '?';
  return lines.some(
    (line) =>
      line.includes(`${filename ?? ''}${location}`) &&
      (method === '?' || line.includes(method)),
  );
}

function scrubException(
  exception: Exception,
  errors: Error[],
  thrown: unknown,
  lines: string[] | undefined,
  policy: RedactionPolicy,
): Exception {
  const { value, stacktrace, mechanism } = exception;
  const frames = stacktrace?.frames
    ?.filter((frame) => lines === undefined || isRealFrame(frame, lines))
    .map((frame) => {
      const kept = { ...frame };
      delete kept.vars;
      return kept;
    });
  return {
    ...exception,
    ...(value === undefined
      ? {}
      : { value: exceptionValue(value, errors, thrown, policy) }),
    ...(frames === undefined ? {} : { stacktrace: { ...stacktrace, frames } }),
    ...(mechanism === undefined ? {} : { mechanism: safe(mechanism, policy) }),
  };
}

/**
 * `extraErrorDataIntegration` copies the error's properties into a context named for it, turning
 * nested errors into strings that redaction can't read. Rebuild it from the redacted error.
 */
function errorContext(
  contexts: NonNullable<Event['contexts']>,
  error: unknown,
  policy: RedactionPolicy,
): NonNullable<Event['contexts']> {
  if (!isError(error)) return contexts;
  const name = error.name || error.constructor.name;
  if (contexts[name] === undefined) return contexts;
  const redacted = redact(error, policy);
  if (!isBag(redacted)) return { ...contexts, [name]: {} };
  const own = { ...redacted };
  delete own['type'];
  delete own['message'];
  delete own['stack'];
  return { ...contexts, [name]: own };
}

function scrubContexts(
  contexts: NonNullable<Event['contexts']>,
  hint: EventHint | undefined,
  policy: RedactionPolicy,
): NonNullable<Event['contexts']> {
  const out = safe(
    errorContext(contexts, hint?.originalException, policy),
    policy,
  );
  const data = out.trace?.data;
  return data === undefined
    ? out
    : ({
        ...out,
        trace: { ...out.trace, data: scrubData(data, policy) },
      } as typeof out);
}

function scrubRequest(
  request: NonNullable<Event['request']>,
  policy: RedactionPolicy,
): NonNullable<Event['request']> {
  const out = { ...request };
  delete out.data;
  delete out.cookies;
  delete out.query_string;
  // CGI environments duplicate request URIs and arbitrary inbound headers.
  delete out.env;
  const { url, headers } = out;
  return {
    ...out,
    ...(url === undefined ? {} : { url: stripUrl(url) }),
    ...(headers === undefined
      ? {}
      : { headers: scrubHeaders(headers, policy) as typeof headers }),
  };
}

/**
 * The SDK copies the transaction name from here into the envelope header, after `beforeSend` has
 * run on the event itself.
 */
function scrubMetadata(
  metadata: NonNullable<Event['sdkProcessingMetadata']>,
  policy: RedactionPolicy,
  http: boolean,
): NonNullable<Event['sdkProcessingMetadata']> {
  const context = metadata.dynamicSamplingContext;
  if (context?.transaction === undefined) return metadata;
  return {
    ...metadata,
    dynamicSamplingContext: {
      ...context,
      transaction: http
        ? stripUrl(context.transaction)
        : scrubName(context.transaction, policy),
    },
  };
}

function scrub<E extends Event>(
  event: E,
  hint: EventHint | undefined,
  policy: RedactionPolicy,
): E {
  const out: E = { ...event };
  const errors = errorsFrom(hint?.originalException);
  // With no error to compare with, frames can't have come from a message.
  const stacks = errorsFrom(hint?.originalException, hint?.syntheticException);
  const lines = stacks.length === 0 ? undefined : frameLines(stacks);
  const exceptions = (values: Exception[]) =>
    values.map((value) =>
      scrubException(value, errors, hint?.originalException, lines, policy),
    );

  if (out.exception?.values !== undefined) {
    out.exception = { values: exceptions(out.exception.values) };
  }
  if (out.threads !== undefined) out.threads = { values: [] };
  if (out.message !== undefined) out.message = safe(out.message, policy);
  if (out.logentry !== undefined) out.logentry = safe(out.logentry, policy);
  // A relative URL can consist of a single credential, with no slash or method.
  const op = out.contexts?.trace?.op;
  const http =
    out.transaction_info?.source === 'url' ||
    out.transaction_info?.source === 'route' ||
    out.request?.method !== undefined ||
    out.request?.url !== undefined ||
    hasHttpData(out.contexts?.trace?.data) ||
    (typeof op === 'string' && /^http(?:\.|$)/i.test(op));
  if (out.transaction !== undefined) {
    out.transaction = http
      ? stripUrl(out.transaction)
      : scrubName(out.transaction, policy);
  }
  if (out.fingerprint !== undefined) {
    out.fingerprint = safe(out.fingerprint, policy);
  }
  if (out.extra !== undefined) out.extra = safe(out.extra, policy);
  if (out.tags !== undefined) out.tags = scrubData(out.tags, policy);
  if (out.user !== undefined) out.user = safe(out.user, policy);
  if (out.contexts !== undefined) {
    out.contexts = scrubContexts(out.contexts, hint, policy);
  }
  if (out.request !== undefined) {
    out.request = scrubRequest(out.request, policy);
  }
  if (out.sdkProcessingMetadata !== undefined) {
    out.sdkProcessingMetadata = scrubMetadata(
      out.sdkProcessingMetadata,
      policy,
      http,
    );
  }
  if (out.breadcrumbs !== undefined) {
    out.breadcrumbs = out.breadcrumbs.flatMap(
      (crumb) => scrubBreadcrumb(crumb, policy) ?? [],
    );
  }
  if (out.spans !== undefined) {
    out.spans = out.spans.map((span) => scrubSpan(span, policy));
  }
  return out;
}

function read(get: () => unknown): string | undefined {
  try {
    const value = get();
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What's sent when an event can't be scrubbed: never the raw one, and never nothing. */
function minimal(event: Event): Event {
  const id = read(() => event.event_id);
  const level = read(() => event.level);
  const type = read(() => event.exception?.values?.[0]?.type);
  return {
    ...(id === undefined ? {} : { event_id: id }),
    ...(level === undefined ? {} : { level: level as Event['level'] & string }),
    exception: { values: [{ type: type ?? 'Error', value: REDACTED }] },
    tags: { scrub_failed: 'true' },
  };
}

/** For `beforeSend` and `beforeSendTransaction`. */
export function scrubEvent<E extends Event>(
  event: E,
  hint: EventHint | undefined,
  policy: RedactionPolicy,
): E {
  try {
    return scrub(event, hint, policy);
  } catch {
    // An error event's shape, whatever was sent: the SDK needs no other field.
    return minimal(event) as E;
  }
}
