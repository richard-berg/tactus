import type { createApiClient, Problem } from '@tactus/api-client';
import { queryOptions } from '@tanstack/react-query';

export type ApiClient = ReturnType<typeof createApiClient>;

export class HealthError extends Error {
  readonly problem: Problem | undefined;

  constructor(problem: Problem | undefined) {
    super('the health check failed');
    this.name = 'HealthError';
    this.problem = problem;
  }
}

/** A proxy or the edge can answer with anything, so check before trusting the type. */
export function isProblem(body: unknown): body is Problem {
  return (
    typeof body === 'object' &&
    body !== null &&
    'type' in body &&
    typeof body.type === 'string' &&
    'instance' in body &&
    typeof body.instance === 'string'
  );
}

export function healthQuery(api: ApiClient) {
  return queryOptions({
    queryKey: ['health'],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/v1/health', { signal });
      const body: unknown = data;
      if (
        typeof body !== 'object' ||
        body === null ||
        !('status' in body) ||
        body.status !== 'ok'
      ) {
        const problem: unknown = error;
        throw new HealthError(isProblem(problem) ? problem : undefined);
      }
      return { status: body.status };
    },
    // Say so at once, with a button, and don't wait for the browser to think it's online.
    retry: false,
    networkMode: 'always',
  });
}
