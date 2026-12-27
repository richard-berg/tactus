// The Sentry scrubbers (#50): one case for each row of the field table, with a canary in each input.
import type { Breadcrumb, Event, SpanJSON } from '@sentry/core';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { hostileInputs } from './fixtures/hostile.ts';
import { redactionPolicy, REDACTED } from './redact.ts';
import {
  scrubBreadcrumb,
  scrubEvent,
  scrubSpan,
  stripUrl,
} from './sentry-scrub.ts';
import { canary, expectNoCanaries } from './testing.ts';

const policy = redactionPolicy([{ key: 'privateNote', name: 'private_note' }]);

const URL_KEYS = ['url', 'http.url', 'url.full', 'http.target'];
const urlData = (value: string) =>
  Object.fromEntries(
    URL_KEYS.map((key) => [key, `https://app.invalid/a?q=${value}#${value}`]),
  );
const strippedUrls = Object.fromEntries(
  URL_KEYS.map((key) => [key, '/[redacted]']),
);

const span = (value: string): SpanJSON => ({
  span_id: '00f067aa0ba902b7',
  trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
  start_timestamp: 1,
  description: `GET https://app.invalid/a?q=${value}`,
  data: { ...urlData(value), privateNote: value },
});

test.each([
  ['https://app.invalid/a?q=1#f', '/[redacted]'],
  ['/a#f?q', '/[redacted]'],
  ['https://user:secret@app.invalid/a', '/[redacted]'],
  ['/a', '/[redacted]'],
])('stripUrl(%s)', (url, stripped) => {
  expect(stripUrl(url)).toBe(stripped);
});

test('relative URL transactions are removed from events and envelope metadata', () => {
  const transaction = 'relative-canary';
  const out = scrubEvent<Event>(
    {
      transaction,
      transaction_info: { source: 'url' },
      sdkProcessingMetadata: { dynamicSamplingContext: { transaction } },
    },
    undefined,
    policy,
  );
  expect(out.transaction).toBe('/[redacted]');
  expect(out.sdkProcessingMetadata?.dynamicSamplingContext?.transaction).toBe(
    '/[redacted]',
  );
  expect(JSON.stringify(out)).not.toContain(transaction);
});

