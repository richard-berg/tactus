// @vitest-environment jsdom
import * as Sentry from '@sentry/browser';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { afterEach, expect, test, vi } from 'vitest';
import sensitiveKeys from './generated/sensitive-keys.json' with { type: 'json' };
import {
  browserSentryConfig,
  captureBrowserError,
  initBrowserSentry,
} from './sentry.ts';

const release = 'a'.repeat(40);
const site = browserSentryConfig('jointactus.com', release);
const id = '01920000-0000-7000-8000-000000007f02';
const dsn = 'https://public@tunnel.invalid/0';
const tunnel = '/api/_sentry';

test.each([
  ['jointactus.com', 'production', true],
  ['staging.jointactus.com', 'staging', true],
  ['jointactus.com.example.test', 'local', false],
  ['preview.jointactus.com', 'local', false],
  ['pr-42.preview.example.test', 'local', false],
  ['pr-42---tactus-preview.example.run.app', 'local', false],
  ['localhost', 'local', false],
  ['127.0.0.1', 'local', false],
])('an opted-in build on %s selects %s', (host, environment, enabled) => {
  expect(browserSentryConfig(host, release)).toEqual({
    environment,
    enabled,
    release,
  });
});

test.each([undefined, '', 'synthetic', release + '\n', 'g'.repeat(40)])(
  'an invalid release disables reporting (%#)',
  (invalid) => {
    expect(browserSentryConfig('jointactus.com', invalid).enabled).toBe(false);
  },
);

afterEach(async () => {
  await Sentry.close(1000);
  vi.unstubAllGlobals();
});

test('disabled reporting installs no client and sends nothing', () => {
  const transport = vi.fn();
  vi.stubGlobal('fetch', transport);
  initBrowserSentry({ ...site, enabled: false });
  captureBrowserError(new Error('synthetic'));
  expect(Sentry.isInitialized()).toBe(false);
  expect(transport).not.toHaveBeenCalled();
});

const probes = sensitiveKeys.map(({ key, name }) => ({
  key,
  name,
  note: canary(key),
}));

// Exercise the SDK's global handlers directly. Dispatching a process-level
// rejection instead would escape the synthetic browser and fail Vitest.
function reject(reason: unknown) {
  window.onunhandledrejection?.(
    new window.PromiseRejectionEvent('unhandledrejection', {
      reason,
      promise: Promise.resolve(),
    }),
  );
}

async function exercise() {
  for (const { key, name, note } of probes) {
    const button = document.createElement('button');
    button.textContent = note;
    button.title = note;
    const input = document.createElement('input');
    input.value = note;
    input.placeholder = note;
    document.body.append(button, input);
    button.click();
    input.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.body.replaceChildren();
    window.console.error(note);
    history.pushState(
      {},
      '',
      '/o/choir/people/' + id + '?q=' + note + '#' + note,
    );
    await window.fetch('/api/v1/orgs/' + id + '/x?q=' + note);
    const url = location.origin + '/assets/index-12345678.js?q=' + note;
    const cause = Object.assign(new TypeError('synthetic cause'), {
      [name]: note,
    });
    try {
      const error = Object.assign(new Error('synthetic error', { cause }), {
        [key]: note,
      });
      error.stack =
        'Error: synthetic error\n    at ' + note + ' (' + url + ':1:2)';
      throw error;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      window.onerror?.(error.message, url, 1, 2, error);
    }
    reject({ [key]: note, [name]: note });
  }
  expect(await Sentry.flush(2000)).toBe(true);
}

