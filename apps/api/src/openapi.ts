import {
  createRoute,
  z,
  type OpenAPIHono,
  type RouteConfig,
} from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './context.ts';
import { PROBLEM_CONTENT_TYPE } from './problems.ts';

export const AS_OF_HEADER = 'Tactus-As-Of';
export const AS_OF_LIMIT = 64;
export const OPENAPI_INFO = {
  title: 'Tactus API',
  version: '1.0.0',
  description:
    'Current org admins can send Tactus-As-Of on org operations to read at a past instant. Changes return 409. Authentication and permissions always use real time.',
} as const;
const AS_OF_REF = '#/components/parameters/TactusAsOf';

/** Hono includes this marker in the matched handlers before running any validators. */
export const postRead: MiddlewareHandler = (_c, next) => next();
export const API_PREFIX = '/api/v1/';

export const ORG_PATH_PREFIX = '/api/v1/orgs/{orgId}/';
export const OrgParams = z.object({ orgId: z.uuid() });

/** Keep the full path and response types while marking the operation for cross-tenant tests. */
export function createOrgRoute<
  R extends RouteConfig & {
    'x-tactus-time-travel-read'?: true;
    path: `${typeof ORG_PATH_PREFIX}${string}`;
  },
>(route: R) {
  const middleware = route.middleware ?? [];
  const parameters = route.parameters?.slice() ?? [];
  parameters.push({ $ref: AS_OF_REF });
  return createRoute({
    ...route,
    'x-tactus-org-scoped': true as const,
    parameters,
    ...(route.method === 'post' && route['x-tactus-time-travel-read'] === true
      ? {
          middleware: [
            postRead,
            ...(Array.isArray(middleware) ? middleware : [middleware]),
          ],
        }
      : {}),
  });
}

type Document = ReturnType<OpenAPIHono['getOpenAPI31Document']>;

/** The OpenAPI 3.1 document for every route registered on `app` so far. */
export function openApiDocument(app: OpenAPIHono<AppEnv>): Document {
  return app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: { ...OPENAPI_INFO },
  });
}

const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;
const OPERATION_ID = /^[a-z][a-zA-Z0-9]*$/;
const PROBLEM_REF = '#/components/schemas/Problem';

interface OperationLike {
  'x-tactus-org-scoped'?: unknown;
  'x-tactus-time-travel-read'?: unknown;
  parameters?: {
    $ref?: string;
    name?: string;
    in?: string;
    required?: boolean;
    schema?: { type?: string; format?: string };
  }[];
  operationId?: string;
  tags?: string[];
  summary?: string;
  requestBody?: unknown;
  responses?: Record<string, unknown>;
}

/**
 * The conventions every operation follows, so tooling such as the cross-tenant test generator (#22)
 * can rely on them. Returns one message per violation.
 */
export function checkSpecConventions(doc: Document): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = (item as Record<string, OperationLike | undefined>)[method];
      if (op === undefined) continue;
      const where = `${method.toUpperCase()} ${path}`;
      if (!path.startsWith(API_PREFIX)) {
        problems.push(`${where}: path must start with ${API_PREFIX}`);
      }
      const scoped = op['x-tactus-org-scoped'] === true;
      if (scoped && !op.parameters?.some((param) => param.$ref === AS_OF_REF)) {
        problems.push(`${where}: org operations must reference TactusAsOf`);
      }
      if ('x-tactus-time-travel-read' in op && method !== 'post') {
        problems.push(
          `${where}: x-tactus-time-travel-read is only valid on POST`,
        );
      }
      if (scoped || path.startsWith('/api/v1/orgs/')) {
        if (!scoped || !path.startsWith(ORG_PATH_PREFIX)) {
          problems.push(
            `${where}: use createOrgRoute() with ${ORG_PATH_PREFIX}`,
          );
        }
        if (
          !op.parameters?.some(
            (param) =>
              param.name === 'orgId' &&
              param.in === 'path' &&
              param.required &&
              param.schema?.type === 'string' &&
              param.schema.format === 'uuid',
          )
        )
          problems.push(
            `${where}: orgId must be a required UUID path parameter`,
          );
      }
      const id = op.operationId;
      if (id === undefined || !OPERATION_ID.test(id)) {
        problems.push(`${where}: operationId must be camelCase`);
      } else if (seen.has(id)) {
        problems.push(
          `${where}: operationId ${id} is also used by ${String(seen.get(id))}`,
        );
      } else {
        seen.set(id, where);
      }
      if (!op.tags || op.tags.length === 0) {
        problems.push(`${where}: needs at least one tag`);
      }
      if (!op.summary) problems.push(`${where}: needs a summary`);
      if (op.requestBody !== undefined && !isRequired(op.requestBody)) {
        problems.push(`${where}: requestBody must be required`);
      }
      for (const range of ['4XX', '5XX']) {
        if (!refsProblem(op.responses?.[range])) {
          problems.push(
            `${where}: ${range} must be ${PROBLEM_CONTENT_TYPE} referencing ${PROBLEM_REF} (spread problemResponses)`,
          );
        }
      }
    }
  }
  return problems;
}

function isRequired(body: unknown): boolean {
  return (body as { required?: unknown }).required === true;
}

function refsProblem(response: unknown): boolean {
  const content = (
    response as { content?: Record<string, unknown> } | undefined
  )?.content;
  const schema = (
    content?.[PROBLEM_CONTENT_TYPE] as
      { schema?: { $ref?: unknown } } | undefined
  )?.schema;
  return schema?.$ref === PROBLEM_REF;
}
