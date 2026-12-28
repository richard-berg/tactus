import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';
import type { ApiClient } from '../app/health.ts';
import { safeNext } from './input.ts';

export function sessionQuery(api: ApiClient) {
  return queryOptions({
    queryKey: ['session'],
    queryFn: async ({ signal }) => {
      const { data, response } = await api.GET('/api/v1/session', { signal });
      if (response.status === 401) return null;
      if (!data) throw new Error('Could not load the session');
      return data;
    },
    retry: false,
    networkMode: 'always',
  });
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

export interface RouterContext {
  api: ApiClient;
  queryClient: QueryClient;
  signIn: ReturnType<typeof createSignInState>;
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

export function watchSession(
  { api, queryClient }: RouterContext,
  onExpired: () => void,
) {
  api.use({
    onResponse({ request, response, schemaPath }) {
      if (response.status !== 401) return;
      // Let the route guard handle its own initial probe without cancelling that same query.
      if (
        schemaPath === '/api/v1/session' &&
        request.method === 'GET' &&
        !queryClient.getQueryData(sessionQuery(api).queryKey)
      )
        return;
      queryClient.clear();
      onExpired();
    },
  });
}
