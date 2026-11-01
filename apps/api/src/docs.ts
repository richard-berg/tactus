import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from './context.ts';
import { problem } from './problems.ts';

export const DOCS_PATH = '/api/docs';
const ASSETS_PATH = `${DOCS_PATH}/assets`;

/**
 * An opaque origin (`sandbox` without `allow-same-origin`), so even a compromised bundle can't read
 * our cookies or make credentialed same-origin calls; `connect-src 'none'` stops it calling out.
 */
export const DOCS_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Reads the spec embedded in the page and starts Swagger UI with no validator and no "Try it out". */
export const DOCS_INIT_JS = `'use strict';
(function () {
  var spec = JSON.parse(document.getElementById('openapi-spec').textContent);
  window.ui = SwaggerUIBundle({
    spec: spec,
    dom_id: '#swagger-ui',
    validatorUrl: null,
    supportedSubmitMethods: [],
    queryConfigEnabled: false,
    deepLinking: false,
  });
})();
`;

type Asset =
  { contentType: string; file: string } | { contentType: string; text: string };

/** The exact allowlist. Anything else under the assets path is a 404. */
const ASSETS: Record<string, Asset> = {
  'swagger-ui-bundle.js': {
    contentType: 'text/javascript; charset=utf-8',
    file: 'swagger-ui-dist/swagger-ui-bundle.js',
  },
  'swagger-ui.css': {
    contentType: 'text/css; charset=utf-8',
    file: 'swagger-ui-dist/swagger-ui.css',
  },
  'init.js': {
    contentType: 'text/javascript; charset=utf-8',
    text: DOCS_INIT_JS,
  },
};

/** JSON for a `<script type="application/json">` element: `<` can't start `</script>`. */
export function embedJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

function page(spec: unknown): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Tactus API</title>
    <link rel="stylesheet" href="${ASSETS_PATH}/swagger-ui.css">
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script id="openapi-spec" type="application/json">${embedJson(spec)}</script>
    <script src="${ASSETS_PATH}/swagger-ui-bundle.js"></script>
    <script src="${ASSETS_PATH}/init.js"></script>
  </body>
</html>
`;
}

/** Serves Swagger UI at /api/docs. `spec` is called per request, so it sees every registered route. */
export function registerDocs(
  app: OpenAPIHono<AppEnv>,
  spec: () => unknown,
): void {
  const require = createRequire(import.meta.url);
  const loaded = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  const load = (
    name: string,
    file: string,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    let bytes = loaded.get(name);
    if (bytes === undefined) {
      bytes = readFile(require.resolve(file));
      loaded.set(name, bytes);
    }
    return bytes;
  };

  app.get(DOCS_PATH, (c) =>
    c.html(page(spec()), 200, {
      'Content-Security-Policy': DOCS_CSP,
      'X-Content-Type-Options': 'nosniff',
    }),
  );

  app.get(`${ASSETS_PATH}/:file`, async (c) => {
    const name = c.req.param('file');
    const asset = Object.hasOwn(ASSETS, name) ? ASSETS[name] : undefined;
    if (asset === undefined) return problem(c, 'not-found');
    const body = 'text' in asset ? asset.text : await load(name, asset.file);
    return c.body(body, 200, {
      'Content-Type': asset.contentType,
      'X-Content-Type-Options': 'nosniff',
    });
  });
}
