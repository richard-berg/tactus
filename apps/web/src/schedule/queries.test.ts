import { createApiClient } from '@tactus/api-client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import type { ApiClient } from '../app/health.ts';
import { AccessDenied, refreshOrgAccess } from '../org/queries.ts';
import {
  attendanceQuery,
  eventQuery,
  productionQuery,
  rosterQuery,
  standaloneQuery,
} from './queries.ts';

const orgId = '01920000-0000-7000-8000-000000001460';
const id = '01920000-0000-7000-8000-000000001461';
const baseUrl = 'http://tactus.test';

test('a long season follows each cursor and keeps starts only once in local date order', async () => {
  const requests: Record<string, string>[] = [];
  const asOf = '2026-10-31T00:00:00Z';
  const first = '2025-09-01T04:00:00Z';
  const split = '2026-10-06T04:00:00Z';
  const end = '2026-11-02T05:00:00Z';
  const pages = [
    {
      items: [
        { startsAt: '2025-08-31T23:00:00Z' },
        { startsAt: '2026-09-30T11:00:00Z' },
      ],
      nextCursor: 'next',
    },
    { items: [{ startsAt: first }], nextCursor: null },
    {
      items: [{ startsAt: '2026-09-30T11:00:00Z' }, { startsAt: split }],
      nextCursor: null,
    },
  ];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      requests.push(Object.fromEntries(new URL(request.url).searchParams));
      return Promise.resolve(Response.json({ ...pages.shift(), asOf }));
    },
  });
  const rows = await new QueryClient().query(
    standaloneQuery(
      api,
      orgId,
      { id, name: 'Long season', startsOn: '2025-09-01', endsOn: '2026-11-01' },
      'America/New_York',
    ),
  );
  expect(requests).toEqual([
    { from: first, to: split, standalone: 'true' },
    { from: first, to: split, standalone: 'true', cursor: 'next' },
    { from: split, to: end, standalone: 'true' },
  ]);
  expect(rows.map((e) => e.startsAt)).toEqual([
    first,
    '2026-09-30T11:00:00Z',
    split,
  ]);
});

test('malformed schedule IDs do not issue requests for any detail resource', async () => {
  const requests: Request[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      requests.push(request);
      return Promise.resolve(Response.json({}));
    },
  });
  const client = new QueryClient();
  const missing = await Promise.all([
    client.query(productionQuery(api, orgId, 'invalid')),
    client.query(eventQuery(api, orgId, 'invalid')),
    client.query(attendanceQuery(api, orgId, 'invalid')),
    client.query(rosterQuery(api, orgId, 'invalid')),
  ]);
  expect(missing).toEqual([null, null, null, null]);
  expect(requests).toHaveLength(0);
});

test('denied and missing schedule resources route to the corresponding shell views', async () => {
  const api = (status: number) =>
    createApiClient({
      baseUrl,
      fetch: () => Promise.resolve(Response.json({ status }, { status })),
    });
  const client = new QueryClient();
  await expect(
    client.query(productionQuery(api(403), orgId, id)),
  ).rejects.toBeInstanceOf(AccessDenied);
  await expect(
    client.query(eventQuery(api(403), orgId, id)),
  ).rejects.toBeInstanceOf(AccessDenied);
  await expect(
    client.query(productionQuery(api(404), orgId, id)),
  ).resolves.toBeNull();
  await expect(
    client.query(eventQuery(api(404), orgId, id)),
  ).resolves.toBeNull();
});

const observers = {
  production: (client, api) =>
    new QueryObserver(client, productionQuery(api, orgId, id)),
  event: (client, api) => new QueryObserver(client, eventQuery(api, orgId, id)),
  attendance: (client, api) =>
    new QueryObserver(client, attendanceQuery(api, orgId, id)),
  roster: (client, api) =>
    new QueryObserver(client, rosterQuery(api, orgId, id)),
} satisfies Record<string, (client: QueryClient, api: ApiClient) => unknown>;

for (const [resource, observe] of Object.entries(observers)) {
  test.each(['initial load', 'background refresh'])(
    resource + ' access replaces a pending %s after revocation',
    async (stage) => {
      const client = new QueryClient();
      const held = Promise.withResolvers<Response>();
      const requests: Request[] = [];
      const background = stage === 'background refresh';
      const api = createApiClient({
        baseUrl,
        fetch: (request) => {
          requests.push(request);
          if (background && requests.length === 1)
            return Promise.resolve(Response.json({ id }));
          if (requests.length === (background ? 2 : 1)) return held.promise;
          return Promise.resolve(Response.json({}, { status: 403 }));
        },
      });
      const observer = observe(client, api);
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        if (background) {
          await observer.refetch();
          void refreshOrgAccess(client);
        }
        const pending = requests.at(-1);
        const recheck = refreshOrgAccess(client);
        expect(pending?.signal.aborted).toBe(true);
        held.resolve(Response.json({ id, name: 'Stale reply' }));
        await recheck;
        expect(observer.getCurrentResult().error).toBeInstanceOf(AccessDenied);
        expect(observer.getCurrentResult().data).toEqual(
          background ? { id } : undefined,
        );
      } finally {
        unsubscribe();
        client.clear();
      }
    },
  );
}
