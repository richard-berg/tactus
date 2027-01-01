import {
  createRoute,
  z,
  type OpenAPIHono,
  type RouteConfig,
} from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './context.ts';
import { CROSS_TENANT_EXEMPT } from './cross-tenant/exemptions.ts';
import { PROBLEM_CONTENT_TYPE, problemResponses } from './problems.ts';

export const AS_OF_HEADER = 'Tactus-As-Of';
export const AS_OF_LIMIT = 64;
const OPENAPI_INFO = {
  title: 'Tactus API',
  version: '1.0.0',
  description:
    'Current org admins can send Tactus-As-Of on org operations to read at a past instant. Changes return 409. Authentication and permissions always use real time.',
} as const;
const AS_OF_REF = '#/components/parameters/TactusAsOf';

/** Hono includes this marker in the matched handlers before running any validators. */
export const postRead: MiddlewareHandler = (_c, next) => next();
const API_PREFIX = '/api/v1/';

export const ORG_PATH_PREFIX = '/api/v1/orgs/{orgId}/';
export const OrgParams = z.object({ orgId: z.uuid() });

export function jsonContent<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}

export function jsonBody<T extends z.ZodType>(schema: T) {
  return { required: true as const, content: jsonContent(schema) };
}

/** For operations with a single JSON success response at status 200. */
export function okResponses<T extends z.ZodType>(
  schema: T,
  description: string,
) {
  return {
    200: { description, content: jsonContent(schema) },
    ...problemResponses,
  };
}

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

export type Document = ReturnType<OpenAPIHono['getOpenAPI31Document']>;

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
    schema?: {
      type?: string;
      format?: string;
      items?: { type?: string; format?: string };
    };
  }[];
  operationId?: string;
  tags?: string[];
  summary?: string;
  requestBody?: { required?: unknown };
  responses?: Record<string, unknown>;
}

/** Walk just the HTTP operations, including parameters shared by a path. */
export function* specOperations(doc: Document) {
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = (item as Record<string, OperationLike | undefined>)[method];
      if (op === undefined) continue;
      const where = `${method.toUpperCase()} ${path}`;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])];
      const parameters = params.map((param) => {
        const ref = '$ref' in param ? param.$ref : undefined;
        if (!ref?.startsWith('#/components/parameters/')) return param;
        return (
          doc.components?.parameters?.[
            ref.slice('#/components/parameters/'.length)
          ] ?? param
        );
      }) as NonNullable<OperationLike['parameters']>;
      yield { method, path, op, parameters, where };
    }
  }
}

export function resourceName(name: string) {
  return name !== 'orgId' && /Ids?$/.test(name);
}

/** The conventions every operation follows, including the registry used by invariant 2. */
export function checkSpecConventions(
  doc: Document,
  exemptions = CROSS_TENANT_EXEMPT,
): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const { method, path, op, parameters, where } of specOperations(doc)) {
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
        problems.push(`${where}: use createOrgRoute() with ${ORG_PATH_PREFIX}`);
      }
      if (
        !parameters.some(
          (param) =>
            param.name === 'orgId' &&
            param.in === 'path' &&
            param.required &&
            param.schema?.type === 'string' &&
            param.schema.format === 'uuid',
        )
      )
        problems.push(`${where}: orgId must be a required UUID path parameter`);
    }
    const id = op.operationId;
    const exempt = id !== undefined && Object.hasOwn(exemptions, id);
    if (!scoped && !exempt) {
      problems.push(
        `${where}: not org-scoped; use createOrgRoute() or add it to cross-tenant exemptions`,
      );
    }
    if (exempt && scoped)
      problems.push(`${where}: org operations cannot be exempt`);
    for (const [placeholder, name] of path.matchAll(/\{([^{}]+)\}/g)) {
      if (
        !parameters.some(
          (param) =>
            param.in === 'path' &&
            param.name === name &&
            param.required === true,
        )
      ) {
        problems.push(
          `${id ?? where}: ${placeholder} needs a required path parameter`,
        );
      }
    }
    for (const param of parameters) {
      const { name, schema } = param;
      if (scoped && name === 'orgId' && param.in === 'query') {
        problems.push(
          `${id ?? where}: orgId belongs in the path and cannot be a query parameter`,
        );
      }
      if (param.$ref)
        problems.push(`${where}: unresolved parameter ${param.$ref}`);
      if (exempt && name === 'orgId')
        problems.push(`${where}: exempt operation has an orgId parameter`);
      if (
        (param.in !== 'path' && param.in !== 'query') ||
        !name ||
        !resourceName(name)
      )
        continue;
      const array = name.endsWith('Ids');
      const idSchema = array ? schema?.items : schema;
      if (
        (array && schema?.type !== 'array') ||
        idSchema?.type !== 'string' ||
        idSchema.format !== 'uuid'
      ) {
        problems.push(
          `${where}: ${name} must be ${array ? 'an array of UUIDs' : 'a UUID'}`,
        );
      }
    }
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
    if (op.requestBody !== undefined && op.requestBody.required !== true) {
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
  for (const [id, reason] of Object.entries(exemptions)) {
    if (!seen.has(id)) problems.push(`${id}: stale cross-tenant exemption`);
    if (!reason.trim())
      problems.push(`${id}: cross-tenant exemption requires a reason`);
  }
  return problems;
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
