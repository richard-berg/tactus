// The sample rate decides what's traced, whatever a caller sends (#50, I6).
import * as Sentry from '@sentry/node';
import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import { afterEach, expect, test } from 'vitest';
import { redactionPolicy } from './redact.ts';
import { sentryOptions } from './sentry.ts';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

/** Starts Sentry at `tracesSampleRate`, keeping what it sends. */
function startSentry(tracesSampleRate: number): string[] {
  const envelopes: string[] = [];
  Sentry.init(
    sentryOptions({
      dsn: 'https://public@o0.ingest.invalid/0',
      environment: 'test',
      release: 'test',
      tracesSampleRate,
      policy: redactionPolicy([]),
      transport: () => ({
        send: (envelope) => {
          envelopes.push(JSON.stringify(envelope));
          return Promise.resolve({});
        },
        flush: () => Promise.resolve(true),
      }),
    }),
  );
  return envelopes;
}

/**
 * Sends one request to a Node HTTP server over an in-memory connection: the server parses it and
 * the SDK instruments it as it would one from a socket, and nothing touches the network.
 */
async function request(headers: string[], path = '/traced'): Promise<void> {
  const server = createServer((_, res) => res.end('ok'));
  let response = '';
  const connection = new Duplex({
    read: () => undefined,
    write(chunk, _, done) {
      response += String(chunk);
      done();
    },
  });
  server.emit('connection', connection);
  connection.push(
    [`GET ${path} HTTP/1.1`, 'Host: app.invalid', ...headers, '', ''].join(
      '\r\n',
    ),
  );
  await expect.poll(() => response).toContain('200 OK');
  connection.destroy();
}

const transactions = (envelopes: string[]) =>
  envelopes.filter((envelope) => envelope.includes('"type":"transaction"'));

afterEach(async () => {
  await Sentry.close(1000);
});

const SAMPLED_PARENT = [
  `sentry-trace: ${TRACE_ID}-00f067aa0ba902b7-1`,
  `baggage: sentry-trace_id=${TRACE_ID},sentry-sampled=true,sentry-sample_rate=1,sentry-public_key=public`,
];

test.each([
  ['a sampled sentry-trace header', SAMPLED_PARENT.slice(0, 1)],
  ['a sampled sentry-trace header with baggage', SAMPLED_PARENT],
  [
    'a sampled traceparent header',
    [`traceparent: 00-${TRACE_ID}-00f067aa0ba902b7-01`],
  ],
])('at sample rate 0, %s traces nothing', async (_, headers) => {
  const envelopes = startSentry(0);
  await request(headers);
  await Sentry.flush(1000);
  expect(transactions(envelopes)).toEqual([]);
});

test('at sample rate 1, the same request is traced', async () => {
  const envelopes = startSentry(1);
  await request(SAMPLED_PARENT);
  await expect
    .poll(async () => {
      await Sentry.flush(1000);
      return transactions(envelopes).length;
    })
    .toBe(1);
});

test('a personal feed token never reaches an error or sampled transaction envelope', async () => {
  const envelopes = startSentry(1);
  const token = 'synthetic-feed-canary';
  const path = '/feeds/' + token + '.ics';
  Sentry.captureEvent({
    message: 'feed error',
    request: { url: 'https://app.invalid' + path },
    transaction: 'GET ' + path,
  });
  await request([], path);
  await expect
    .poll(async () => {
      await Sentry.flush(1000);
      return transactions(envelopes).length;
    })
    .toBe(1);
  const events = envelopes.filter((item) => item.includes('feed error'));
  expect(events).toHaveLength(1);
  expect(events[0]).toContain('/feeds/:token');
  expect(envelopes.join('')).not.toContain(token);
});
