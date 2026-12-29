import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from 'vitest';

test('only API requests run the Worker first and each environment has one public route', () => {
  const file = new URL('../wrangler.jsonc', import.meta.url);
  const parsed = ts.parseConfigFileTextToJson(
    file.pathname,
    readFileSync(file, 'utf8'),
  );
  expect(parsed.error).toBeUndefined();
  expect(parsed.config).toEqual({
    name: 'tactus-edge',
    main: 'src/index.ts',
    compatibility_date: '2026-11-01',
    workers_dev: false,
    preview_urls: false,
    assets: {
      directory: '../web/dist',
      binding: 'ASSETS',
      not_found_handling: 'single-page-application',
      run_worker_first: ['/api/*'],
    },
    env: {
      staging: {
        routes: [
          { pattern: 'staging.jointactus.com/*', zone_name: 'jointactus.com' },
        ],
      },
      production: {
        routes: [{ pattern: 'jointactus.com/*', zone_name: 'jointactus.com' }],
      },
    },
  });
});
