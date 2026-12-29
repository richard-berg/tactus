import { z } from '@hono/zod-openapi';
import { SYNTHETIC_SENSITIVE_PREFIX } from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  seedSyntheticRows,
  syntheticRows,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, test, vi } from 'vitest';
import { setup, setupWithDb } from '../fixtures/app.ts';
import { signedIn } from '../fixtures/cross-tenant.ts';
import { ADMIN, seedOrgLogins } from '../fixtures/org.ts';
import {
  createOrgRoute,
  openApiDocument,
  OrgParams,
  ORG_PATH_PREFIX,
} from '../openapi.ts';
import { problem, problemResponses } from '../problems.ts';
import { crossTenantCases, registry, runCase, type Tenant } from './harness.ts';

const route = createOrgRoute({
  path: `${ORG_PATH_PREFIX}parents/{parentId}/children/{childId}`,
  method: 'post',
  operationId: 'checkChild',
  tags: ['fixtures'],
  summary: 'Exercise path and body references',
  request: {
    params: OrgParams.extend({ parentId: z.uuid(), childId: z.uuid() }),
    body: {
      required: true,
      content: {
        'application/json': { schema: z.object({ related: z.uuid() }) },
      },
    },
  },
  responses: { 200: { description: 'OK' }, ...problemResponses },
});

const fixtures = {
  ...registry,
  resources: { ...registry.resources, parentId: 'parent', childId: 'child' },
  builders: {
    ...registry.builders,
    checkChild: (ids: (table: 'child') => string) => ({
      body: { related: ids('child') },
    }),
  },
};

function tenant(orgId: string): Tenant {
  const parent = syntheticRows.parents.find((p) => p.orgId === orgId);
  const child = syntheticRows.children.find((p) => p.orgId === orgId);
  if (!parent || !child) throw new Error('Missing synthetic row');
  return {
    orgId,
    ids: new Map([
      ['parent', parent.id],
      ['child', child.id],
    ]),
    tokens: new Set([orgId, parent.id, child.id]),
  };
}

const a = tenant(ORG_A);
const b = tenant(ORG_B);
afterEach(() => {
  vi.useRealTimers();
});

async function exercise(freshDb: FreshDb, defect: string) {
  const db = await seedOrgLogins(freshDb);
  if (defect === 'write') {
    await createSyntheticTables(db);
    await seedSyntheticRows(db);
  }
  const fixture = setupWithDb(freshDb);
  const { app } = fixture;
  const env = {
    ...(await signedIn(fixture, ADMIN, db)),
    a,
    b,
    sensitivePrefix: SYNTHETIC_SENSITIVE_PREFIX,
  };
  // This fixture admin is linked in both orgs so V1 reaches even an incorrect handler.
  app.openapi(route, async (c) => {
    const { orgId, parentId, childId } = c.req.valid('param');
    const { related } = c.req.valid('json');
    if (orgId !== ORG_A)
      return problem(c, defect === 'forbidden' ? 'forbidden' : 'not-found');
    if (defect === 'always missing') return problem(c, 'not-found');
    const parent = syntheticRows.parents.find((p) => p.orgId === orgId);
    if (!parent) throw new Error('Missing parent');
    if (defect === 'write') {
      const client = await freshDb.app();
      await asTenant(client, orgId, () =>
        client.query(
          'insert into synthetic_child (org_id, id, parent_id) values ($1, $2, $3)',
          [orgId, c.var.ctx.requestId, parent.id],
        ),
      );
    }
    const child = syntheticRows.children.find((row) => row.id === childId);
    if (
      child &&
      (defect === 'id only' ||
        (child.orgId === orgId &&
          (defect === 'leaf only' || child.parentId === parentId) &&
          (defect === 'body ignored' || child.id === related)))
    ) {
      return c.json({ id: child.id }, 200);
    }
    if (defect === 'echo') return problem(c, 'not-found', { detail: childId });
    if (defect === 'header') c.header('X-Fixture', childId);
    if (defect === 'sensitive')
      return problem(c, 'not-found', { detail: SYNTHETIC_SENSITIVE_PREFIX });
    if (defect === 'logged') c.var.ctx.log.error('Fixture failure');
    return problem(c, 'not-found');
  });
  const cases = crossTenantCases(openApiDocument(app), fixtures).filter(
    (item) => item.operationId === route.operationId,
  );
  return { app, cases, env };
}

dbTest(
  'a tenant-filtered handler passes every applicable variant',
  async ({ freshDb }) => {
    const { app, cases, env } = await exercise(freshDb, 'none');
    expect(cases.map((item) => item.variant)).toEqual([
      'P',
      'V1',
      'V2',
      'V3 path.parentId',
      'V3 path.childId',
      'V4',
    ]);
    for (const item of cases) {
      expect((await runCase(app, item, env)).failures).toEqual([]);
    }
    for (const [key, name] of [
      ['a', 'A'],
      ['b', 'B'],
    ] as const) {
      const item = cases.find((c) => c.variant === (key === 'a' ? 'P' : 'V1'));
      if (!item) throw new Error('Missing control');
      const ids = new Map(env[key].ids);
      ids.delete('parent');
      await expect(
        runCase(app, item, { ...env, [key]: { ...env[key], ids } }),
      ).rejects.toMatchObject({
        errors: [`checkChild: no parent fixture for org ${name}`],
      });
    }
  },
);

