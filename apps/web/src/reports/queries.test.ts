import { createApiClient } from '@tactus/api-client';
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from '@tanstack/react-query';
import { expect, test } from 'vitest';
import type { ApiClient } from '../app/health.ts';
import {
  isForbidden,
  membershipQuery,
  orgQueryKey,
  refreshOrgAccess,
} from '../org/queries.ts';
import {
  choicesQuery,
  dashboardQuery,
  debriefQuery,
  ensemblesQuery,
  pipelineMutation,
  pipelineQuery,
  policyMutation,
  stepPreviewQuery,
  policyQuery,
  versionsQuery,
  type EventChoice,
  type PolicyInput,
} from './queries.ts';

const baseUrl = 'http://tactus.test';
const orgId = '01920000-0000-7000-8000-000000001370';
const a = '01920000-0000-7000-8000-000000001371';
const b = '01920000-0000-7000-8000-000000001372';
const c = '01920000-0000-7000-8000-000000001373';
const asOf = '2026-10-31T12:00:00Z';
const choice: EventChoice = {
  ensembleId: b,
  id: a,
  title: 'Synthetic rehearsal',
  productionName: 'Synthetic concert',
  startsAt: '2026-10-30T10:00:00Z',
  endsAt: '2026-10-30T11:00:00Z',
  timeZone: 'UTC',
};

const policy: PolicyInput = {
  name: 'Synthetic policy',
  scope: 'production',
  windowDays: null,
  atRiskThreshold: '3',
  atRiskCountsProjected: true,
  steps: [],
};

// Detach the observer as if the user left the editor during the save.
function saveAndLeave(
  client: QueryClient,
  api: ApiClient,
  action: 'policy' | 'install' | 'reorder',
) {
  if (action === 'policy') {
    const editor = new MutationObserver(
      client,
      policyMutation(api, orgId, a, client),
    );
    const pending = editor.mutate(policy);
    editor.reset();
    return pending;
  }
  const editor = new MutationObserver(
    client,
    pipelineMutation(api, orgId, client),
  );
  const pending = editor.mutate(action === 'install' ? 'install' : []);
  editor.reset();
  return pending;
}

test.each(['policy', 'debrief', 'install', 'reorder'] as const)(
  '%s replaces an initial GET started before the previous editor’s save committed',
  async (view) => {
    const client = new QueryClient();
    const held = Promise.withResolvers<Response>();
    const saved = Promise.withResolvers<Response>();
    const reads: Request[] = [];
    const result =
      view === 'policy'
        ? { policy }
        : view === 'debrief'
          ? { event: choice }
          : { sections: [] };
    const api = createApiClient({
      baseUrl,
      fetch: (request) => {
        if (request.method !== 'GET') return saved.promise;
        reads.push(request);
        if (reads.length === 1) return held.promise;
        return Promise.resolve(Response.json(result));
      },
    });
    const pending = saveAndLeave(
      client,
      api,
      view === 'debrief' ? 'policy' : view,
    );
    const observer =
      view === 'policy'
        ? new QueryObserver(client, policyQuery(api, orgId, a))
        : view === 'debrief'
          ? new QueryObserver(
              client,
              debriefQuery(api, orgId, b, { countProjected: 'true' }),
            )
          : new QueryObserver(client, pipelineQuery(api, orgId));
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      expect(reads).toHaveLength(1);
      saved.resolve(
        Response.json(
          view === 'policy' || view === 'debrief'
            ? { policy }
            : { sections: [] },
        ),
      );
      await pending;
      expect(reads[0]?.signal.aborted).toBe(true);
      expect(reads).toHaveLength(2);
      expect(reads[1]?.url).toBe(reads[0]?.url);
      expect(observer.getCurrentResult().data).toEqual(
        view === 'policy' ? policy : result,
      );
    } finally {
      held.resolve(Response.json({}));
      unsubscribe();
      client.clear();
    }
  },
);

const pipelineReader = ['rosters:read', 'auditions:read'];
const capabilities = ['admin:write', ...pipelineReader];

