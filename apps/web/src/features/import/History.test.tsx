import { createApiClient } from '@tactus/api-client';
import { FixedClock, Temporal } from '@tactus/clock';
import { ORG_A } from '@tactus/test-db/fixtures';
import {
  CancelledError,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { expect, test } from 'vitest';
import { ApiContext } from '../../app/context.ts';
import { OrgContext } from '../../org/index.ts';
import { membershipQuery, type OrgMembership } from '../../org/queries.ts';
import { TimeTravelContext } from '../../time-travel/hooks.ts';
import { createTimeTravelState } from '../../time-travel/state.ts';
import { History } from './History.tsx';
import { m } from './messages.ts';
import { runQuery, runsQuery, type Run, type RunSummary } from './queries.ts';

const membership: OrgMembership = {
  org: {
    id: ORG_A,
    slug: 'example-choir',
    name: 'Example Choir',
    status: 'evaluation',
    locale: 'en',
    timeZone: 'UTC',
  },
  capabilities: ['admin:write'],
  orgPersonId: '01920000-0000-7000-8000-000000005708',
  displayName: 'Example Person',
};
const clock = new FixedClock(Temporal.Instant.from('2026-11-01T12:01:00Z'));
const active: RunSummary = {
  id: '01920000-0000-7000-8000-000000005701',
  mode: 'initial',
  status: 'committing',
  autoCommit: false,
  wipe: false,
  requiresWipe: false,
  wipedAt: null,
  startedAt: clock.now().subtract({ minutes: 1 }).toString(),
  finishedAt: null,
  errorCode: null,
};
const committing: Run = {
  ...active,
  progress: { phase: 'committing', done: 0 },
  counts: { entities: {}, reviews: {} },
};
const failed: RunSummary = {
  ...active,
  status: 'failed',
  errorCode: 'internal',
  requiresWipe: true,
  finishedAt: clock.now().toString(),
};

async function history(summary: RunSummary, detail: Run) {
  const api = createApiClient({ baseUrl: 'http://tactus.test' });
  const client = new QueryClient();
  client.setQueryData(runsQuery(api, ORG_A).queryKey, [summary]);
  client.setQueryData(runQuery(api, ORG_A, detail.id).queryKey, detail);
  const router = createRouter({
    routeTree: createRootRoute({
      component: History,
      staticData: { title: m.history },
    }),
    history: createMemoryHistory(),
  });
  await router.load();
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ApiContext value={api}>
          <OrgContext
            value={{
              membership,
              capabilities: new Set(membership.capabilities),
            }}
          >
            <TimeTravelContext value={createTimeTravelState(null)}>
              <IntlProvider locale="en">
                <RouterProvider router={router} />
              </IntlProvider>
            </TimeTravelContext>
          </OrgContext>
        </ApiContext>
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test('a failed summary after refocus enables wipe despite the cached committing detail', async () => {
  const html = await history(failed, committing);
  expect(html).toContain('Import failed');
  const opener = html.match(
    /<button[^>]*aria-haspopup="dialog"[^>]*>Wipe and re-import/,
  )?.[0];
  expect(opener).toBeDefined();
  expect(opener).not.toContain(' disabled=');
});

test('polling can finish an active summary and only matching details supply totals', async () => {
  const committed: Run = {
    ...committing,
    status: 'committed',
    progress: { phase: 'committed', done: 1 },
    requiresWipe: true,
    finishedAt: clock.now().toString(),
    counts: {
      entities: { org_person: { created: 7, updated: 0, unchanged: 0 } },
      reviews: {},
    },
  };
  const stale = await history(committed, committing);
  expect(stale).toContain('Import complete');
  expect(stale).not.toContain('0 created');
  expect(await history(active, committed)).toContain('7 created');
  expect(await history(committed, committed)).toContain('7 created');
});

test.each([true, false])(
  'missing history detail rechecks membership and refreshes only authorized lists (admin %s)',
  async (admin) => {
    const client = new QueryClient();
    const requests: string[] = [];
    const api = createApiClient({
      baseUrl: 'http://tactus.test',
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        requests.push(path);
        if (path.endsWith('/me'))
          return Promise.resolve(
            Response.json(
              admin ? membership : { ...membership, capabilities: [] },
            ),
          );
        if (path.endsWith('/runs'))
          return Promise.resolve(
            Response.json({ items: [failed], nextCursor: null }),
          );
        return Promise.resolve(Response.json({}, { status: 404 }));
      },
    });
    const access = membershipQuery(api, ORG_A);
    const runs = runsQuery(api, ORG_A);
    const detail = runQuery(api, ORG_A, active);
    client.setQueryData(access.queryKey, membership);
    client.setQueryData(runs.queryKey, [active]);
    client.setQueryData(detail.queryKey, committing);
    const unsubscribeAccess = new QueryObserver(client, access).subscribe(
      () => undefined,
    );
    const unsubscribeRuns = new QueryObserver(client, {
      ...runs,
      refetchOnMount: false,
    }).subscribe(() => undefined);
    try {
      const poll = client.query(detail);
      if (admin) await expect(poll).resolves.toBeNull();
      else await expect(poll).rejects.toBeInstanceOf(CancelledError);
      const root = '/api/v1/orgs/' + ORG_A;
      expect(requests).toEqual([
        root + '/imports/runs/' + committing.id,
        root + '/me',
        ...(admin ? [root + '/imports/runs'] : []),
      ]);
      expect(client.getQueryData(runs.queryKey)).toEqual(
        admin ? [failed] : undefined,
      );
      expect(client.getQueryData(detail.queryKey)).toBe(
        admin ? null : undefined,
      );
    } finally {
      unsubscribeRuns();
      unsubscribeAccess();
      client.clear();
    }
  },
);
