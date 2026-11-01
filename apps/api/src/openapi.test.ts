import { z, type RouteConfig } from '@hono/zod-openapi';
import { describe, expect, test } from 'vitest';
import { mountFixtures, setup } from './fixtures/app.ts';
import { checkSpecConventions, openApiDocument } from './openapi.ts';
import { problemResponses } from './problems.ts';

const ok = {
  200: {
    description: 'OK.',
    content: { 'application/json': { schema: z.object({}) } },
  },
};

describe('GET /api/v1/openapi.json', () => {
  test('is the OpenAPI 3.1 document with getHealth and Problem, without fixture routes', async () => {
    const { app } = setup();
    const res = await app.request('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      openapi: string;
      info: unknown;
      servers?: unknown;
      paths: Record<string, Record<string, { operationId?: string }>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toEqual({ title: 'Tactus API', version: '1.0.0' });
    expect(doc.servers).toBeUndefined();
    expect(doc.paths['/api/v1/health']?.['get']?.operationId).toBe('getHealth');
    expect(doc.components.schemas).toHaveProperty('Problem');
    expect(
      Object.keys(doc.paths).filter((p) => p.includes('fixtures')),
    ).toEqual([]);
    expect(Object.keys(doc.paths)).not.toContain('/api/v1/openapi.json');
  });
});

describe('spec conventions', () => {
  test('the production spec follows them', () => {
    const { app } = setup();
    expect(checkSpecConventions(openApiDocument(app))).toEqual([]);
  });

  test('the fixture routes follow them too', () => {
    const { app } = setup();
    mountFixtures(app);
    expect(checkSpecConventions(openApiDocument(app))).toEqual([]);
  });

  const good: RouteConfig = {
    method: 'get',
    path: '/api/v1/good',
    operationId: 'getGood',
    tags: ['system'],
    summary: 'A good operation',
    responses: { ...ok, ...problemResponses },
  };

  test.each([
    [
      'a path outside /api/v1/',
      { path: '/api/v2/bad' },
      'path must start with /api/v1/',
    ],
    [
      'no operationId',
      { operationId: undefined },
      'operationId must be camelCase',
    ],
    [
      'a snake_case operationId',
      { operationId: 'get_bad' },
      'operationId must be camelCase',
    ],
    [
      'a PascalCase operationId',
      { operationId: 'GetBad' },
      'operationId must be camelCase',
    ],
    [
      'a duplicate operationId',
      { path: '/api/v1/other', operationId: 'getGood' },
      'is also used by GET /api/v1/good',
    ],
    ['no tags', { tags: [] }, 'needs at least one tag'],
    ['no summary', { summary: undefined }, 'needs a summary'],
    [
      'no problem responses',
      { responses: ok },
      '4XX must be application/problem+json',
    ],
    [
      'only 4XX',
      { responses: { ...ok, '4XX': problemResponses['4XX'] } },
      '5XX must be application/problem+json',
    ],
    [
      'a 4XX that is not a Problem',
      {
        responses: {
          ...ok,
          '4XX': {
            description: 'Wrong.',
            content: { 'application/problem+json': { schema: z.object({}) } },
          },
          '5XX': problemResponses['5XX'],
        },
      },
      '4XX must be application/problem+json',
    ],
    [
      'an optional request body',
      {
        method: 'post',
        request: {
          body: { content: { 'application/json': { schema: z.object({}) } } },
        },
      },
      'requestBody must be required',
    ],
  ])('%s fails', (_, change, message) => {
    const { app } = setup();
    app.openAPIRegistry.registerPath(good);
    app.openAPIRegistry.registerPath({
      ...good,
      path: '/api/v1/bad',
      operationId: 'getBad',
      ...change,
    } as RouteConfig);
    const found = checkSpecConventions(openApiDocument(app));
    expect(found.some((m) => m.includes(message))).toBe(true);
    expect(found.filter((m) => m.startsWith('GET /api/v1/good:'))).toEqual([]);
  });
});
