import { createApiClient } from '@tactus/api-client';
import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import { AccessDenied } from '../../org/queries.ts';
import {
  profileQuery,
  requiresWipe,
  reviewClustersQuery,
  reviewQuery,
  runQuery,
  runsQuery,
  sourcesQuery,
} from './queries.ts';

const orgId = '01920000-0000-7000-8000-000000005710';
const runId = '01920000-0000-7000-8000-000000005711';
const baseUrl = 'http://tactus.test';

test('newest-first history includes a committed predecessor beyond the first cursor', async () => {
  const calls: string[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      calls.push(request.url);
      const next = new URL(request.url).searchParams.has('cursor');
      return Promise.resolve(
        Response.json(
          next
            ? { items: [{ status: 'committed' }], nextCursor: null }
            : { items: [{ status: 'failed' }], nextCursor: runId },
        ),
      );
    },
  });
  const items = await new QueryClient().query(runsQuery(api, orgId));
  const path = baseUrl + '/api/v1/orgs/' + orgId + '/imports/runs';
  expect(calls).toEqual([path, path + '?cursor=' + runId]);
  expect(items.map((item) => item.status)).toEqual(['failed', 'committed']);
  expect(items.map(requiresWipe)).toEqual([false, true]);
});

test('a failed run only requires a wipe when it committed batches', async () => {
  const api = createApiClient({
    baseUrl,
    fetch: () =>
      Promise.resolve(
        Response.json({
          items: [
            { status: 'failed', requiresWipe: false },
            { status: 'failed', requiresWipe: true },
          ],
          nextCursor: null,
        }),
      ),
  });
  const items = await new QueryClient().query(runsQuery(api, orgId));
  expect(items.map(requiresWipe)).toEqual([false, true]);
});

const revision = '01920000-0000-7000-8000-000000005714';
const cursorId = '01920000-0000-7000-8000-000000005715';

function readReview(next: Response) {
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      const query = new URL(request.url).searchParams;
      if (query.has('cursor')) {
        expect(query.get('cursor')).toBe(cursorId);
        return Promise.resolve(next);
      }
      return Promise.resolve(
        Response.json({
          items: [{ id: cursorId }],
          nextCursor: cursorId,
          reviewRevision: revision,
        }),
      );
    },
  });
  return new QueryClient().query(reviewQuery(api, orgId, runId));
}

test('a consistent preview keeps all pages and their common revision for the next write', async () => {
  const last = { id: '01920000-0000-7000-8000-000000005716' };
  await expect(
    readReview(
      Response.json({
        items: [last],
        nextCursor: null,
        reviewRevision: revision,
      }),
    ),
  ).resolves.toEqual({
    items: [{ id: cursorId }, last],
    reviewRevision: revision,
  });
});

test.each([
  ['a new mapping pass', '01920000-0000-7000-8000-000000005717'],
  ['mapping in progress', null],
] as const)(
  'review pagination discards the whole preview on %s',
  async (_, reviewRevision) => {
    await expect(
      readReview(
        Response.json({ items: [], nextCursor: null, reviewRevision }),
      ),
    ).resolves.toEqual({ items: [], reviewRevision: null });
  },
);

test('a replaced review cursor discards the preview while denied access reaches the shell', async () => {
  await expect(readReview(Response.json({}, { status: 404 }))).resolves.toEqual(
    {
      items: [],
      reviewRevision: null,
    },
  );
  await expect(
    readReview(Response.json({}, { status: 403 })),
  ).rejects.toBeInstanceOf(AccessDenied);
});

test('review clusters follow their own cursors and stay scoped to a confirmed viewer, org and run', async () => {
  const requests: string[] = [];
  const session = '01920000-0000-7000-8000-000000005712';
  const cursor = '01920000-0000-7000-8000-000000005713';
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      requests.push(request.url);
      const next = new URL(request.url).searchParams.has('cursor');
      return Promise.resolve(
        Response.json({
          items: [{ displayName: next ? 'Ash Example' : 'Sky Example' }],
          nextCursor: next ? null : cursor,
        }),
      );
    },
  });
  const client = new QueryClient();
  const directory = reviewClustersQuery(api, orgId, runId, session);
  expect(directory.gcTime).toBe(0);
  expect(directory.queryKey).not.toEqual(
    reviewClustersQuery(api, cursor, runId, session).queryKey,
  );
  expect(directory.queryKey).not.toEqual(
    reviewClustersQuery(api, orgId, cursor, session).queryKey,
  );
  expect(directory.queryKey).not.toEqual(
    reviewClustersQuery(api, orgId, runId, cursor).queryKey,
  );
  await expect(
    client.query(reviewClustersQuery(api, orgId, runId, undefined)),
  ).rejects.toThrow('Missing import viewer');
  const rows = await client.query(directory);
  expect(rows.map(({ displayName }) => displayName)).toEqual([
    'Sky Example',
    'Ash Example',
  ]);
  const url =
    baseUrl +
    '/api/v1/orgs/' +
    orgId +
    '/imports/runs/' +
    runId +
    '/review-clusters?limit=200';
  expect(requests).toEqual([url, url + '&cursor=' + cursor]);
});

test('missing profiles begin setup, foreign runs stay missing and forbidden queries reach the shell', async () => {
  const client = new QueryClient();
  const api = (status: number) =>
    createApiClient({
      baseUrl,
      fetch: () => Promise.resolve(Response.json({ status }, { status })),
    });
  await expect(client.query(profileQuery(api(404), orgId))).resolves.toBeNull();
  await expect(
    client.query(runQuery(api(404), orgId, runId)),
  ).resolves.toBeNull();
  await expect(
    client.query(runQuery(api(403), orgId, runId)),
  ).rejects.toBeInstanceOf(AccessDenied);
  await expect(
    client.query(sourcesQuery(api(403), orgId)),
  ).rejects.toBeInstanceOf(AccessDenied);
  await expect(
    client.query(reviewClustersQuery(api(403), orgId, runId, orgId)),
  ).rejects.toBeInstanceOf(AccessDenied);
  await expect(
    client.query(runQuery(api(403), orgId, 'invalid')),
  ).resolves.toBeNull();
});
