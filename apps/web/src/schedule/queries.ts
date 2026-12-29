import type { components } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import { seasonRange, EVENT_WINDOW_HOURS } from '@tactus/domain/seasons';
import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import type { ApiClient } from '../app/health.ts';
import { AccessDenied, orgAccessOptions, orgQueryKey } from '../org/queries.ts';

export type Season = components['schemas']['Season'];
export type Production = components['schemas']['ProductionSummary'];
export type ProductionDetail = components['schemas']['ProductionDetail'];
export type EventSummary = components['schemas']['EventSummary'];

function failed(status: number): never {
  if (status === 403) throw new AccessDenied();
  throw new Error('Could not load schedule');
}

type Page<T> = { items: T[]; nextCursor: string | null; asOf: string };
export async function allPages<T>(
  get: (params: { cursor?: string }) => Promise<Page<T>>,
) {
  const first = await get({});
  const items = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await get({ cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return { items, asOf: first.asOf };
}

const options = { gcTime: 0, retry: false } as const;
const detailOptions = { ...orgAccessOptions, gcTime: 0 } as const;

export function seasonsQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'seasons'),
    queryFn: ({ signal }) =>
      allPages<Season>(async (query) => {
        const { data, response } = await api.GET(
          '/api/v1/orgs/{orgId}/seasons',
          { params: { path: { orgId }, query }, signal },
        );
        return data ?? failed(response.status);
      }),
  });
}

export function productionsQuery(
  api: ApiClient,
  orgId: string,
  seasonId: string,
) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'productions', seasonId),
    queryFn: ({ signal }) =>
      allPages<Production>(async (cursor) => {
        const { data, response } = await api.GET(
          '/api/v1/orgs/{orgId}/productions',
          {
            params: { path: { orgId }, query: { seasonId, ...cursor } },
            signal,
          },
        );
        return data ?? failed(response.status);
      }),
  });
}

export function standaloneQuery(
  api: ApiClient,
  orgId: string,
  season: Season,
  timeZone: string,
) {
  const range = seasonRange(
    {
      startsOn: Temporal.PlainDate.from(season.startsOn),
      endsOn: Temporal.PlainDate.from(season.endsOn),
    },
    timeZone,
  );
  const end = range.to.toString();
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'standalone', range.from.toString(), end),
    queryFn: async ({ signal }) => {
      const events: EventSummary[] = [];
      let start = range.from;
      while (Temporal.Instant.compare(start, range.to) < 0) {
        const max = start.add({ hours: EVENT_WINDOW_HOURS });
        const stop =
          Temporal.Instant.compare(max, range.to) < 0 ? max : range.to;
        const from = start.toString();
        const to = stop.toString();
        const { items } = await allPages<EventSummary>(async (cursor) => {
          const { data, response } = await api.GET(
            '/api/v1/orgs/{orgId}/events',
            {
              params: {
                path: { orgId },
                query: { from, to, standalone: 'true', ...cursor },
              },
              signal,
            },
          );
          return data ?? failed(response.status);
        });
        // The API returns overlaps. Keep only starts in this slice, so long
        // events cannot spill in from another season or appear twice.
        events.push(
          ...items.filter(
            (e) => Temporal.Instant.compare(e.startsAt, start) >= 0,
          ),
        );
        start = stop;
      }
      return events.sort((a, b) =>
        Temporal.Instant.compare(a.startsAt, b.startsAt),
      );
    },
  });
}

export function productionQuery(
  api: ApiClient,
  orgId: string,
  productionId: string,
) {
  return queryOptions({
    ...detailOptions,
    queryKey: orgQueryKey(orgId, 'production', productionId),
    queryFn: async ({ signal }) => {
      if (!z.uuid().safeParse(productionId).success) return null;
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/productions/{productionId}',
        { params: { path: { orgId, productionId } }, signal },
      );
      if (response.status === 404) return null;
      return data ?? failed(response.status);
    },
  });
}

export function eventQuery(api: ApiClient, orgId: string, eventId: string) {
  return queryOptions({
    ...detailOptions,
    queryKey: orgQueryKey(orgId, 'event', eventId),
    queryFn: async ({ signal }) => {
      if (!z.uuid().safeParse(eventId).success) return null;
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/events/{eventId}',
        { params: { path: { orgId, eventId } }, signal },
      );
      if (response.status === 404) return null;
      return data ?? failed(response.status);
    },
  });
}

export function attendanceQuery(
  api: ApiClient,
  orgId: string,
  productionId: string,
) {
  return queryOptions({
    ...detailOptions,
    queryKey: orgQueryKey(orgId, 'attendance', productionId),
    queryFn: async ({ signal }) => {
      if (!z.uuid().safeParse(productionId).success) return null;
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/productions/{productionId}/attendance',
        { params: { path: { orgId, productionId } }, signal },
      );
      if (response.status === 404) return null;
      return data ?? failed(response.status);
    },
  });
}

export function rosterQuery(
  api: ApiClient,
  orgId: string,
  productionId: string,
) {
  return queryOptions({
    ...detailOptions,
    queryKey: orgQueryKey(orgId, 'roster', productionId),
    queryFn: async ({ signal }) => {
      if (!z.uuid().safeParse(productionId).success) return null;
      const { data, response } = await api.GET(
        '/api/v1/orgs/{orgId}/productions/{productionId}/roster',
        { params: { path: { orgId, productionId } }, signal },
      );
      if (response.status === 404) return null;
      return data ?? failed(response.status);
    },
  });
}
