import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { test, expect } from 'vitest';
import { SPA_CSP, SPA_HEADERS } from '../security-headers.ts';

test('CSP allows only same-origin assets and requires Trusted Types without policies', () => {
  expect(
    SPA_CSP.split(';')
      .map((s) => s.trim())
      .sort(),
  ).toEqual(
    [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      "connect-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "object-src 'none'",
      "require-trusted-types-for 'script'",
      "trusted-types 'none'",
    ].sort(),
  );
  expect(SPA_HEADERS['Content-Security-Policy']).toBe(SPA_CSP);
});

test('production build emits the preview headers and same-origin external scripts and styles', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tactus-web-'));
  const outDir = join(dir, 'dist');
  try {
    await build({ logLevel: 'error', build: { outDir } });
    const headers = await readFile(join(outDir, '_headers'), 'utf8');
    const [path, ...lines] = headers.trim().split('\n');
    expect(path).toBe('/*');
    expect(lines.sort()).toEqual(
      Object.entries(SPA_HEADERS)
        .map(([k, v]) => '  ' + k + ': ' + v)
        .sort(),
    );
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<style\b|\s(?:style|on\w+)\s*=|javascript\s*:/i);
    const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
    const styles = (html.match(/<link\b[^>]*>/gi) ?? []).filter((link) =>
      /rel=["']stylesheet["']/i.test(link),
    );
    expect(scripts.length).toBeGreaterThan(0);
    expect(styles.length).toBeGreaterThan(0);
    for (const script of scripts)
      expect(script).toMatch(/\ssrc=["']\/(?![/\\])/i);
    for (const style of styles)
      expect(style).toMatch(/\shref=["']\/(?![/\\])/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
