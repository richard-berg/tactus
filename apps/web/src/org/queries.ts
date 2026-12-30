import type { components } from '@tactus/api-client';
import {
  queryOptions,
  type QueryClient,
  type QueryFilters,
} from '@tanstack/react-query';
import { isProblem, type ApiClient } from '../app/health.ts';
import {
  StaleTimeTravelResponse,
  UnconfirmedTimeTravel,
} from '../time-travel/middleware.ts';
import { allows, type Requirement } from './access.ts';

export type OrgSummary = components['schemas']['OrgSummary'];
export type OrgMembership = components['schemas']['OrgMembership'];

export function orgQueryKey(orgId: string, ...parts: readonly unknown[]) {
  return ['org', orgId, ...parts] as const;
}

// A remounted page can start its first read before the previous write
// commits. Invalidation alone would join that request and publish old data.
export function refreshQueries(client: QueryClient, filters: QueryFilters) {
  void client.cancelQueries(filters, { silent: true });
  return client.invalidateQueries(filters);
}

export class AccessDenied extends Error {
  constructor() {
    super('Access denied');
  }
}

export function isForbidden(error: unknown): boolean {
  if (error instanceof AccessDenied) return true;
  const problem =
    error instanceof Error && 'problem' in error ? error.problem : error;
  return isProblem(problem) && problem.type.endsWith('/forbidden');
}

function failed(error: unknown): never {
  if (isForbidden(error)) throw new AccessDenied();
  throw new Error('Could not load organizations');
}

// The default focus handler shares in-flight requests. A policy can change
// while a response is pending, so replace those requests after checking the
// session and leave the normal focus handler to refresh other queries.
export const orgAccessOptions = {
  meta: { orgAccess: true },
  refetchOnWindowFocus: false,
  retry: false,
  networkMode: 'always',
} as const;

// The route guard already fetched the list and membership before mount.
const guardOptions = { ...orgAccessOptions, refetchOnMount: false } as const;

export function refreshOrgAccess(client: QueryClient) {
  const activeAccess: QueryFilters = {
    type: 'active',
    predicate: (query) => query.meta?.['orgAccess'] === true,
  };
  // cancelRefetch alone joins a pending initial load with no cached data.
  // Abort synchronously and let existing waiters follow the replacement.
  void client.cancelQueries(activeAccess, { silent: true });
  return client.refetchQueries(activeAccess);
}

export function orgsQuery(api: ApiClient) {
  return queryOptions({
    queryKey: ['me', 'orgs'],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/v1/me/orgs', { signal });
      if (!data) failed(error);
      return data.items;
    },
    // The route guard populates this query. Both the picker and the open
    // switcher observe it so a later policy change removes stale links.
    ...guardOptions,
  });
}

// On a direct visit the guard runs before OrgContext exists. Keep the
// organization ID available for recovery without exposing stale membership.
export class MembershipUnavailable extends Error {
  constructor(readonly orgId: string) {
    super('Could not load membership');
  }
}

export function membershipQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    queryKey: orgQueryKey(orgId, 'membership'),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await api
        .GET('/api/v1/orgs/{orgId}/me', { params: { path: { orgId } }, signal })
        .catch((error: unknown) => {
          if (
            signal.aborted ||
            error instanceof StaleTimeTravelResponse ||
            error instanceof UnconfirmedTimeTravel ||
            isForbidden(error)
          )
            throw error;
          throw new MembershipUnavailable(orgId);
        });
      if (response.status === 404) return null;
      if (response.status >= 500 && !isForbidden(error))
        throw new MembershipUnavailable(orgId);
      if (!data || data.org.id !== orgId) failed(error);
      return data;
    },
    ...guardOptions,
  });
}

// Keep this on the mutation itself so it still runs after the editor unmounts.
// Only a missing target with confirmed access permits further reads.
export function recheckOnDenial(
  api: ApiClient,
  orgId: string,
  client: QueryClient,
  required: Requirement,
  ...scopes: [string, ...string[]][]
) {
  function discard() {
    for (const scope of scopes)
      client.removeQueries({ queryKey: orgQueryKey(orgId, ...scope) });
  }
  return async (error: Error) => {
    const status =
      error instanceof Error && 'status' in error ? error.status : undefined;
    const membership = membershipQuery(api, orgId);
    if (status === 403 || isForbidden(error)) {
      discard();
      await client.resetQueries(membership);
      return false;
    }
    if (status !== 404) return false;
    // A missing target and a revoked login both return 404. Keep the form
    // and its error if the server confirms the viewer can still see the page.
    await refreshQueries(client, membership);
    const access = client.getQueryState(membership.queryKey);
    const current = access?.data;
    if (
      access?.status !== 'success' ||
      access.isInvalidated ||
      !current ||
      !Array.isArray(current.capabilities) ||
      !allows(
        required,
        (c) => current.capabilities.includes(c),
        current.productionAttendance,
      )
    ) {
      discard();
      // The viewer may have left this org before the denial arrived.
      // Inactive memberships were invalidated but never rechecked.
      client.removeQueries({ ...membership, type: 'inactive' });
      return false;
    }
    return true;
  };
}
