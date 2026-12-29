import type { createApp } from '../app.ts';
import {
  checkSpecConventions,
  resourceName,
  specOperations,
  type Document,
} from '../openapi.ts';
import { problemTypeUri } from '../problems.ts';
import { CROSS_TENANT_EXEMPT } from './exemptions.ts';
import { REQUEST_BUILDERS, type RequestBuilder } from './requests.ts';
import { PARAM_RESOURCES } from './resources.ts';

export const registry = {
  exemptions: CROSS_TENANT_EXEMPT,
  resources: PARAM_RESOURCES,
  builders: REQUEST_BUILDERS,
};

interface Registry {
  exemptions: Readonly<Record<string, string>>;
  resources: Readonly<Record<string, string>>;
  builders: Readonly<Record<string, RequestBuilder>>;
}

interface Resource {
  name: string;
  location: 'path' | 'query';
  table: string;
}

interface Case {
  operationId: string;
  method: string;
  path: string;
  resources: Resource[];
  build: RequestBuilder | undefined;
  variant: 'P' | 'V1' | 'V2' | `V3 ${Resource['location']}.${string}` | 'V4';
}

/** Resolve the matrix during collection, before there is a database or session. */
export function crossTenantCases(doc: Document, fixtures: Registry): Case[] {
  const problems = checkSpecConventions(doc, fixtures.exemptions);
  const unusedParams = new Set(Object.keys(fixtures.resources));
  const unusedBuilders = new Set(Object.keys(fixtures.builders));
  const cases: Case[] = [];
  for (const { op, method, path, parameters } of specOperations(doc)) {
    const { operationId } = op;
    if (!operationId || op['x-tactus-org-scoped'] !== true) continue;
    const resources: Resource[] = [];
    let needsBuilder = op.requestBody !== undefined;
    for (const { name, in: location, required } of parameters) {
      // checkSpecConventions reserves orgId for the required path parameter.
      if (
        !name ||
        (location !== 'path' && location !== 'query') ||
        name === 'orgId'
      )
        continue;
      if (location === 'query' && !resourceName(name)) {
        if (required) needsBuilder = true;
        continue;
      }
      const table = fixtures.resources[name];
      if (!table) {
        problems.push(
          `no cross-tenant fixture for parameter {${name}} in ${operationId}`,
        );
        continue;
      }
      unusedParams.delete(name);
      resources.push({ name, table, location });
    }
    const build = Object.hasOwn(fixtures.builders, operationId)
      ? fixtures.builders[operationId]
      : undefined;
    if (needsBuilder && !build)
      problems.push(`missing REQUEST_BUILDERS entry for ${operationId}`);
    if (
      build &&
      (needsBuilder ||
        parameters.some(
          (p) => p.in === 'query' && p.name && !resourceName(p.name),
        ))
    ) {
      unusedBuilders.delete(operationId);
    }
    const common = {
      operationId,
      method: method.toUpperCase(),
      path,
      resources,
      build,
    };
    cases.push({ ...common, variant: 'P' }, { ...common, variant: 'V1' });
    if (resources.length) cases.push({ ...common, variant: 'V2' });
    if (resources.length > 1) {
      for (const { location, name } of resources)
        cases.push({ ...common, variant: `V3 ${location}.${name}` });
    }
    let references = 0;
    build?.(() => {
      references++;
      return '01920000-0000-7000-8000-000000007f02';
    });
    if (references) cases.push({ ...common, variant: 'V4' });
  }
  for (const name of unusedParams)
    problems.push(`stale PARAM_RESOURCES entry: ${name}`);
  for (const id of unusedBuilders)
    problems.push(`stale REQUEST_BUILDERS entry: ${id}`);
  if (problems.length)
    throw new AggregateError(
      problems,
      'Invalid cross-tenant registry (invariant 2)',
    );
  return cases;
}

export interface Tenant {
  orgId: string;
  ids: ReadonlyMap<string, string>;
  // Some parameters name a reference column on the seeded row, e.g. mail originId.
  references?: ReadonlyMap<string, string>;
  tokens: ReadonlySet<string>;
}

