import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../context.ts';
import { problemResponses } from '../problems.ts';

export const HealthSchema = z
  .object({ status: z.literal('ok') })
  .openapi('Health');

export const getHealth = createRoute({
  method: 'get',
  path: '/api/v1/health',
  operationId: 'getHealth',
  tags: ['system'],
  summary: 'Check that the API is up',
  description:
    'Liveness only: it never touches the database and reports no version or dependency details.',
  responses: {
    200: {
      description: 'The API is up.',
      content: { 'application/json': { schema: HealthSchema } },
    },
    ...problemResponses,
  },
});

export function registerHealth(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getHealth, (c) => c.json({ status: 'ok' } as const, 200));
}
