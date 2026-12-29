import { createApiClient } from '@tactus/api-client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import { AccessDenied, refreshOrgAccess } from '../org/queries.ts';
import { personQuery } from './queries.ts';

const orgId = '01920000-0000-7000-8000-000000000734';
const personId = '01920000-0000-7000-8000-000000000735';

function profileWithStatus(status: number) {
  const api = createApiClient({
    baseUrl: 'http://tactus.test',
    fetch: () => Promise.resolve(Response.json({ status }, { status })),
  });
  return new QueryClient().query(personQuery(api, orgId, personId, false));
}

test('a visible out-of-scope profile triggers the shell forbidden page, a missing profile triggers not found', async () => {
  await expect(profileWithStatus(403)).rejects.toBeInstanceOf(AccessDenied);
  await expect(profileWithStatus(404)).resolves.toBeNull();
});

test('a second focus drops pending profile productions when only the person leaves the group', async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<Response>();
  const visible = { productions: [{ name: 'Synthetic concert' }] };
  const requests: Request[] = [];
  const api = createApiClient({
    baseUrl: 'http://tactus.test',
    fetch: (request) => {
      requests.push(request);
      if (requests.length === 1) return Promise.resolve(Response.json(visible));
      if (requests.length === 2) return held.promise;
      return Promise.resolve(Response.json({ productions: [] }));
    },
  });
  // The leader retains rosters:read in the membership summary and query key.
  const observer = new QueryObserver(
    client,
    personQuery(api, orgId, personId, false, true),
  );
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    await observer.refetch();
    expect(observer.getCurrentResult().data).toEqual(visible);
    const first = refreshOrgAccess(client);
    const second = refreshOrgAccess(client);
    expect(requests).toHaveLength(3);
    expect(requests[1]?.signal.aborted).toBe(true);
    await second;
    held.resolve(Response.json(visible));
    await first;
    expect(observer.getCurrentResult().data?.productions).toEqual([]);
  } finally {
    unsubscribe();
    client.clear();
  }
});
