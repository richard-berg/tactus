import { expect, test } from 'vitest';
import { DOCS_CSP } from './docs.ts';
import { jsonPost, mountFixtures, request, setup } from './fixtures/app.ts';

const csp =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const nested = '/api/v1/fixtures/nested';

function checkHeaders(res: Response, policy = csp, cache = 'no-store') {
  const expected = {
    'Content-Security-Policy': policy,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    'Cache-Control': cache,
  };
  for (const [name, value] of Object.entries(expected)) {
    expect(res.headers.get(name), name).toBe(value);
  }
  expect(res.headers.has('X-Powered-By')).toBe(false);
}

test.each([
  ['health', request('/api/v1/health'), 200],
  ['OpenAPI', request('/api/v1/openapi.json'), 200],
  ['docs script', request('/api/docs/assets/init.js'), 200],
  [
    'CSRF',
    request(nested, { method: 'POST', headers: { cookie: 'theme=dark' } }),
    403,
  ],
  ['unknown', request('/api/v1/missing'), 404],
  ['oversize', jsonPost(nested, { pad: 'x'.repeat(2 ** 21) }), 413],
  ['media type', request(nested, { method: 'POST', body: '{}' }), 415],
  ['validation', jsonPost(nested, {}), 422],
  ['error', request('/api/v1/fixtures/throw'), 500],
  ['non-error', request('/api/v1/fixtures/throw-string'), 500],
] as const)('%s has the API security headers', async (_name, req, status) => {
  const { app } = setup();
  mountFixtures(app);
  const response = await app.request(req);
  expect(response.status).toBe(status);
  checkHeaders(response);
});

test('docs and cacheable routes retain explicit policies', async () => {
  const { app } = setup();
  mountFixtures(app);
  const anonymous = await app.request('/api/v1/session');
  expect(anonymous.status).toBe(401);
  checkHeaders(anonymous, csp, 'private, no-store');
  const docs = await app.request('/api/docs');
  expect(docs.status).toBe(200);
  checkHeaders(docs, DOCS_CSP);
  const cached = await app.request('/api/v1/fixtures/cache');
  expect(cached.status).toBe(200);
  checkHeaders(cached, "default-src 'self'", 'public, max-age=60');
});