describe('each field gets its treatment', () => {
  test('exception values are the redacted messages of the cause chain', () => {
    const note = canary('private_note');
    const root = Object.assign(
      new Error(`invalid input syntax for type uuid: "${note}"`),
      { code: '22P02', severity: 'ERROR' },
    );
    const outer = new Error('save failed', { cause: root });
    const event: Event = {
      exception: {
        // Sentry's order: causes first.
        values: [
          { type: 'error', value: root.message },
          { type: 'Error', value: outer.message },
        ],
      },
    };
    const out = scrubEvent(event, { originalException: outer }, policy);
    expect(out.exception?.values?.map((v) => v.value)).toEqual([
      'invalid input syntax for type uuid',
      'save failed',
    ]);
  });

  test('without a matching error, redact() is applied to the value', () => {
    const note = canary('private_note');
    const event: Event = {
      exception: {
        values: [{ value: `Failed query: insert $1\nparams: ${note}` }],
      },
    };
    const out = scrubEvent(event, undefined, policy);
    expect(out.exception?.values?.[0]?.value).toBe('Failed query: insert $1');
  });

  // Sentry reports an Error it finds in a thrown object, and the `errors` of any error.
  test.each(['a property', 'an errors array', 'a copy', 'a named copy'])(
    'a database error thrown as %s is still redacted',
    (shape) => {
      const note = canary('private_note');
      const message = `invalid input syntax for type uuid: "${note}"`;
      const fields = { code: '22P02', severity: 'ERROR' };
      const root = Object.assign(new Error(message), fields);
      const thrown = {
        'a property': { reason: root },
        'an errors array': Object.assign(new Error('all failed'), {
          errors: [root],
        }),
        'a copy': { message, ...fields },
        'a named copy': { message, ...fields },
      }[shape];
      const value =
        shape === 'a named copy'
          ? `'DatabaseError' captured as exception with message '${message}'`
          : message;
      const out = scrubEvent(
        { exception: { values: [{ value }] } },
        { originalException: thrown },
        policy,
      );
      expectNoCanaries(out, [note]);
      expect(out.exception.values[0]?.value).toContain('invalid input syntax');
    },
  );

  test('headers whose names suggest a credential are redacted', () => {
    const value = canary('token');
    const credentials = [
      'x-api-key',
      'X-CSRF-Token',
      'x-session-id',
      'x-goog-iap-jwt-assertion',
      'x-serverless-authorization',
    ];
    const headers = Object.fromEntries(credentials.map((k) => [k, value]));
    const out = scrubEvent(
      {
        request: {
          headers: {
            ...headers,
            'x-original-url': `/a?t=${value}`,
            'user-agent': 'kept',
          },
        },
        contexts: {
          trace: {
            trace_id: 't',
            span_id: 's',
            data: { 'http.request.header.x_api_key': value },
          },
        },
      },
      undefined,
      policy,
    );
    expectNoCanaries(out, [value]);
    expect(out.request.headers).toEqual({
      ...Object.fromEntries(credentials.map((k) => [k, REDACTED])),
      'x-original-url': '/[redacted]',
      'user-agent': 'kept',
    });
  });

  test('stack frame vars are deleted', () => {
    const note = canary('private_note');
    const out = scrubEvent(
      {
        exception: {
          values: [
            {
              value: 'x',
              stacktrace: {
                frames: [{ filename: 'a.js', lineno: 1, vars: { a: note } }],
              },
            },
          ],
        },
      },
      undefined,
      policy,
    );
    expect(out.exception.values[0]?.stacktrace.frames).toEqual([
      { filename: 'a.js', lineno: 1 },
    ]);
  });

  test('frames that Sentry parsed out of an error message are dropped', () => {
    const note = canary('private_note');
    const err = new Error(`Failed query: q\nparams: met at ${note}`);
    const real = /at (?:.* \()?(.*):(\d+):(\d+)/.exec(
      err.stack?.split('\n').find((l) => l.startsWith('    at ')) ?? '',
    );
    const frame = {
      filename: real?.[1]?.replace('file://', '') ?? '',
      lineno: Number(real?.[2]),
      colno: Number(real?.[3]),
    };
    const out = scrubEvent(
      {
        exception: {
          values: [
            {
              value: err.message,
              stacktrace: {
                frames: [frame, { filename: note, function: '?' }],
              },
            },
          ],
        },
      },
      { originalException: err },
      policy,
    );
    expect(out.exception.values[0]?.stacktrace.frames).toEqual([frame]);
  });

  test('message, extra, contexts, tags, and user are redacted', () => {
    const note = canary('private_note');
    const out = scrubEvent(
      {
        message: `Failed query: q\nparams: ${note}`,
        extra: { row: { privateNote: note, id: 'kept' } },
        contexts: { row: { private_note: note } },
        tags: { privateNote: note },
        user: { id: 'u1', privateNote: note },
      },
      undefined,
      policy,
    );
    expect(out).toEqual({
      message: 'Failed query: q',
      extra: { row: { privateNote: REDACTED, id: 'kept' } },
      contexts: { row: { private_note: REDACTED } },
      tags: { privateNote: REDACTED },
      user: { id: 'u1', privateNote: REDACTED },
    });
  });

  test('an object shaped like a Drizzle error loses its params', () => {
    const note = canary('private_note');
    const out = scrubEvent(
      {
        extra: { err: { query: 'select $1', params: [note] } },
        contexts: { Thing: { query: 'select $1', params: [note] } },
      },
      undefined,
      policy,
    );
    expectNoCanaries(out, [note]);
    expect(out.extra).toEqual({ err: { query: 'select $1' } });
  });

  test("extraErrorData's context is rebuilt from the redacted error", () => {
    const note = canary('private_note');
    const nested = Object.assign(
      new Error(`invalid input syntax for type uuid: "${note}"`),
      { code: '22P02', severity: 'ERROR' },
    );
    const err = Object.assign(new Error('save failed'), { nested, id: 'kept' });
    const out = scrubEvent(
      // As the integration builds it: nested errors become strings.
      { contexts: { Error: { nested: String(nested), id: 'kept' } } },
      { originalException: err },
      policy,
    );
    expectNoCanaries(out, [note]);
    expect(out.contexts['Error']).toMatchObject({ id: 'kept' });
  });

  test('request headers are redacted, and data, cookies, and query are removed', () => {
    const value = canary('token');
    const out = scrubEvent(
      {
        request: {
          method: 'GET',
          url: `https://app.invalid/a?q=${value}#${value}`,
          headers: {
            authorization: value,
            cookie: value,
            referer: `https://app.invalid/b?t=${value}`,
            accept: 'text/html',
          },
          data: value,
          cookies: { session: value },
          query_string: `q=${value}`,
        },
      },
      undefined,
      policy,
    );
    expect(out.request).toEqual({
      method: 'GET',
      url: '/[redacted]',
      headers: {
        authorization: REDACTED,
        cookie: REDACTED,
        referer: '/[redacted]',
        accept: 'text/html',
      },
    });
  });

  test('breadcrumbs, spans, the trace context, and the transaction name lose queries', () => {
    const value = canary('query');
    const out = scrubEvent(
      {
        type: 'transaction',
        transaction: `GET /a?q=${value}`,
        breadcrumbs: [
          {
            category: 'http',
            data: {
              ...urlData(value),
              'http.query': `?q=${value}`,
              'http.fragment': value,
            },
          },
          { category: 'console', message: value },
        ],
        spans: [span(value)],
        contexts: {
          trace: {
            trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
            span_id: '00f067aa0ba902b7',
            data: {
              ...urlData(value),
              'url.query': value,
              'http.request.header.cookie': value,
              // The SDK records each cookie under its own name.
              'http.request.header.cookie.session': value,
              'http.response.header.set_cookie.session': value,
              'http.request.header.authorization': value,
              'http.request.header.referer': `https://app.invalid/a?q=${value}`,
            },
          },
        },
      },
      undefined,
      policy,
    );
    expectNoCanaries(out, [value]);
    expect(out.transaction).toBe('GET /[redacted]');
    expect(out.breadcrumbs).toEqual([{ category: 'http', data: strippedUrls }]);
    expect(out.contexts.trace.data).toEqual({
      ...strippedUrls,
      'http.request.header.authorization': REDACTED,
      'http.request.header.referer': '/[redacted]',
    });
  });

  test("the envelope header's transaction name loses its query", () => {
    const value = canary('query');
    const out = scrubEvent(
      {
        sdkProcessingMetadata: {
          dynamicSamplingContext: { transaction: `GET /a?q=${value}` },
        },
      },
      undefined,
      policy,
    );
    expectNoCanaries(out, [value]);
  });

  test('a span: description through stripUrl and redact, data through redact', () => {
    const value = canary('private_note');
    expect(scrubSpan(span(value), policy)).toEqual({
      ...span(value),
      description: 'GET /[redacted]',
      data: { ...strippedUrls, privateNote: REDACTED },
    });
  });
});

test('console breadcrumbs become null; other breadcrumbs are kept', () => {
  expect(
    scrubBreadcrumb({ category: 'console', message: 'x' }, policy),
  ).toBeNull();
  const crumb: Breadcrumb = {
    category: 'custom',
    message: 'kept',
    level: 'info',
  };
  expect(scrubBreadcrumb(crumb, policy)).toEqual(crumb);
});

test('hostile inputs never throw, and scrubEvent never returns null', () => {
  const inputs = {
    ...hostileInputs(),
    huge: 'x'.repeat(10 * 1024 * 1024),
  };
  for (const value of Object.values(inputs)) {
    const extra = { value };
    const event = { extra, tags: { big: 10n }, message: 'm' };
    expect(
      scrubEvent(
        event as unknown as Event,
        { originalException: value },
        policy,
      ),
    ).toBeTruthy();
    expect(scrubBreadcrumb({ data: extra }, policy)).toBeTruthy();
    expect(
      scrubSpan({ ...span('v'), data: extra as never }, policy),
    ).toBeTruthy();
  }
});

test('a forced failure returns the minimal event', () => {
  const note = canary('private_note');
  const event: Event = {
    event_id: 'abc',
    level: 'error',
    extra: { note },
    exception: { values: [{ type: 'TypeError', value: note }] },
  };
  Object.defineProperty(event, 'request', {
    enumerable: true,
    get() {
      throw new Error('forced');
    },
  });
  expect(scrubEvent(event, undefined, policy)).toEqual({
    event_id: 'abc',
    level: 'error',
    exception: { values: [{ type: 'TypeError', value: REDACTED }] },
    tags: { scrub_failed: 'true' },
  });
});

test('sentry-scrub imports nothing at runtime from @sentry/node', () => {
  const seen = new Set<string>();
  const external: string[] = [];
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /^(?:import|export)\s+(?!type\s)(?:[^;'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/gm,
    )) {
      const specifier = match[1] ?? match[2] ?? '';
      if (specifier.startsWith('.')) visit(resolve(dirname(file), specifier));
      else external.push(specifier);
    }
  };
  visit(resolve(import.meta.dirname, 'sentry-scrub.ts'));
  expect(seen.size).toBeGreaterThan(1);
  expect(external).toEqual([]);
});