test('invariant 10: scrub serialized browser envelopes for every sensitive column without URL.parse', async () => {
  // Older browsers support the URL constructor without its static parse method.
  class LegacyURL extends URL {}
  Object.defineProperty(LegacyURL, 'parse', { value: undefined });
  vi.stubGlobal('URL', LegacyURL);
  expect(typeof URL.parse).toBe('undefined');
  // Capture the actual Fetch transport after serialization. Even the positive
  // control uses only this fake and a console with an in-memory error sink.
  const envelopes: string[] = [];
  const localFetch = vi.fn<typeof fetch>((url, init) => {
    if (url === tunnel && typeof init?.body === 'string')
      envelopes.push(init.body);
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', localFetch);
  vi.stubGlobal('console', { ...window.console, error: vi.fn() });
  initBrowserSentry(site);
  expect(Sentry.isEnabled()).toBe(true);
  expect(Sentry.getClient()?.getOptions()).toMatchObject({
    dsn,
    tunnel,
    tracesSampleRate: 0,
    sendDefaultPii: false,
    tracePropagationTargets: [],
    sendClientReports: false,
  });
  expect(
    Sentry.getClient()
      ?.getOptions()
      .integrations.map((entry) => entry.name)
      .sort(),
  ).toEqual(['Breadcrumbs', 'GlobalHandlers', 'LinkedErrors']);
  const identity = canary('identity');
  Sentry.setUser({ id: identity, email: identity });
  Sentry.setContext('synthetic', { name: identity });
  await exercise();
  expect(envelopes).toHaveLength(2 * sensitiveKeys.length);
  await window.fetch('/o/' + identity + '/events/' + id + '?note=' + identity);
  await window.fetch('/o/choir/people/' + identity);
  await window.fetch('/feeds/' + identity + '.ics');
  await window.fetch('https://[' + identity);
  await window.fetch(
    'https://outside.example.test/o/choir/attendance?q=' + identity,
  );
  const grant = canary('review-grant');
  const link = '/review/' + grant + '?grant=' + grant + '#' + grant;
  history.pushState({}, '', link);
  await window.fetch(link, {
    headers: { Authorization: 'Bearer ' + grant, 'X-Review': grant },
    referrer: location.href,
  });
  reject(identity);
  Sentry.captureException(new Error(link, { cause: new Error(identity) }), {
    attachments: [{ filename: identity, data: identity }],
  });
  captureBrowserError(new Error('render failed'));
  // Simulate SDK diagnostics that bypass beforeSend, and non-error items.
  Sentry.getClient()?.sendEvent({ message: identity });
  Sentry.getClient()?.sendEvent({ type: 'feedback', message: identity });
  await Sentry.flush(2000);
  expect(envelopes).toHaveLength(2 * sensitiveKeys.length + 3);
  const canaries = probes.map(({ note }) => note);
  expectNoCanaries(envelopes, [...canaries, identity, grant]);
  for (const envelope of envelopes) {
    const lines = envelope.split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ dsn });
    expect(JSON.parse(lines[1] ?? '')).toEqual({ type: 'event' });
    const event: unknown = JSON.parse(lines[2] ?? '');
    expect(event).toMatchObject({
      release,
      environment: 'production',
      level: 'error',
    });
    for (const field of ['user', 'request', 'contexts', 'extra', 'spans'])
      expect(event).not.toHaveProperty(field);
    expect(envelope).not.toMatch(
      /ui\.(click|input)|console|\?q=|replay|feedback/i,
    );
  }
  const sent = envelopes.join('\n');
  expect(sent).toContain('"category":"fetch"');
  expect(sent).toContain('"url":"/[redacted]"');
  expect(sent).toContain('"category":"navigation"');
  expect(sent).toContain('/o/:slug/people/' + id);
  expect(sent).toContain('/o/:slug/events/' + id);
  expect(sent).not.toContain('/o/:slug/attendance');
  expect(sent).toContain('/feeds/:token');
  expect(sent).toContain('/assets/index-12345678.js');
  expect(sent).toContain('"type":"TypeError"');
  expect(sent).toContain('Unhandled promise rejection');
  const posts = localFetch.mock.calls.filter(
    ([, options]) => options?.method === 'POST',
  );
  expect(posts).toHaveLength(envelopes.length);
  expectNoCanaries(posts, [grant]);
  for (const [url, options] of posts) {
    expect(url).toBe(tunnel);
    expect(options).toMatchObject({
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  }

  // Same inputs and SDK, default integrations without either privacy hook.
  await Sentry.close(2000);
  Sentry.setUser(null);
  Sentry.setContext('synthetic', null);
  envelopes.length = 0;
  Sentry.init({
    dsn,
    tunnel,
    release,
    transport: (options) => Sentry.makeFetchTransport(options, localFetch),
  });
  await exercise();
  Sentry.captureException(new Error(link));
  await Sentry.flush(2000);
  const control = envelopes.join('\n');
  expect(control).toContain(grant);
  expect(control).toContain('"category":"console"');
  expect(control).toContain('"category":"ui.click"');
  expect(control).toContain('?q=');
  for (const note of canaries) expect(control).toContain(note);
});
