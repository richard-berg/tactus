import { describe, expect, test } from 'vitest';
import { DOCS_CSP, embedJson } from './docs.ts';
import { mountFixtures, SCRIPT_BREAKOUT, setup } from './fixtures/app.ts';

const EXPECTED_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The text of each `<script>` element with its attributes. */
function scripts(html: string): { attrs: string; body: string }[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(
    (m) => ({ attrs: m[1] ?? '', body: m[2] ?? '' }),
  );
}

describe('GET /api/docs', () => {
  test('is HTML with exactly the sandbox CSP and nosniff', async () => {
    const { app } = setup();
    const res = await app.request('/api/docs');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(res.headers.get('content-security-policy')).toBe(EXPECTED_CSP);
    expect(DOCS_CSP).toBe(EXPECTED_CSP);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('has no inline executable script and no third-party URL', async () => {
    const { app } = setup();
    const html = await (await app.request('/api/docs')).text();
    const found = scripts(html);
    expect(found).toHaveLength(3);
    for (const { attrs, body } of found) {
      if (/\bsrc=/.test(attrs)) expect(body).toBe('');
      else expect(attrs).toMatch(/\btype="application\/json"/);
    }
    expect(html).not.toMatch(/\son[a-z]+=/i);
    const hosts = [...html.matchAll(/(?:https?:)?\/\/([^/"'\s<>]+)/gi)].map(
      (m) => m[1],
    );
    expect(new Set(hosts)).toEqual(new Set(['jointactus.com']));
  });

  test('embeds the spec so a description cannot close its script element', async () => {
    const { app } = setup();
    mountFixtures(app);
    const html = await (await app.request('/api/docs')).text();
    expect(html).not.toContain(SCRIPT_BREAKOUT);
    expect(html).not.toContain('<script>alert');
    const embedded = scripts(html).find(({ attrs }) =>
      attrs.includes('application/json'),
    );
    const spec = JSON.parse(embedded?.body ?? '') as {
      paths: Record<string, { post?: { description?: string } }>;
    };
    expect(spec.paths['/api/v1/fixtures/nested']?.post?.description).toContain(
      SCRIPT_BREAKOUT,
    );
  });

  test('embedJson escapes every <', () => {
    expect(embedJson({ a: '</script><!--' })).toBe(
      '{"a":"\\u003c/script>\\u003c!--"}',
    );
  });
});

describe('GET /api/docs/assets/<file>', () => {
  test.each([
    ['swagger-ui-bundle.js', 'text/javascript; charset=utf-8'],
    ['swagger-ui.css', 'text/css; charset=utf-8'],
    ['init.js', 'text/javascript; charset=utf-8'],
  ])('%s is served as %s with nosniff', async (file, type) => {
    const { app } = setup();
    const res = await app.request(`/api/docs/assets/${file}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(type);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  test('init.js disables the validator and "Try it out"', async () => {
    const { app } = setup();
    const js = await (await app.request('/api/docs/assets/init.js')).text();
    expect(js).toContain('validatorUrl: null');
    expect(js).toContain('supportedSubmitMethods: []');
  });

  test.each([
    '/api/docs/assets/index.html',
    '/api/docs/assets/swagger-ui-bundle.js.map',
    '/api/docs/assets/package.json',
    '/api/docs/assets/constructor',
    '/api/docs/assets/__proto__',
    '/api/docs/assets/../../../package.json',
    '/api/docs/assets/..%2F..%2F..%2Fpackage.json',
    '/api/docs/assets/%2e%2e%2fpackage.json',
    '/api/docs/assets/..%5Cpackage.json',
    '/api/docs/assets/swagger-ui.css/extra',
  ])('%s is a 404', async (path) => {
    const { app } = setup();
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
  });
});
