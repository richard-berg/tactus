// What `vite build` wrote (test:e2e builds first).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.ts';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));

test('index.html has hashed assets and nothing inline', async () => {
  const html = await readFile(join(DIST, 'index.html'), 'utf8');
  expect(html).not.toMatch(/<style|\sstyle=|="data:/);
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  expect(scripts.length).toBeGreaterThan(0);
  for (const [tag, body] of scripts) {
    expect(tag).toContain('src="/assets/');
    expect(body).toBe('');
  }
  expect(html).toMatch(/src="\/assets\/[\w-]+-[\w-]{8}\.js"/);
});

test('no asset is a data: URL, and no pseudo-locale ships', async () => {
  const assets = await readdir(join(DIST, 'assets'));
  for (const asset of assets.filter((name) => /\.(js|css)$/.test(name))) {
    const text = await readFile(join(DIST, 'assets', asset), 'utf8');
    expect(text).not.toMatch(
      /url\(\s*["']?data:|["'`]data:[\w+.-]+\/[\w+.-]+[;,]/,
    );
    expect(text).not.toContain('sourceMappingURL');
    expect(text).not.toContain('test-admin');
    expect(text).not.toContain('test-health');
    expect(text).not.toContain('testImportCanarySeen');
    expect(text).not.toContain('SYNTHETIC-IMPORT-CREDENTIAL-');
    // A pseudo-localized “Try again”.
    expect(text).not.toMatch(/Ŧřẏ|ȧɠȧīƞ/);
  }
});
