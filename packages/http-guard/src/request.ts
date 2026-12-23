// Turns fetch()'s arguments into a request that can be replayed on a redirect.
import { guardError, type Hop } from './errors.ts';
import { originOf, parseUrl } from './vet.ts';

export type GuardedRequestInit = Omit<
  RequestInit,
  'body' | 'redirect' | 'window' | 'mode' | 'credentials' | 'dispatcher'
> & {
  /** Replayable on a 307 or 308; streams are rejected. */
  body?: string | Uint8Array | URLSearchParams | null;
  redirect?: 'follow' | 'manual' | 'error';
};

export interface PreparedRequest {
  url: URL;
  method: string;
  headers: Headers;
  body: Uint8Array | null;
  redirect: 'follow' | 'manual' | 'error';
}

/** The client owns these: a caller's Host would change the name TLS verifies. */
const CONNECTION_HEADERS = [
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const NORMALIZED_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'];

function headersOf(init: GuardedRequestInit['headers']): Headers {
  try {
    const headers = new Headers(init);
    for (const name of CONNECTION_HEADERS) headers.delete(name);
    return headers;
  } catch {
    // The platform's message quotes the value, which may be a credential.
    throw new TypeError('invalid request header');
  }
}

async function bodyOf(
  input: unknown,
  headers: Headers,
  request: Request | undefined,
  at: Hop,
): Promise<Uint8Array | null> {
  const defaultType = (type: string) => {
    if (!headers.has('content-type')) headers.set('content-type', type);
  };
  if (input === undefined) {
    if (!request?.body) return null;
    try {
      return new Uint8Array(await request.arrayBuffer());
    } catch {
      throw guardError('unsupported_body', at);
    }
  }
  if (input === null) return null;
  if (typeof input === 'string') {
    defaultType('text/plain;charset=UTF-8');
    return new TextEncoder().encode(input);
  }
  if (input instanceof URLSearchParams) {
    defaultType('application/x-www-form-urlencoded;charset=UTF-8');
    return new TextEncoder().encode(input.toString());
  }
  if (input instanceof Uint8Array) return new Uint8Array(input);
  throw guardError('unsupported_body', at);
}

export async function prepare(
  input: string | URL | Request,
  init: GuardedRequestInit,
  userAgent: string,
): Promise<PreparedRequest> {
  if (init.integrity) {
    // undici would buffer the whole body to check it, past the size cap.
    throw new TypeError('integrity is not supported');
  }
  const request = input instanceof Request ? input : undefined;
  const url = parseUrl(input instanceof Request ? input.url : input, 0);
  const at: Hop = { origin: originOf(url), hop: 0 };
  const given = init.method ?? request?.method ?? 'GET';
  const upper = given.toUpperCase();
  const method = NORMALIZED_METHODS.includes(upper) ? upper : given;
  const headers = headersOf(init.headers ?? request?.headers);
  const body = await bodyOf(init.body, headers, request, at);
  if (body !== null && (method === 'GET' || method === 'HEAD')) {
    throw guardError('unsupported_body', at);
  }
  headers.set('user-agent', userAgent);
  return {
    url,
    method,
    headers,
    body,
    redirect: init.redirect ?? request?.redirect ?? 'follow',
  };
}
