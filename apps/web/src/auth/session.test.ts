import { createApiClient } from '@tactus/api-client';
import { QueryClient } from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import { createSignInState, sessionQuery, watchSession } from './session.ts';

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