for (const [defect, variant, result] of [
  ['id only', 'V2', `leaked ${String(b.ids.get('child'))}`],
  ['leaf only', 'V3 path.parentId', 'expected 404, got 200'],
  ['body ignored', 'V4', 'expected 404, got 200'],
  ['forbidden', 'V1', 'expected 404, got 403'],
  ['write', 'V2', `audit_log changed in ${ORG_A}`],
  ['echo', 'V2', `leaked ${String(b.ids.get('child'))}`],
  ['header', 'V2', `leaked ${String(b.ids.get('child'))}`],
  ['sensitive', 'V2', 'leaked sensitive text'],
  ['logged', 'V2', 'logged an error'],
  ['always missing', 'P', 'expected 2xx, got 404'],
] as const) {
  dbTest(`detects ${defect} in ${variant}`, async ({ freshDb }) => {
    const { app, cases, env } = await exercise(freshDb, defect);
    const item = cases.find((c) => c.variant === variant);
    if (!item) throw new Error('Missing variant');
    const { failures } = await runCase(app, item, env);
    expect(failures).toContain(`checkChild ${variant}: ${result}`);
    if (defect === 'echo')
      expect(failures).toContain(
        'checkChild V2: differs from the unknown-route 404',
      );
  });
}

test('collection reports every missing and stale registry entry together', () => {
  const { app } = setup();
  app.openAPIRegistry.registerPath(route);
  app.openAPIRegistry.registerPath(
    createOrgRoute({
      method: 'get',
      path: `${ORG_PATH_PREFIX}widgets/{widgetId}`,
      operationId: 'getWidget',
      tags: ['fixtures'],
      summary: 'Requires a query and several ID fixtures',
      request: {
        params: OrgParams.extend({ widgetId: z.uuid() }),
        query: z.object({ mode: z.string(), eventIds: z.array(z.uuid()) }),
      },
      responses: route.responses,
    }),
  );
  const doc = openApiDocument(app);
  expect(() =>
    crossTenantCases(doc, {
      ...fixtures,
      resources: { ...fixtures.resources, staleId: 'parent' },
      builders: { ...registry.builders, missingRoute: () => ({}) },
    }),
  ).toThrow(
    expect.objectContaining({
      errors: [
        'missing REQUEST_BUILDERS entry for checkChild',
        'no cross-tenant fixture for parameter {widgetId} in getWidget',
        'no cross-tenant fixture for parameter {eventIds} in getWidget',
        'missing REQUEST_BUILDERS entry for getWidget',
        'stale PARAM_RESOURCES entry: staleId',
        'stale REQUEST_BUILDERS entry: missingRoute',
      ],
    }),
  );
});

dbTest(
  'UUID arrays reach the handler and V3 varies same-named path and query IDs separately',
  async ({ freshDb }) => {
    const { app, env } = await exercise(freshDb, 'none');
    const received: string[][] = [];
    app.openapi(
      createOrgRoute({
        method: 'get',
        path: `${ORG_PATH_PREFIX}children/{childId}`,
        operationId: 'getChildren',
        tags: ['fixtures'],
        summary: 'Check each parameter independently',
        request: {
          params: OrgParams.extend({ childId: z.uuid() }),
          query: z.object({
            childId: z.uuid(),
            childIds: z.array(z.uuid()).min(2),
          }),
        },
        responses: { 204: { description: 'OK' }, ...problemResponses },
      }),
      (c) => {
        const params = c.req.valid('param');
        const query = c.req.valid('query');
        const ids = [params.childId, query.childId, ...query.childIds];
        received.push([params.orgId, ...ids]);
        if (
          params.orgId !== ORG_A ||
          ids.some((id) => id !== a.ids.get('child'))
        )
          return problem(c, 'not-found');
        return c.body(null, 204);
      },
    );
    const cases = crossTenantCases(openApiDocument(app), {
      ...fixtures,
      resources: { ...fixtures.resources, childIds: 'child' },
    }).filter((item) => item.operationId === 'getChildren');
    expect(cases.map((item) => item.variant)).toEqual([
      'P',
      'V1',
      'V2',
      'V3 path.childId',
      'V3 query.childId',
      'V3 query.childIds',
    ]);
    for (const item of cases) {
      expect((await runCase(app, item, env)).failures).toEqual([]);
    }
    const own = a.ids.get('child');
    const other = b.ids.get('child');
    expect(received).toEqual([
      [ORG_A, own, own, own, own],
      [ORG_B, other, other, other, other],
      [ORG_A, other, other, other, other],
      [ORG_A, other, own, own, own],
      [ORG_A, own, other, own, own],
      [ORG_A, own, own, other, other],
    ]);
  },
);

test('collection rejects undeclared path placeholders and a second orgId in the query', () => {
  const { app } = setup();
  app.openAPIRegistry.registerPath(
    createOrgRoute({
      method: 'get',
      path: `${ORG_PATH_PREFIX}widgets/{widgetId}`,
      operationId: 'getWidget',
      tags: ['fixtures'],
      summary: 'Misdeclared resource parameters',
      request: {
        params: OrgParams,
        query: z.object({ orgId: z.uuid().optional() }),
      },
      responses: route.responses,
    }),
  );
  expect(() => crossTenantCases(openApiDocument(app), registry)).toThrow(
    expect.objectContaining({
      errors: [
        'getWidget: {widgetId} needs a required path parameter',
        'getWidget: orgId belongs in the path and cannot be a query parameter',
      ],
    }),
  );
});