test('a late 404 evicts an inactive organization’s unverified permissions without fetching as the current viewer', async () => {
  const client = new QueryClient();
  const membership = orgQueryKey(orgId, 'membership');
  const pipeline = orgQueryKey(orgId, 'reports', 'pipeline');
  const current = orgQueryKey(b, 'membership');
  client.setQueryData(membership, { org: { id: orgId }, capabilities });
  client.setQueryData(pipeline, { sections: [] });
  client.setQueryData(current, { org: { id: b }, capabilities });
  const requests: string[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      requests.push(request.method);
      return Promise.resolve(Response.json({}, { status: 404 }));
    },
  });
  try {
    await expect(saveAndLeave(client, api, 'install')).rejects.toMatchObject({
      status: 404,
    });
    expect(requests).toEqual(['POST']);
    expect(client.getQueryData(membership)).toBeUndefined();
    expect(client.getQueryData(pipeline)).toBeUndefined();
    expect(client.getQueryData(current)).toEqual({
      org: { id: b },
      capabilities,
    });
  } finally {
    client.clear();
  }
});

for (const action of ['policy', 'install', 'reorder'] as const) {
  test.each([
    {
      reason: 'forbidden write',
      status: 403,
      check: 200,
      grants: pipelineReader,
      keep: false,
    },
    { reason: 'lost login', status: 404, check: 404, grants: [], keep: false },
    {
      reason: 'unavailable membership',
      status: 404,
      check: 503,
      grants: [],
      keep: false,
    },
    {
      reason: 'revoked role',
      status: 404,
      check: 200,
      grants: [],
      keep: false,
    },
    {
      reason: 'read-only pipeline',
      status: 404,
      check: 200,
      grants: pipelineReader,
      keep: action !== 'policy',
    },
    {
      reason: 'missing target',
      status: 404,
      check: 200,
      grants: capabilities,
      keep: true,
    },
  ])(
    action + ' rechecks access on HTTP $status after unmount ($reason)',
    async ({ status, check, grants, keep }) => {
      const client = new QueryClient();
      const keys =
        action === 'policy'
          ? [
              orgQueryKey(orgId, 'ensembles'),
              orgQueryKey(orgId, 'attendance-policy', a),
            ]
          : [orgQueryKey(orgId, 'reports', 'pipeline')];
      const other =
        action === 'policy'
          ? orgQueryKey(b, 'attendance-policy', a)
          : orgQueryKey(b, 'reports', 'pipeline');
      const access = orgQueryKey(orgId, 'membership');
      client.setQueryData(access, { org: { id: orgId }, capabilities });
      for (const key of [...keys, other]) client.setQueryData(key, { id: a });
      const checks: string[] = [];
      const snapshots: unknown[] = [];
      const api = createApiClient({
        baseUrl,
        fetch: (request) => {
          if (request.method !== 'GET')
            return Promise.resolve(Response.json({}, { status }));
          checks.push(request.url);
          for (const key of [access, ...keys])
            snapshots.push(client.getQueryData(key));
          return Promise.resolve(
            Response.json(
              check === 200 ? { org: { id: orgId }, capabilities: grants } : {},
              { status: check },
            ),
          );
        },
      });
      const observer = new QueryObserver(client, membershipQuery(api, orgId));
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        await expect(saveAndLeave(client, api, action)).rejects.toMatchObject({
          status,
        });
        expect(checks).toEqual([baseUrl + '/api/v1/orgs/' + orgId + '/me']);
        if (status === 403)
          expect(snapshots.every((value) => value === undefined)).toBe(true);
        if (check === 200)
          expect(observer.getCurrentResult().data?.capabilities).toEqual(
            grants,
          );
        if (check === 404) expect(observer.getCurrentResult().data).toBeNull();
        if (check === 503)
          expect(observer.getCurrentResult().isError).toBe(true);
        for (const key of keys)
          expect(client.getQueryData(key)).toEqual(
            keep ? { id: a } : undefined,
          );
        expect(client.getQueryData(other)).toEqual({ id: a });
      } finally {
        unsubscribe();
        client.clear();
      }
    },
  );
}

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
  thresholdPreview: (client, api) =>
    new QueryObserver(
      client,
      stepPreviewQuery(
        api,
        orgId,
        a,
        { ensembleId: b, scope: 'production', windowDays: null },
        { thresholds: ['2', '3'] },
      ),
    ),
  versionPreview: (client, api) =>
    new QueryObserver(
      client,
      stepPreviewQuery(
        api,
        orgId,
        a,
        { ensembleId: b, scope: 'production', windowDays: null },
        { versionId: c },
      ),
    ),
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

