import { expect, test } from 'vitest';
import { demoFiles } from './demo.ts';

test('the public artifact contains only read-only pages, styles and headers', async () => {
  const files = await demoFiles();
  expect([...files.keys()].sort()).toEqual([
    '404.html',
    '_headers',
    'admin.html',
    'index.html',
    'leader.html',
    'tour.css',
  ]);
  const headers = files.get('_headers');
  expect(headers).toContain("Content-Security-Policy: default-src 'none'");
  expect(headers).toContain("form-action 'none'");
  for (const [name, content] of files) {
    if (!name.endsWith('.html')) continue;
    expect(content).toContain('Fictional choir · Read-only demo');
    expect(content).not.toMatch(
      /<(script|form|input|iframe)\b|@|\/api\/|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i,
    );
    for (const [, href] of content.matchAll(/href="([^"]+)"/g)) {
      expect(href).toMatch(
        /^\/(?:index\.html|admin\.html|leader\.html|tour\.css)$/,
      );
    }
    if (name !== '404.html') {
      expect(content).toContain('Copper Rail Chamber Singers');
      expect(content).toContain('Monday, January 25, 2027');
      expect(content).toContain('<button type="button" disabled');
    }
  }
});

test('rejects unknown profiles without echoing input and accepts another catalog selection', async () => {
  await expect(demoFiles('../untrusted')).rejects.toThrow(
    /^Choose a fictional catalog profile\.$/,
  );
  const files = await demoFiles('quartet');
  for (const name of ['index.html', 'leader.html', 'admin.html']) {
    expect(files.get(name)).toContain('Exit 47 Quartet');
  }
});