export interface Environment {
  a: Tenant;
  b: Tenant;
  cookie: string;
  origin: string;
  sensitivePrefix: string;
  logs: { records(): unknown[] };
  auditCount(orgId: string): Promise<number>;
}

function makeRequest(item: Case, env: Environment) {
  const { variant, method, build } = item;
  const { a, b } = env;
  function id(tenant: Tenant, table: string, param?: string) {
    const value =
      param && tenant.references?.has(param)
        ? tenant.references.get(param)
        : tenant.ids.get(table);
    if (!value)
      throw new AggregateError(
        [
          `${item.operationId}: no ${table} fixture for ${tenant === a ? 'org A' : 'org B'}`,
        ],
        'Missing synthetic row (invariant 2)',
      );
    return value;
  }
  const data = build?.((table) =>
    id(variant === 'V1' || variant === 'V4' ? b : a, table),
  );
  const query = new URLSearchParams(data?.query);
  let path = item.path.replace('{orgId}', variant === 'V1' ? b.orgId : a.orgId);
  for (const { name, location, table } of item.resources) {
    const foreign =
      variant === 'V1' ||
      variant === 'V2' ||
      variant === `V3 ${location}.${name}`;
    const value = id(foreign ? b : a, table, name);
    if (location === 'path') path = path.replace(`{${name}}`, value);
    else {
      query.set(name, value);
      // Hono supplies a scalar for a single occurrence, even for OpenAPI array schemas.
      if (name.endsWith('Ids')) query.append(name, value);
    }
  }
  const headers = new Headers({ Cookie: env.cookie, Origin: env.origin });
  const init: RequestInit = { method, headers };
  if (data?.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = JSON.stringify(data.body);
  }
  return { path: query.size ? `${path}?${query.toString()}` : path, init };
}

function normalize(response: Response, text: string) {
  const headers = new Headers(response.headers);
  const id = headers.get('X-Request-Id');
  headers.delete('X-Request-Id');
  const body = id
    ? text.replace(`"instance":"urn:uuid:${id}"`, '"instance":"urn:uuid"')
    : text;
  return JSON.stringify([response.status, [...headers], body]);
}

export interface Verdict {
  failures: string[];
}

/** Do not include response text or logs in a verdict, even for a deliberately leaky handler. */
export async function runCase(
  app: ReturnType<typeof createApp>,
  item: Case,
  env: Environment,
): Promise<Verdict> {
  const { variant, method, operationId } = item;
  const failures: string[] = [];
  const fail = (why: string) =>
    failures.push(`${operationId} ${variant}: ${why}`);
  const { path, init } = makeRequest(item, env);
  const checkWrites = variant !== 'P' && method !== 'GET' && method !== 'HEAD';
  const before = new Map<string, number>();
  if (checkWrites) {
    for (const { orgId } of [env.a, env.b])
      before.set(orgId, await env.auditCount(orgId));
  }
  const start = env.logs.records().length;
  const response = await app.request(path, init);
  const body = await response.text();
  const output = body + JSON.stringify([...response.headers]);
  for (const token of env.b.tokens) {
    if (output.includes(token)) fail(`leaked ${token}`);
  }
  if (variant === 'P') {
    if (!response.ok) fail(`expected 2xx, got ${String(response.status)}`);
  } else {
    if (output.includes(env.sensitivePrefix.trimEnd()))
      fail('leaked sensitive text');
    if (
      env.logs
        .records()
        .slice(start)
        .some((line) => (line as { level?: string }).level === 'error')
    )
      fail('logged an error');
    for (const [orgId, count] of before) {
      if (count !== (await env.auditCount(orgId)))
        fail(`audit_log changed in ${orgId}`);
    }
    const missing = await app.request('/api/v1/nope', {
      headers: { Cookie: env.cookie, Origin: env.origin },
    });
    const reference = await missing.text();
    if (
      missing.status !== 404 ||
      !reference.includes(problemTypeUri('not-found')) ||
      reference.includes('"errors"')
    ) {
      fail('invalid reference 404');
    }
    if (response.status !== 404)
      fail(`expected 404, got ${String(response.status)}`);
    if (
      normalize(response, body) !==
      normalize(missing, method === 'HEAD' ? '' : reference)
    )
      fail('differs from the unknown-route 404');
  }
  return { failures };
}