test.each([
  '/feeds/synthetic-feed-canary.ics',
  '/unknown/synthetic-feed-canary',
  '/feeds/synthetic-feed-canary%2Fsecret',
])('scrubs the path in every HTTP field for %s', (path) => {
  const target = 'https://app.invalid' + path + '?q=synthetic-feed-canary';
  const pattern = path.startsWith('/feeds/') ? '/feeds/:token' : '/[redacted]';
  const data = {
    'url.path': path,
    'http.target': path,
    'http.route': path,
    'http.request.header.x_original_url': target,
    'url.full': target,
    URL: target,
  };
  const event: Event = {
    request: { url: target, headers: { referer: target } },
    transaction: 'GET ' + path,
    sdkProcessingMetadata: {
      dynamicSamplingContext: { transaction: 'GET ' + target },
    },
    breadcrumbs: [{ category: 'http', message: 'GET ' + target, data }],
    spans: [
      { ...span('synthetic-feed-canary'), description: 'GET ' + target, data },
    ],
    contexts: {
      trace: {
        trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
        span_id: '00f067aa0ba902b7',
        data,
      },
    },
  };
  const out = scrubEvent(event, undefined, policy);
  expect(out.request?.url).toBe(pattern);
  expect(out.transaction).toBe('GET ' + pattern);
  expect(out.sdkProcessingMetadata?.dynamicSamplingContext?.transaction).toBe(
    'GET ' + pattern,
  );
  expect(out.spans?.[0]?.description).toBe('GET ' + pattern);
  expect(JSON.stringify(out)).not.toContain('synthetic-feed-canary');
  expect(stripUrl(pattern)).toBe(pattern);
});

