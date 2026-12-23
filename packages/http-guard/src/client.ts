// The one request loop: createGuardedClient() and createTestGuardedClient() differ only in `switches`.
import { guardError, systemCode, type Hop } from './errors.ts';
import { prepare, type GuardedRequestInit } from './request.ts';
import { limitBody, toResponse } from './response.ts';
import { createDispatcher, type Dispatcher } from './transport.ts';
import { lookupName, originOf, parseUrl, vet, type Switches } from './vet.ts';

export interface GuardedClientOptions {
  /** Total, from the start of the request to the end of the body, across redirects; 1..300_000. */
  timeoutMs: number;
  /** Per connection attempt; 1..60_000; default 10_000. */
  connectTimeoutMs?: number;
  /** Decoded body bytes; 1..1_073_741_824. */
  maxResponseBytes: number;
  /** 0..10. */
  maxRedirects: number;
  /** Sent on every hop; non-empty printable ASCII. */
  userAgent: string;
}

export interface GuardedClient {
  fetch(
    input: string | URL | Request,
    init?: GuardedRequestInit,
  ): Promise<Response>;
}

const REDIRECTS = [301, 302, 303, 307, 308];
const NULL_BODY_STATUSES = [101, 103, 204, 205, 304];
/** Dropped with the body when a redirect turns a request into a GET. */
const BODY_HEADERS = [
  'content-encoding',
  'content-language',
  'content-location',
  'content-type',
];
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

function checkOptions(options: Required<GuardedClientOptions>): void {
  const integer = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;
  if (!integer(options.timeoutMs, 1, 300_000)) {
    throw new RangeError('timeoutMs must be an integer from 1 to 300000');
  }
  if (!integer(options.connectTimeoutMs, 1, 60_000)) {
    throw new RangeError('connectTimeoutMs must be an integer from 1 to 60000');
  }
  if (!integer(options.maxResponseBytes, 1, 1_073_741_824)) {
    throw new RangeError(
      'maxResponseBytes must be an integer from 1 to 1073741824',
    );
  }
  if (!integer(options.maxRedirects, 0, 10)) {
    throw new RangeError('maxRedirects must be an integer from 0 to 10');
  }
  if (!/^[\x20-\x7e]+$/.test(options.userAgent)) {
    throw new RangeError('userAgent must be non-empty printable ASCII');
  }
}

/** `work`, or the signal's reason as soon as it aborts. */
async function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // Without this, a `work` that fails after an abort would be an unhandled rejection.
  work.catch(() => {});
  signal.throwIfAborted();
  let abort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => {
      // The reason is a GuardError, or whatever the caller aborted with.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function run(
  options: Required<GuardedClientOptions>,
  switches: Switches,
  dispatcher: Dispatcher,
  input: string | URL | Request,
  init: GuardedRequestInit,
): Promise<Response> {
  const own = new AbortController();
  let at: Hop = { origin: undefined, hop: 0 };
  const timer = setTimeout(() => {
    own.abort(guardError('timeout', at));
  }, options.timeoutMs);
  let release = () => {};
  const done = () => {
    clearTimeout(timer);
  };
  let signal = own.signal;
  try {
    const caller =
      init.signal === undefined && input instanceof Request
        ? input.signal
        : init.signal;
    if (caller) signal = AbortSignal.any([caller, own.signal]);
    const request = await orAbort(
      prepare(input, init, options.userAgent),
      signal,
    );
    let { url, method, body } = request;
    const { headers, redirect } = request;

    for (let hop = 0; ; hop += 1) {
      at = { origin: originOf(url), hop };
      const addresses = await orAbort(vet(url, switches, hop), signal);
      release = dispatcher.pin(lookupName(url), addresses);

      let response;
      try {
        response = await dispatcher.send(url, {
          method,
          headers: [...headers],
          body,
          signal,
        });
      } catch (error) {
        signal.throwIfAborted();
        throw guardError('connect_failed', at, systemCode(error));
      }
      // The connection is made; later hops pin their own names.
      release();

      const { status } = response;
      const location = new Headers(response.headers).get('location');
      if (
        redirect !== 'manual' &&
        location !== null &&
        REDIRECTS.includes(status)
      ) {
        // The body of a followed or refused redirect is never read.
        response.body?.cancel().catch(() => {});
        if (redirect === 'error') {
          throw guardError('redirect_not_allowed', at);
        }
        const next = parseUrl(location, hop + 1, url);
        if (hop >= options.maxRedirects) {
          throw guardError('too_many_redirects', {
            origin: originOf(next),
            hop: hop + 1,
          });
        }
        if (next.hash === '') next.hash = url.hash;
        if (
          (status === 303 && method !== 'GET' && method !== 'HEAD') ||
          ((status === 301 || status === 302) && method === 'POST')
        ) {
          method = 'GET';
          body = null;
          for (const name of BODY_HEADERS) headers.delete(name);
        }
        if (next.origin !== url.origin) {
          for (const name of CREDENTIAL_HEADERS) headers.delete(name);
        }
        url = next;
        continue;
      }

      const empty = method === 'HEAD' || NULL_BODY_STATUSES.includes(status);
      const length = new Headers(response.headers).get('content-length');
      if (!empty && Number(length) > options.maxResponseBytes) {
        own.abort(guardError('response_too_large', at));
        signal.throwIfAborted();
      }

      const final = new URL(url);
      final.hash = '';
      const failed = at;
      const stream =
        empty || response.body === null
          ? null
          : limitBody(
              response.body,
              options.maxResponseBytes,
              signal,
              {
                tooLarge: () => {
                  own.abort(guardError('response_too_large', failed));
                },
                broken: (error) => {
                  own.abort(
                    guardError('connect_failed', failed, systemCode(error)),
                  );
                },
              },
              done,
            );
      if (stream === null) {
        response.body?.cancel().catch(() => {});
        done();
      }
      try {
        return toResponse({
          status,
          statusText: response.statusText,
          headers: response.headers,
          body: stream,
          url: final.href,
          redirected: hop > 0,
        });
      } catch {
        // A status or reason phrase that a Response can't hold.
        own.abort(guardError('connect_failed', at));
        throw own.signal.reason;
      }
    }
  } catch (error) {
    done();
    release();
    // Close the connection of a request that failed.
    own.abort(error);
    throw error;
  }
}

export function createClient(
  options: GuardedClientOptions,
  switches: Switches,
): GuardedClient {
  const checked: Required<GuardedClientOptions> = {
    timeoutMs: options.timeoutMs,
    connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
    maxResponseBytes: options.maxResponseBytes,
    maxRedirects: options.maxRedirects,
    userAgent: options.userAgent,
  };
  checkOptions(checked);
  const dispatcher = createDispatcher(checked.connectTimeoutMs);
  return {
    fetch: (input, init = {}) =>
      run(checked, switches, dispatcher, input, init),
  };
}
