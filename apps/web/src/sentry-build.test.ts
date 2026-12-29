import { build, normalizePath } from 'vite';
import { afterEach, expect, test, vi } from 'vitest';
import config from '../vite.config.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('dev and preview never proxy envelopes to the API', () => {
  for (const proxy of [config.server?.proxy, config.preview?.proxy]) {
    const routes = Object.keys(proxy ?? {}).map(
      (pattern) => new RegExp(pattern),
    );
    const forwarded = (path: string) =>
      routes.some((route) => route.test(path));
    expect(forwarded('/api/v1/health')).toBe(true);
    expect(forwarded('/api/_sentry')).toBe(false);
    expect(forwarded('/api/_sentry?x=1')).toBe(false);
    expect(forwarded('/api/_sentry/')).toBe(false);
  }
});

test.each([false, true])(
  'production SPA contains no database, replay, feedback or browser tracing modules (opt-in %s)',
  async (enabled) => {
    // A real production build in memory. Never run or serve the opted-in bundle.
    vi.stubEnv('NODE_ENV', 'production');
    const release = 'b'.repeat(40);
    vi.stubEnv('VITE_TACTUS_RELEASE', release);
    vi.stubEnv(
      'VITE_TACTUS_BROWSER_SENTRY_ENABLED',
      enabled ? 'true' : undefined,
    );
    const result = await build({
      logLevel: 'error',
      build: { write: false },
      envDir: false,
    });
    const modules: string[] = [];
    let code = '';
    for (const bundle of [result].flat()) {
      if (!('output' in bundle)) continue;
      for (const file of bundle.output) {
        if (file.type !== 'chunk') continue;
        modules.push(...file.moduleIds.map(normalizePath));
        code += file.code;
      }
    }
    const sources = modules.join('\n');
    expect(sources).toContain('/src/main.tsx');
    expect(sources).not.toMatch(
      /\/packages\/db\/|\/@tactus\/db\/|\/drizzle-orm\/|\/pg\/|node:|vite-browser-external/,
    );
    expect(sources).not.toMatch(
      /\/@sentry\/(feedback|replay)|\/browserTracingIntegration\./,
    );
    expect(sources.includes('/@sentry/browser/')).toBe(enabled);
    expect(sources.includes('/generated/sensitive-keys.json')).toBe(enabled);
    expect(code.includes('https://public@tunnel.invalid/0')).toBe(enabled);
    expect(code.includes(release)).toBe(enabled);
    expect(code).not.toContain('SENTRY_BROWSER_DSN');
  },
  30_000,
);
