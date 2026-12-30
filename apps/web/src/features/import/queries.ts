import type { components, paths } from '@tactus/api-client';
import { ACTIVE_RUN_STATUSES } from '@tactus/domain/import-wizard';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import type { ApiClient } from '../../app/health.ts';
import {
  AccessDenied,
  orgQueryKey,
  recheckOnDenial,
  refreshQueries,
} from '../../org/queries.ts';

export type Run = components['schemas']['ImportRun'];
export type RunSummary = components['schemas']['ImportRunSummary'];
export type Source = components['schemas']['ImportSource'];
export type Profile = components['schemas']['ImportProfile'];
export type StartInput =
  paths['/api/v1/orgs/{orgId}/imports/runs']['post']['requestBody']['content']['application/json'];

export const pollInterval = 2_000;
export function isActive({ status }: RunSummary) {
  return ACTIVE_RUN_STATUSES.some((active) => active === status);
}

// Older summaries only identify fully committed imports.
export function requiresWipe(run: RunSummary) {
  return run.requiresWipe ?? run.status === 'committed';
}

function failed(response: Response): never {
  if (response.status === 403) throw new AccessDenied();
  throw new Error('Could not load import');
}

const options = { retry: false, gcTime: 0 } as const;

export function profileQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'import', 'profile'),
    queryFn: async ({ signal }) => {
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/imports/profile',
        {
          params: { path: { orgId } },
          signal,
        },
      );
      if (response.status === 404) return null;
      return data ?? failed(response);
    },
  });
}

export function connectorsQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'import', 'connectors'),
    queryFn: async ({ signal }) => {
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/imports/connectors',
        {
          params: { path: { orgId } },
          signal,
        },
      );
      return data?.items ?? failed(response);
    },
  });
}

export function sourcesQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'import', 'sources'),
    queryFn: async ({ signal }) => {
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/imports/sources',
        {
          params: { path: { orgId } },
          signal,
        },
      );
      return data?.items ?? failed(response);
    },
  });
}

// A run that requires a wipe can be on an older page. Only fetch counts for
// runs on screen, since the history endpoint returns summaries without counts.
export function runsQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'import', 'runs'),
    queryFn: async ({ signal }) => {
      const page = (cursor: string | null) =>
        api.GET('/api/v1/orgs/{orgId}/imports/runs', {
          params: { path: { orgId }, query: cursor ? { cursor } : {} },
          signal,
        });
      const runs: RunSummary[] = [];
      let cursor: string | null = null;
      do {
        const result = await page(cursor);
        if (!result.data) failed(result.response);
        runs.push(...result.data.items);
        cursor = result.data.nextCursor;
      } while (cursor);
      return runs;
    },
  });
}

export function recheckImportAccess(
  api: ApiClient,
  orgId: string,
  client: QueryClient,
  status: 403 | 404,
) {
  const recheck = recheckOnDenial(api, orgId, client, 'admin:write', [
    'import',
  ]);
  return recheck(Object.assign(new Error('Import request denied'), { status }));
}

export function runQuery(
  api: ApiClient,
  orgId: string,
  run: string | RunSummary,
) {
  const runId = typeof run === 'string' ? run : run.id;
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'import', 'runs', runId),
    queryFn: async ({ signal, client }) => {
      if (!z.uuid().safeParse(runId).success) return null;
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/imports/runs/{runId}',
        {
          params: { path: { orgId, runId } },
          signal,
        },
      );
      if (response.status === 404) {
        // A listed run can disappear because the viewer lost access. If
        // still authorized, refresh only the list to reconcile a stale row.
        if (typeof run !== 'string') {
          signal.throwIfAborted();
          await recheckImportAccess(api, orgId, client, 404);
          if (!signal.aborted)
            await refreshQueries(client, {
              queryKey: orgQueryKey(orgId, 'import', 'runs'),
              exact: true,
            });
        }
        return null;
      }
      return data ?? failed(response);
    },
    refetchInterval: ({ state }) => {
      const current = state.data ?? (typeof run === 'string' ? null : run);
      return current && isActive(current) ? pollInterval : false;
    },
    refetchIntervalInBackground: false,
  });
}

export type ReviewItem = components['schemas']['ReviewItem'];
export type ReviewCluster = components['schemas']['ImportReviewCluster'];
export type Decision = components['schemas']['ImportDecisionValue'];

async function reviewPages<T>(
  read: (query: { limit: number; cursor?: string }) => Promise<{
    data?: {
      items: T[];
      nextCursor: string | null;
      reviewRevision?: string | null;
    };
    response: Response;
  }>,
) {
  const items: T[] = [];
  let cursor: string | null = null;
  let reviewRevision: string | null | undefined;
  do {
    const result = await read({ limit: 200, ...(cursor && { cursor }) });
    // A remap can replace the cursor or keep it while changing the answers.
    // Discard partial results so the wizard never submits a mixed preview.
    if (cursor && reviewRevision && result.response.status === 404)
      return { items: [], reviewRevision: null };
    if (!result.data) failed(result.response);
    if (
      result.data.reviewRevision === null ||
      (cursor && result.data.reviewRevision !== reviewRevision)
    )
      return { items: [], reviewRevision: null };
    reviewRevision = result.data.reviewRevision;
    items.push(...result.data.items);
    cursor = result.data.nextCursor;
  } while (cursor);
  return { items, reviewRevision };
}

export function reviewQuery(api: ApiClient, orgId: string, runId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'import', 'runs', runId, 'review'),
    queryFn: ({ signal }) =>
      reviewPages<ReviewItem>((query) =>
        api.GET('/api/v1/orgs/{orgId}/imports/runs/{runId}/review-items', {
          params: { path: { orgId, runId }, query },
          signal,
        }),
      ),
  });
}

// Only an open picker or a saved target needs this directory. Keep searches
// local and separate from the proposals that determine review counts.
export function reviewClustersQuery(
  api: ApiClient,
  orgId: string,
  runId: string,
  sessionId: string | undefined,
) {
  return queryOptions({
    ...options,
    // Virtualized cards share the directory. Mounting another saved target
    // while scrolling must not reload every page.
    refetchOnMount: false,
    queryKey: orgQueryKey(
      orgId,
      'import',
      'runs',
      runId,
      'review-clusters',
      sessionId,
    ),
    queryFn: async ({ signal }) => {
      if (!sessionId) throw new Error('Missing import viewer');
      const { items } = await reviewPages<ReviewCluster>((query) =>
        api.GET('/api/v1/orgs/{orgId}/imports/runs/{runId}/review-clusters', {
          params: { path: { orgId, runId }, query },
          signal,
        }),
      );
      return items;
    },
  });
}
