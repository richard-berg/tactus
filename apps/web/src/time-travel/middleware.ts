import { isProblem, type ApiClient } from '../app/health.ts';
import { problemMessage } from '../problems.ts';
import { parseInstant, type TimeTravelState } from './state.ts';

type Middleware = Parameters<ApiClient['use']>[number];
const HEADER = 'Tactus-As-Of';
const ORG_PATH =
  /^\/api\/v1\/orgs\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\//i;
export const TIME_TRAVEL_EXEMPT: ReadonlySet<string> = new Set([
  'post /api/v1/orgs/{orgId}/replays',
]);

export class StaleTimeTravelResponse extends Error {
  constructor() {
    super('The time selection changed');
  }
}

export class UnconfirmedTimeTravel extends Error {
  constructor(readonly orgId: string) {
    super('The server did not confirm the requested time');
  }
}

async function refusal(response: Response) {
  if (response.status !== 403 && response.status !== 422) return;
  const problem: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (!isProblem(problem)) return;
  if (response.status === 403 && problem.type.endsWith('/forbidden'))
    return problemMessage(problem);
  if (
    response.status === 422 &&
    problem.type.endsWith('/validation-failed') &&
    Array.isArray(problem.errors) &&
    problem.errors.some(
      (error: unknown) =>
        error &&
        typeof error === 'object' &&
        'pointer' in error &&
        error.pointer === '/headers/tactus-as-of',
    )
  )
    return problemMessage(problem);
}

export function timeTravelMiddleware(state: TimeTravelState): Middleware {
  const pending = new WeakMap<Request, { orgId: string; version: number }>();
  return {
    onRequest({ request, schemaPath }) {
      request.headers.delete(HEADER);
      const orgId = ORG_PATH.exec(
        new URL(request.url).pathname,
      )?.[1]?.toLowerCase();
      if (
        !orgId ||
        TIME_TRAVEL_EXEMPT.has(request.method.toLowerCase() + ' ' + schemaPath)
      )
        return;
      const { version, asOf } = state.snapshot(orgId);
      pending.set(request, { orgId, version });
      if (asOf) request.headers.set(HEADER, asOf.toString());
    },
    async onResponse({ request, response }) {
      const operation = pending.get(request);
      if (!operation) return;
      const { orgId, version } = operation;
      const reason = request.headers.has(HEADER)
        ? await refusal(response)
        : undefined;
      // Check again after parsing a problem. Even A → B → A and account
      // changes must invalidate a late refusal before it can clear the new view.
      const current = state.snapshot(orgId);
      if (request.signal.aborted || current.version !== version)
        throw new StaleTimeTravelResponse();
      if (reason) {
        state.clear(orgId, reason);
        throw new StaleTimeTravelResponse();
      }
      const raw = response.headers.get(HEADER);
      const applied = parseInstant(raw);
      const mismatch = current.asOf
        ? !applied?.equals(current.asOf)
        : raw !== null;
      state.echo(orgId, applied, mismatch);
      if (mismatch && response.ok) throw new UnconfirmedTimeTravel(orgId);
    },
  };
}