test('HTTP header variants, link attributes and xhr messages cannot expose a private path', () => {
  const path = '/private/synthetic-path-canary';
  const headers = {
    'content-location': path,
    'x-forwarded-url': 'https://app.invalid' + path,
    link: '<' + path + '>; rel="alternate"',
  };
  const out = scrubEvent<Event>(
    {
      request: { headers },
      breadcrumbs: [{ type: 'http', category: 'xhr', message: 'GET ' + path }],
      spans: [
        {
          ...span('synthetic-path-canary'),
          data: {
            'http.request.header.content_location': path,
            'http.response.header.link': headers.link,
          },
          links: [
            {
              trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
              span_id: '00f067aa0ba902b7',
              attributes: { 'url.path': path },
            },
          ],
        },
      ],
    },
    undefined,
    policy,
  );
  expect(out.breadcrumbs?.[0]?.message).toBe('GET /[redacted]');
  expect(out.request?.headers?.['content-location']).toBe('/[redacted]');
  expect(out.spans?.[0]?.links?.[0]?.attributes?.['url.path']).toBe(
    '/[redacted]',
  );
  expect(JSON.stringify(out)).not.toContain('synthetic-path-canary');
});

test('redacts proxy paths and propagation baggage even in span headers', () => {
  const token = 'private-path-canary';
  const baggage = 'sentry-transaction=GET%20%2Ffeeds%2F' + token + '.ics';
  const path = '/feeds/' + token + '.ics';
  const out = scrubEvent<Event>(
    {
      request: {
        headers: {
          baggage,
          'x-envoy-original-path': path,
          'x-forwarded-prefix': path,
          'custom-forward': path,
        },
      },
      spans: [
        {
          ...span(token),
          data: {
            'http.request.header.baggage': baggage,
            'http.request.header.x_envoy_original_path': path,
          },
        },
      ],
      sdkProcessingMetadata: {
        dynamicSamplingContext: { transaction: 'GET ' + path },
      },
    },
    undefined,
    policy,
  );
  expect(out.request?.headers?.['baggage']).toBe(REDACTED);
  expect(
    out.spans?.[0]?.data['http.request.header.x_envoy_original_path'],
  ).toBe(REDACTED);
  expect(out.sdkProcessingMetadata?.dynamicSamplingContext?.transaction).toBe(
    'GET /feeds/:token',
  );
  expect(JSON.stringify(out)).not.toContain(token);
});

