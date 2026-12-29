import {
  focusManager,
  queryOptions,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';
import { useApi } from '../app/context.ts';
import type { ApiClient } from '../app/health.ts';
import { refreshOrgAccess } from '../org/queries.ts';
import { rememberOrg } from '../org/storage.ts';
import type { TimeTravelState } from '../time-travel/state.ts';
import { safeNext } from './input.ts';

export class SessionChanged extends Error {
  constructor() {
    super('The signed-in session changed');
  }
}

export function sessionQuery(api: ApiClient) {
  return queryOptions({
    queryKey: ['session'],
    queryFn: async ({ signal, client, queryKey }) => {
      const { data, response } = await api.GET('/api/v1/session', { signal });
      if (response.status === 401) return null;
      if (!data) throw new Error('Could not load the session');
      // Never publish another viewer's successful probe into the old viewer's cache.
      const previous = client.getQueryData<typeof data>(queryKey);
      if (
        previous &&
        (previous.session.id !== data.session.id ||
          previous.person.id !== data.person.id)
      ) {
        throw new SessionChanged();
      }
      return data;
    },
    retry: false,
    networkMode: 'always',
  });
}

// Only the route guard and focus check initiate probes. Readers subscribe
// without refetching, including while sign-out tears down a protected page.
export function useSession() {
  return useQuery({
    ...sessionQuery(useApi()),
    enabled: false,
  }).data;
}

// Private to this router. History state survives reloads, so it must never contain the address.
export function createSignInState() {
  let email: string | undefined;
  return {
    setAddress(value: string | undefined) {
      email = value;
    },
    address() {
      return email;
    },
  };
}

interface SessionContext {
  api: ApiClient;
  queryClient: QueryClient;
  signIn: ReturnType<typeof createSignInState>;
}

export interface RouterContext extends SessionContext {
  timeTravel: TimeTravelState;
}

export async function requireSession({
  context,
  location,
}: {
  context: RouterContext;
  location: { pathname: string; searchStr: string };
}) {
  const session = await context.queryClient.query(sessionQuery(context.api));
  if (!session) {
    context.queryClient.clear();
    return redirect({
      to: '/sign-in',
      search: { next: safeNext(location.pathname + location.searchStr) },
      replace: true,
    });
  }
}

// Confirm the cookie still belongs to this viewer before any org query can
// refresh on focus. Otherwise the new membership could arrive before the
// session probe and be displayed next to data belonging to the old account.
export function createViewerCheck(
  { api, queryClient }: SessionContext,
  onFocus: () => void,
) {
  let latest = 0;
  return async () => {
    const current = ++latest;
    const options = sessionQuery(api);
    const cache = queryClient.getQueryCache();
    const session = cache.find(options);
    if (session?.state.data) {
      try {
        // A previous request may have been sent with a different cookie.
        // Replace it even when a guard is waiting for that same query.
        // TanStack forwards earlier waiters to the replacement promise.
        const viewer =
          session.state.fetchStatus === 'idle'
            ? await queryClient.query(options)
            : await session.fetch(undefined, { cancelRefetch: true });
        if (!viewer || current !== latest || cache.find(options) !== session)
          return;
      } catch {
        // A changed session or a 401 is handled centrally. On network failure
        // wait for the next probe before refreshing protected data.
        return;
      }
      // The tab may have been hidden again while the probe was pending.
      if (focusManager.isFocused()) void refreshOrgAccess(queryClient);
    }
    onFocus();
  };
}

export function watchSession(
  { api, queryClient }: SessionContext,
  onExpired: () => void,
) {
  api.use({
    onResponse({ request, response, schemaPath }) {
      if (request.signal.aborted || response.status !== 401) return;
      // Let the route guard handle its own initial probe without cancelling that same query.
      if (
        schemaPath === '/api/v1/session' &&
        request.method === 'GET' &&
        !queryClient.getQueryData(sessionQuery(api).queryKey)
      )
        return;
      rememberOrg(null);
      queryClient.clear();
      onExpired();
    },
  });
}
