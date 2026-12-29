import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { grantRoleCommand, runCommand } from '@tactus/commands';
import { syntheticRows, syntheticParent } from '@tactus/test-db/fixtures';
import {
  commandContext,
  type AppEnv,
  type RequestContext,
} from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';

const base = {
  tags: ['fixtures'],
  request: { params: OrgParams },
  responses: { 204: { description: 'Done.' }, ...problemResponses },
};

export function mountTimeTravelFixtures(
  app: OpenAPIHono<AppEnv>,
  spy?: (ctx: RequestContext) => void,
) {
  app.openapi(
    createOrgRoute({
      ...base,
      path: `${ORG_PATH_PREFIX}fixtures/context`,
      method: 'get',
      summary: 'Observe both clocks',
      operationId: 'getOrgContextFixture',
    }),
    (c) => {
      spy?.(c.var.ctx);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createOrgRoute({
      ...base,
      path: `${ORG_PATH_PREFIX}fixtures/write/{id}`,
      method: 'post',
      summary: 'Require a valid body',
      operationId: 'writeFixture',
      request: {
        params: OrgParams.extend({ id: z.uuid() }),
        body: {
          required: true,
          content: {
            'application/json': { schema: z.object({ value: z.string() }) },
          },
        },
      },
    }),
    (c) => {
      spy?.(c.var.ctx);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createOrgRoute({
      ...base,
      path: `${ORG_PATH_PREFIX}fixtures/command`,
      method: 'get',
      summary: 'Attempt a command on a read path',
      operationId: 'commandFixture',
    }),
    async (c) => {
      const ctx = requireOrg(c);
      spy?.(ctx);
      await runCommand(
        c.var.pool,
        { ...commandContext(ctx, ctx.org.id), source: 'admin' },
        grantRoleCommand,
        {},
      );
      return c.body(null, 204);
    },
  );

  for (const method of ['get', 'post'] as const) {
    app.openapi(
      createOrgRoute({
        ...base,
        path: `${ORG_PATH_PREFIX}fixtures/insert`,
        method,
        ...(method === 'post'
          ? { 'x-tactus-time-travel-read': true as const }
          : {}),
        summary: 'Attempt an insert on a read path',
        operationId: `${method}InsertFixture`,
      }),
      async (c) => {
        const ctx = requireOrg(c);
        spy?.(ctx);
        // Deliberately violate the handler contract to exercise the database backstop.
        await orgRead(c, null, (db) =>
          db.insert(syntheticParent).values({
            orgId: ctx.org.id,
            id: ctx.requestId,
            personId: syntheticRows.people[0]?.id ?? '',
            label: 'Synthetic insert',
          }),
        );
        return c.body(null, 204);
      },
    );
  }
}