test('drops raw environment variables, URLs embedded in metadata and relative HTTP breadcrumbs', () => {
  const token = 'metadata-path-canary';
  const url = 'https://app.invalid/feeds/' + token + '.ics';
  const out = scrubEvent<Event>(
    {
      request: {
        env: { RAW_URI: url, HTTP_REFERER: url, HTTP_X_ORIGINAL_URL: url },
        headers: { 'user-agent': 'Bot/1.0 (+' + url + ')', accept: url },
      },
      breadcrumbs: [{ category: 'fetch', message: token + '.ics' }],
      spans: [
        { ...span(token), data: { 'http.request.header.user_agent': url } },
      ],
    },
    undefined,
    policy,
  );
  expect(out.request?.env).toBeUndefined();
  expect(out.breadcrumbs?.[0]?.message).toBe('/[redacted]');
  expect(JSON.stringify(out)).not.toContain(token);
});

test('scrubs relative HTTP span targets while preserving non-HTTP operations', () => {
  const token = 'relative-credential-canary';
  const out = scrubEvent<Event>(
    {
      spans: [
        { ...span(token), op: 'http.client', description: token },
        {
          ...span(token),
          data: { 'http.request.method': 'GET' },
          description: token,
        },
        { ...span(token), data: { 'url.full': token }, description: token },
        { ...span(token), op: 'job', description: 'generate report' },
      ],
    },
    undefined,
    policy,
  );
  expect(out.spans?.map((s) => s.description)).toEqual([
    '/[redacted]',
    '/[redacted]',
    '/[redacted]',
    'generate report',
  ]);
  expect(JSON.stringify(out)).not.toContain(token);
});

test('the request URL alone identifies an HTTP transaction and its envelope header', () => {
  const transaction = 'single-segment-canary';
  const out = scrubEvent<Event>(
    {
      request: { url: 'https://app.invalid/' + transaction },
      transaction,
      sdkProcessingMetadata: { dynamicSamplingContext: { transaction } },
    },
    undefined,
    policy,
  );
  expect(out.transaction).toBe('/[redacted]');
  expect(out.sdkProcessingMetadata?.dynamicSamplingContext?.transaction).toBe(
    '/[redacted]',
  );
  expect(JSON.stringify(out)).not.toContain(transaction);
});

test('URL scheme metadata identifies HTTP spans and trace names without an operation', () => {
  const transaction = 'relative-path-canary';
  const data = { 'url.scheme': 'https', 'url.query': 'x=1' };
  const out = scrubEvent<Event>(
    {
      transaction,
      contexts: {
        trace: {
          trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
          span_id: '00f067aa0ba902b7',
          data,
        },
      },
      spans: [{ ...span(transaction), description: transaction, data }],
      sdkProcessingMetadata: { dynamicSamplingContext: { transaction } },
    },
    undefined,
    policy,
  );
  expect(out.transaction).toBe('/[redacted]');
  expect(out.spans?.[0]?.description).toBe('/[redacted]');
  expect(out.sdkProcessingMetadata?.dynamicSamplingContext?.transaction).toBe(
    '/[redacted]',
  );
  expect(JSON.stringify(out)).not.toContain(transaction);
});