test('scheduled saves refresh the active policy and all version pages after the editor unmounts', async () => {
  const client = new QueryClient();
  const saved = Promise.withResolvers<Response>();
  const held = Promise.withResolvers<Response>();
  const reads: Request[] = [];
  const writes: Request[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      if (request.method !== 'GET') {
        writes.push(request);
        return saved.promise;
      }
      reads.push(request);
      if (reads.length <= 2) return held.promise;
      const url = new URL(request.url);
      if (!url.pathname.endsWith('/versions'))
        return Promise.resolve(Response.json({ policy }));
      return Promise.resolve(
        url.searchParams.has('cursor')
          ? page([{ id: c, revision: 2 }])
          : page([{ id: b, revision: 1 }], 'next'),
      );
    },
  });
  const version = {
    ...policy,
    name: 'Synthetic scheduled edit',
    effectiveAt: '2031-06-18T22:30:00Z',
    adoptProductionIds: [b],
  };
  const write = new MutationObserver(
    client,
    policyMutation(api, orgId, a, client),
  );
  const pending = write.mutate(version);
  write.reset();
  const active = new QueryObserver(client, policyQuery(api, orgId, a));
  const history = new QueryObserver(client, versionsQuery(api, orgId, a));
  const stopActive = active.subscribe(() => undefined);
  const stopHistory = history.subscribe(() => undefined);
  try {
    expect(reads).toHaveLength(2);
    saved.resolve(Response.json({ ladderId: a, changed: true }));
    await pending;
    expect(writes).toHaveLength(1);
    expect(writes[0]?.method).toBe('POST');
    expect(writes[0]?.url).toBe(
      baseUrl +
        '/api/v1/orgs/' +
        orgId +
        '/ensembles/' +
        a +
        '/attendance-policy/versions',
    );
    expect(await writes[0]?.json()).toEqual(version);
    expect(reads.slice(0, 2).every((request) => request.signal.aborted)).toBe(
      true,
    );
    expect(active.getCurrentResult().data).toEqual(policy);
    expect(history.getCurrentResult().data?.map((row) => row.id)).toEqual([
      c,
      b,
    ]);
  } finally {
    held.resolve(Response.json({}));
    stopActive();
    stopHistory();
    client.clear();
  }
});

test.each([
  { options: { adoptProductionIds: [] }, method: 'PUT' },
  { options: { adoptProductionIds: [b] }, method: 'POST' },
  { options: { effectiveAt: '2031-06-18T22:30:00Z' }, method: 'POST' },
])(
  'an editor save with $options uses $method and its strict input',
  async ({ options, method }) => {
    const client = new QueryClient();
    const writes: Request[] = [];
    const api = createApiClient({
      baseUrl,
      fetch: (request) => {
        writes.push(request);
        return Promise.resolve(
          Response.json(
            method === 'PUT' ? { policy } : { ladderId: a, changed: true },
          ),
        );
      },
    });
    const editor = new MutationObserver(
      client,
      policyMutation(api, orgId, a, client),
    );
    const input = { ...policy, ...options };
    await editor.mutate(input);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.method).toBe(method);
    expect(writes[0]?.url.endsWith('/versions')).toBe(method === 'POST');
    expect(await writes[0]?.json()).toEqual(method === 'PUT' ? policy : input);
    client.clear();
  },
);
