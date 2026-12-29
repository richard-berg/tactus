import { z } from 'zod';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { components } from '@tactus/api-client';
import type { ApiClient } from '../app/health.ts';
import { AccessDenied, orgAccessOptions, orgQueryKey } from '../org/queries.ts';

export type Person = components['schemas']['PersonListItem'];
export type Profile = components['schemas']['PersonDetail'];
export type Section = components['schemas']['SectionRef'];
export type SectionOption = components['schemas']['SectionOption'];

function failed(status: number): never {
  if (status === 403) throw new AccessDenied();
  throw new Error('Could not load people');
}

export function peopleQuery(api: ApiClient, orgId: string, admin: boolean) {
  return infiniteQueryOptions({
    queryKey: orgQueryKey(orgId, 'people', admin),
    gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) => {
      const { data, response } = await api.GET('/api/v1/orgs/{orgId}/people', {
        params: {
          path: { orgId },
          query: pageParam ? { cursor: pageParam } : {},
        },
        signal,
      });
      if (!data) failed(response.status);
      return data;
    },
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
  });
}

export function personQuery(
  api: ApiClient,
  orgId: string,
  orgPersonId: string,
  admin: boolean,
  roster = false,
) {
  return queryOptions({
    // A person can leave a leader's group without changing the leader's
    // organization capabilities or this query key.
    ...orgAccessOptions,
    gcTime: 0,
    queryKey: orgQueryKey(orgId, 'person', orgPersonId, admin, roster),
    queryFn: async ({ signal }) => {
      if (!z.uuid().safeParse(orgPersonId).success) return null;
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/people/{orgPersonId}',
        {
          params: { path: { orgId, orgPersonId } },
          signal,
        },
      );
      if (response.status === 404) return null;
      if (!data) failed(response.status);
      return data;
    },
  });
}
