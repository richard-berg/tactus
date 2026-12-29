import { createApiClient } from '@tactus/api-client';
import { QueryClient } from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import {
  createSignInState,
  sessionQuery,
  watchSession,
  SessionChanged,
  createViewerCheck,
} from './session.ts';

function context() {
  const api = createApiClient({
    baseUrl: 'https://tactus.test',
    fetch: () => Promise.resolve(Response.json({}, { status: 401 })),
  });
  const queryClient = new QueryClient();
  const expired = vi.fn();
  watchSession({ api, queryClient, signIn: createSignInState() }, expired);
  return { api, queryClient, expired };
}

test('the initial session query returns null for signed-out visitors', async () => {
  const { api, queryClient, expired } = context();
  await expect(queryClient.query(sessionQuery(api))).resolves.toBeNull();
  expect(expired).not.toHaveBeenCalled();
});

test('a later 401 clears the entire cache before redirecting', async () => {
  const { api, queryClient, expired } = context();
  queryClient.setQueryData(['private'], 'canary');
  expired.mockImplementation(() => {
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });
  await api.GET('/api/v1/health');
  expect(expired).toHaveBeenCalledOnce();
});

test('addresses are per-router, never global', () => {
  const first = createSignInState();
  first.setAddress('operator@example.test');
  expect(createSignInState().address()).toBeUndefined();
  expect(first.address()).toBe('operator@example.test');
  first.setAddress(undefined);
  expect(first.address()).toBeUndefined();
});

const sessionInfo = {
  person: {
    id: '01920000-0000-7000-8000-000000000143',
    email: 'operator@example.test',
    displayName: 'Synthetic Operator',
    locale: null,
    timeZone: null,
  },
  session: {
    id: '01920000-0000-7000-8000-000000000144',
    expiresAt: '2027-01-01T00:00:00Z',
  },
};

test.each(['person', 'session'] as const)(
  'a changed %s ID cannot enter the previous viewer’s cache',
  async (field) => {
    const replacement = {
      ...sessionInfo,
      [field]: {
        ...sessionInfo[field],
        id: '01920000-0000-7000-8000-000000000145',
      },
    };
    const api = createApiClient({
      baseUrl: 'https://tactus.test',
      fetch: () => Promise.resolve(Response.json(replacement)),
    });
    const queryClient = new QueryClient();
    const options = sessionQuery(api);
    queryClient.setQueryData(options.queryKey, sessionInfo);
    await expect(queryClient.query(options)).rejects.toBeInstanceOf(
      SessionChanged,
    );
    expect(queryClient.getQueryData(options.queryKey)).toEqual(sessionInfo);
  },
);

test('focus refreshes protected queries only after the current viewer is confirmed', async () => {
  const probe = Promise.withResolvers<Response>();
  const api = createApiClient({
    baseUrl: 'https://tactus.test',
    fetch: () => probe.promise,
  });
  const queryClient = new QueryClient();
  queryClient.setQueryData(sessionQuery(api).queryKey, sessionInfo);
  const refresh = vi.fn();
  const checkViewer = createViewerCheck(
    { api, queryClient, signIn: createSignInState() },
    refresh,
  );
  const pending = checkViewer();
  expect(refresh).not.toHaveBeenCalled();
  probe.resolve(Response.json(sessionInfo));
  await pending;
  expect(refresh).toHaveBeenCalledOnce();
});

test('only the latest focus can trigger protected refreshes, including when a route guard was already waiting', async () => {
  const probes: PromiseWithResolvers<Response>[] = [];
  const api = createApiClient({
    baseUrl: 'https://tactus.test',
    fetch: () => {
      const probe = Promise.withResolvers<Response>();
      probes.push(probe);
      return probe.promise;
    },
  });
  const queryClient = new QueryClient();
  const options = sessionQuery(api);
  queryClient.setQueryData(options.queryKey, sessionInfo);
  const refresh = vi.fn();
  const checkViewer = createViewerCheck(
    { api, queryClient, signIn: createSignInState() },
    refresh,
  );
  const guard = queryClient.query(options);
  const first = checkViewer();
  const second = checkViewer();
  expect(probes).toHaveLength(3);
  const current = {
    ...sessionInfo,
    person: { ...sessionInfo.person, locale: 'en-GB' },
  };
  probes[2]?.resolve(Response.json(current));
  await Promise.all([first, second]);
  await expect(guard).resolves.toEqual(current);
  expect(refresh).toHaveBeenCalledOnce();
  probes[0]?.resolve(Response.json(sessionInfo));
  probes[1]?.resolve(Response.json(sessionInfo));
});

test('a signed-out focus does not initiate a session query', async () => {
  const { api, queryClient, expired } = context();
  const refresh = vi.fn();
  const checkViewer = createViewerCheck(
    { api, queryClient, signIn: createSignInState() },
    refresh,
  );
  await checkViewer();
  expect(expired).not.toHaveBeenCalled();
  expect(queryClient.getQueryCache().getAll()).toEqual([]);
  expect(refresh).toHaveBeenCalledOnce();
});
