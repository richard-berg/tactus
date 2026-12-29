import { resolve } from 'node:path';
import { scrubEvent } from '@tactus/observability/sentry-scrub';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { build, normalizePath } from 'vite';
import { expect, test, vi } from 'vitest';
import sensitiveKeys from './generated/sensitive-keys.json' with { type: 'json' };
import { browserRedactionPolicy } from './redaction-policy.ts';

test('invariant 10: the browser policy scrubs every sensitive property and SQL name', () => {
  expect(sensitiveKeys.length).toBeGreaterThan(0);
  for (const { key, name } of sensitiveKeys) {
    const note = canary(key);
    const cause = Object.assign(new Error('save failed'), { [name]: note });
    const error = Object.assign(new Error('request failed', { cause }), {
      [key]: note,
    });
    const event = { extra: { error, rows: [{ [name]: note }] } };
    const out = scrubEvent(event, undefined, browserRedactionPolicy);
    expectNoCanaries(out, [note]);
    expect(out.extra).toMatchObject({
      error: {
        [key]: '[redacted]',
        cause: { [name]: '[redacted]' },
      },
      rows: [{ [name]: '[redacted]' }],
    });
  }
});

test('browsers without SharedArrayBuffer keep safe fields while redacting credentials', () => {
  vi.stubGlobal('SharedArrayBuffer', undefined);
  try {
    const event = { extra: { count: 1, password: 'synthetic' } };
    const out = scrubEvent(event, undefined, browserRedactionPolicy);
    expect(out.extra).toEqual({ count: 1, password: '[redacted]' });
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the browser policy bundles the shared redactor without database or Node dependencies', async () => {
  // Build this entry directly so the check runs before browser reporting is wired up.
  const result = await build({
    root: resolve(import.meta.dirname, '..'),
    logLevel: 'error',
    build: {
      write: false,
      lib: { entry: 'src/redaction-policy.ts', formats: ['es'] },
    },
  });
  const modules: string[] = [];
  for (const bundle of [result].flat()) {
    if (!('output' in bundle)) continue;
    for (const file of bundle.output) {
      if (file.type === 'chunk')
        modules.push(...file.moduleIds.map(normalizePath));
    }
  }
  const sources = modules.join('\n');
  expect(sources).toContain('/packages/observability/src/redact.ts');
  expect(sources).toContain('/generated/sensitive-keys.json');
  expect(sources).not.toMatch(
    /\/(?:packages\/db|node_modules)\/|node:|vite-browser-external/,
  );
}, 30_000);
