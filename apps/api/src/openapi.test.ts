import { z, type RouteConfig } from '@hono/zod-openapi';
import { describe, expect, test } from 'vitest';
import { CROSS_TENANT_EXEMPT } from './cross-tenant/exemptions.ts';
import { mountFixtures, setup } from './fixtures/app.ts';
import {
  checkSpecConventions,
  openApiDocument,
  ORG_PATH_PREFIX,
} from './openapi.ts';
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
      info: { description: string };
      servers?: unknown;
      paths: Record<string, Record<string, { operationId?: string }>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.description).toContain('Tactus-As-Of');
    expect(doc.info).toMatchObject({
      title: 'Tactus API',
      version: '1.0.0',
    });
    expect(doc.components).toMatchObject({
      parameters: {
        TactusAsOf: {
          name: 'Tactus-As-Of',
          in: 'header',
          required: false,
          schema: { type: 'string', format: 'date-time', maxLength: 64 },
        },
      },
    });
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

  test('both event window boundaries are required RFC 3339 query parameters', () => {
    const { paths } = openApiDocument(setup().app);
    const parameters = paths?.[`${ORG_PATH_PREFIX}events`]?.get?.parameters;
    for (const name of ['from', 'to']) {
      const parameter = parameters?.find(
        (p) => 'name' in p && p.name === name && p.in === 'query',
      );
      expect(parameter).toMatchObject({
        required: true,
        schema: { type: 'string', format: 'date-time' },
      });
    }
  });

  test('the two org reads distinguish global discovery from tenant membership', () => {
    const { paths } = openApiDocument(setup().app);
    expect(paths?.['/api/v1/me/orgs']?.get?.operationId).toBe('listMyOrgs');
    expect(paths?.[`${ORG_PATH_PREFIX}me`]?.get).toMatchObject({
      operationId: 'getMyOrgMembership',
      'x-tactus-org-scoped': true,
      parameters: [
        { $ref: '#/components/parameters/TactusAsOf' },
        {
          in: 'path',
          name: 'orgId',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
    });
  });

  test('the fixture routes follow them too', () => {
    const { app } = setup();
    mountFixtures(app);
    expect(
      checkSpecConventions(openApiDocument(app), {
        ...CROSS_TENANT_EXEMPT,
        postNestedFixture: 'Test-only validation',
        getThingFixture: 'Test-only validation',
      }),
    ).toEqual([]);
  });

  const good: RouteConfig = {
    method: 'get',
    path: '/api/v1/good',
    operationId: 'getGood',
    tags: ['system'],
    summary: 'A good operation',
    responses: { ...ok, ...problemResponses },
  };

  test('stale, blank and tenant-specific exemptions fail', () => {
    const { app } = setup();
    app.openAPIRegistry.registerPath({
      ...good,
      request: { query: z.object({ orgId: z.uuid() }) },
    });
    expect(
      checkSpecConventions(openApiDocument(app), {
        ...CROSS_TENANT_EXEMPT,
        getGood: '  ',
        getMissing: 'Unused',
      }),
    ).toEqual([
      'GET /api/v1/good: exempt operation has an orgId parameter',
      'getGood: cross-tenant exemption requires a reason',
      'getMissing: stale cross-tenant exemption',
    ]);
  });

  test.each([
    [
      'a global operation without an exemption',
      {},
      'not org-scoped; use createOrgRoute() or add it to cross-tenant exemptions',
    ],
    [
      'an untyped resource path parameter',
      {
        path: '/api/v1/bad/{eventId}',
        request: { params: z.object({ eventId: z.string() }) },
      },
      'eventId must be a UUID',
    ],
    [
      'a query array without UUID items',
      { request: { query: z.object({ eventIds: z.array(z.string()) }) } },
      'eventIds must be an array of UUIDs',
    ],
    [
      'an org operation missing the header',
      { path: `${ORG_PATH_PREFIX}other`, 'x-tactus-org-scoped': true },
      'must reference TactusAsOf',
    ],
    [
      'a read opt-in outside POST',
      { 'x-tactus-time-travel-read': true },
      'is only valid on POST',
    ],
    [
      'an unmarked org operation',
      { path: `${ORG_PATH_PREFIX}other` },
      'use createOrgRoute()',
    ],
    [
      'a slug instead of the UUID',
      { path: '/api/v1/orgs/{slug}/other', 'x-tactus-org-scoped': true },
      'use createOrgRoute()',
    ],
    [
      'a string orgId without UUID validation',
      {
        path: `${ORG_PATH_PREFIX}other`,
        'x-tactus-org-scoped': true,
        request: { params: z.object({ orgId: z.string() }) },
      },
      'orgId must be a required UUID path parameter',
    ],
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
    const found = checkSpecConventions(openApiDocument(app), {
      ...CROSS_TENANT_EXEMPT,
      getGood: 'Fixture',
    });
    expect(found.some((m) => m.includes(message))).toBe(true);
    expect(found.filter((m) => m.startsWith('GET /api/v1/good:'))).toEqual([]);
  });
});

test('both code operations document rate limiting and required retry headers', () => {
  const { app } = setup();
  const { paths } = openApiDocument(app);
  for (const path of [
    '/api/v1/auth/email-code',
    '/api/v1/auth/email-code/verify',
  ]) {
    expect(paths?.[path]?.post?.responses?.['429']).toMatchObject({
      headers: {
        'Retry-After': { required: true },
        'RateLimit-Policy': { required: true },
        RateLimit: { required: true },
      },
      content: {
        'application/problem+json': {
          schema: { $ref: '#/components/schemas/Problem' },
        },
      },
    });
  }
});
