import { createApiClient } from '@tactus/api-client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import type { ApiClient } from '../app/health.ts';
import { isForbidden, refreshOrgAccess } from '../org/queries.ts';
import {
  choicesQuery,
  dashboardQuery,
  debriefQuery,
  ensemblesQuery,
  type EventChoice,
} from './queries.ts';

const baseUrl = 'http://tactus.test';
const orgId = '01920000-0000-7000-8000-000000001370';
const a = '01920000-0000-7000-8000-000000001371';
const b = '01920000-0000-7000-8000-000000001372';
const c = '01920000-0000-7000-8000-000000001373';
const asOf = '2026-10-31T12:00:00Z';
const choice: EventChoice = {
  id: a,
  title: 'Synthetic rehearsal',
  productionName: 'Synthetic concert',
  startsAt: '2026-10-30T10:00:00Z',
  endsAt: '2026-10-30T11:00:00Z',
  timeZone: 'UTC',
};

function page(items: unknown[], nextCursor: string | null = null) {
  return Response.json({ items, nextCursor, asOf });
}

function twoPages(first: unknown[], last: unknown[]) {
  const requests: Record<string, string>[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      requests.push(Object.fromEntries(new URL(request.url).searchParams));
      return Promise.resolve(
        requests.length === 1 ? page(first, 'next') : page(last),
      );
    },
  });
  return { api, requests };
}

test.each(['past', 'upcoming'] as const)(
  'the %s picker follows every cursor before sorting by report time and ID',
  async (period) => {
    const longer = {
      ...choice,
      id: b,
      startsAt: '2026-10-30T09:00:00Z',
      endsAt: '2026-10-30T11:00:00.000001Z',
    };
    const { api, requests } = twoPages(
      [choice],
      [longer, { ...longer, id: c }],
    );
    const items = await new QueryClient().query(
      choicesQuery(api, orgId, period),
    );
    expect(requests).toEqual([{ period }, { period, cursor: 'next' }]);
    expect(items.map((row) => row.id)).toEqual(
      period === 'past' ? [c, b, a] : [b, c, a],
    );
  },
);

test('the policy picker puts the default first even when it arrives on the final page', async () => {
  const { api, requests } = twoPages(
    [{ id: a, name: 'Synthetic B', isDefault: false }],
    [
      { id: b, name: 'Synthetic A', isDefault: false },
      { id: c, name: 'Synthetic C', isDefault: true },
    ],
  );
  const items = await new QueryClient().query(ensemblesQuery(api, orgId));
  expect(requests).toEqual([{}, { cursor: 'next' }]);
  expect(items.map((row) => row.id)).toEqual([c, b, a]);
});

test('a focus recheck discards pending picker pages for a revoked production and keeps the remaining choices', async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<Response>();
  const pending = Promise.withResolvers<Request>();
  const remaining = { ...choice, id: b };
  let revoked = false;
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      if (revoked) return Promise.resolve(page([remaining]));
      if (!new URL(request.url).searchParams.has('cursor'))
        return Promise.resolve(page([choice], 'next'));
      pending.resolve(request);
      return held.promise;
    },
  });
  const observer = new QueryObserver(client, choicesQuery(api, orgId, 'past'));
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    const request = await pending.promise;
    revoked = true;
    const recheck = refreshOrgAccess(client);
    expect(request.signal.aborted).toBe(true);
    held.resolve(page([remaining]));
    await recheck;
    expect(observer.getCurrentResult().data).toEqual([remaining]);
  } finally {
    unsubscribe();
    client.clear();
  }
});

const observers = {
  debrief: (client, api) =>
    new QueryObserver(client, debriefQuery(api, orgId, a, {})),
  dashboard: (client, api) =>
    new QueryObserver(client, dashboardQuery(api, orgId, a)),
} satisfies Record<string, (client: QueryClient, api: ApiClient) => unknown>;

for (const [name, observe] of Object.entries(observers)) {
  test.each(['initial load', 'background refresh'])(
    name + ' replaces a pending %s after production access is revoked',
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
            return Promise.resolve(Response.json({ event: choice }));
          if (requests.length === (background ? 2 : 1)) return held.promise;
          return Promise.resolve(
            Response.json(
              {
                type: 'https://jointactus.com/problems/forbidden',
                title: 'Forbidden',
                status: 403,
                instance: 'urn:uuid:' + a,
              },
              { status: 403 },
            ),
          );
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
        held.resolve(
          Response.json({ event: { ...choice, title: 'Stale reply' } }),
        );
        await recheck;
        const { data, error } = observer.getCurrentResult();
        expect(isForbidden(error)).toBe(true);
        expect(data).toEqual(background ? { event: choice } : undefined);
      } finally {
        unsubscribe();
        client.clear();
      }
    },
  );
}
