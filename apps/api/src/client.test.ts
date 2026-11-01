import { readFile } from 'node:fs/promises';
import { createApiClient, type Problem } from '@tactus/api-client';
import { describe, expect, expectTypeOf, test } from 'vitest';
import {
  checkClientDrift,
  clientFiles,
  OPENAPI_JSON_PATH,
  productionSpec,
  REGENERATE_COMMAND,
  SCHEMA_TS_PATH,
} from './codegen/client-files.ts';
import { ORIGIN, setup } from './fixtures/app.ts';

async function committed() {
  return {
    openapiJson: await readFile(OPENAPI_JSON_PATH, 'utf8'),
    schemaTs: await readFile(SCHEMA_TS_PATH, 'utf8'),
  };
}

describe('the committed client', () => {
  test('matches the spec and types generated from the app', async () => {
    const generated = await clientFiles(productionSpec());
    expect(checkClientDrift(generated, await committed())).toEqual([]);
  });

  test.each([
    [
      'openapi.json',
      'openapiJson',
      (s: string) => s.replace('"Tactus API"', '"Edited"'),
    ],
    [
      'schema.ts',
      'schemaTs',
      (s: string) => s.replace("status: 'ok';", "status: 'okay';"),
    ],
  ] as const)(
    'an edit to %s fails, naming the regenerate command',
    async (_, key, edit) => {
      const generated = await clientFiles(productionSpec());
      const files = await committed();
      const edited = { ...files, [key]: edit(files[key]) };
      expect(edited[key]).not.toBe(files[key]);
      const found = checkClientDrift(generated, edited);
      expect(found).toHaveLength(1);
      expect(found[0]).toContain(REGENERATE_COMMAND);
    },
  );
});

describe('createApiClient', () => {
  test('calls GET /api/v1/health in process, typed', async () => {
    const { app } = setup();
    const client = createApiClient({
      baseUrl: ORIGIN,
      fetch: async (r) => app.fetch(r),
    });
    const { data, error, response } = await client.GET('/api/v1/health');
    expectTypeOf(error).toEqualTypeOf<Problem | undefined>();
    expect(response.status).toBe(200);
    expect(error).toBeUndefined();
    expect(data).toEqual({ status: 'ok' });
    if (data === undefined) return;
    expectTypeOf(data.status).toEqualTypeOf<'ok'>();
    // @ts-expect-error a typo in a response field doesn't compile
    expect(data.statsu).toBeUndefined();
  });

  test('sends the configured headers', async () => {
    const { app } = setup();
    const seen: string[] = [];
    const client = createApiClient({
      baseUrl: ORIGIN,
      headers: { 'X-Thing': 'yes' },
      fetch: async (r) => {
        seen.push(r.headers.get('x-thing') ?? '');
        return app.fetch(r);
      },
    });
    await client.GET('/api/v1/health');
    expect(seen).toEqual(['yes']);
  });
});
