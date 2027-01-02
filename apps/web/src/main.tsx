import './validation.ts';
// The composition root: the only place the clock, query client, API client, and router are created.
import { createApiClient } from '@tactus/api-client';
import { SystemClock } from '@tactus/clock';
import { QueryClient, QueryCache, focusManager } from '@tanstack/react-query';
import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import pseudoMessages from 'virtual:tactus-pseudo-messages';
import {
  createViewerCheck,
  createSignInState,
  SessionChanged,
  watchSession,
} from './auth/session.ts';
import { safeNext } from './auth/input.ts';
import { AppProviders } from './app/AppProviders.tsx';
import { ErrorBoundary } from './app/ErrorBoundary.tsx';
import {
  requestedLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
} from './i18n/locale.ts';
import { englishMessages } from './i18n/messages.ts';
import { PSEUDO_LOCALE } from './i18n/pseudo.ts';
import { PageError } from './shell/Shell.tsx';
import { routeTree } from './router.tsx';
import { orgQueryKey } from './org/queries.ts';
import { createTimeTravelState } from './time-travel/state.ts';
import { timeTravelMiddleware } from './time-travel/middleware.ts';
import { TimeTravelContext } from './time-travel/hooks.ts';
import './styles.css';

// No SDK in a normal build, even when served on one of the hosted domains.
let reportError: ((error: unknown) => void) | undefined;
if (
  import.meta.env.PROD &&
  import.meta.env.VITE_TACTUS_BROWSER_SENTRY_ENABLED === 'true'
) {
  try {
    const sentry = await import('./sentry.ts');
    const options = sentry.browserSentryConfig(
      window.location.hostname,
      import.meta.env.VITE_TACTUS_RELEASE,
    );
    sentry.initBrowserSentry(options);
    if (options.enabled) reportError = sentry.captureBrowserError;
  } catch {
    // Failure to load optional reporting must not prevent the SPA from starting.
  }
}

const supported: string[] = [
  ...SUPPORTED_LOCALES,
  ...(pseudoMessages === null ? [] : [PSEUDO_LOCALE]),
];
const locale =
  requestedLocale(window.location.search, supported) ??
  resolveLocale({ browser: navigator.languages, supported });
const messages =
  locale === PSEUDO_LOCALE && pseudoMessages !== null
    ? pseudoMessages
    : englishMessages;

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');
// React also calls this for errors caught by the router's inner boundaries.
const app = createRoot(root, reportError ? { onCaughtError: reportError } : {});

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError(error) {
      if (error instanceof SessionChanged) {
        timeTravel.reset();
        reloadViewer();
      }
    },
  }),
});
// Only the Playwright build watches for synthetic credential canaries.
// Report one bit, never cache contents, including for short-lived entries.
if (pseudoMessages !== null) {
  let seen = false;
  const inspect = (key: unknown, state: unknown) => {
    if (JSON.stringify([key, state]).includes('SYNTHETIC-IMPORT-CREDENTIAL-'))
      seen = true;
  };
  queryClient.getQueryCache().subscribe(({ query }) => {
    inspect(query.queryKey, query.state);
  });
  queryClient.getMutationCache().subscribe((event) => {
    if (event.mutation)
      inspect(event.mutation.options.mutationKey, event.mutation.state);
  });
  Object.defineProperty(window, 'testImportCanarySeen', { get: () => seen });
}

function tabStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
const timeTravel = createTimeTravelState(tabStorage(), (orgId) => {
  const filter = { queryKey: orgQueryKey(orgId) };
  // Cancellation aborts synchronously. Evict before notifying React so the
  // next membership observer cannot attach to the previous selection.
  void queryClient.cancelQueries(filter);
  queryClient.removeQueries(filter);
});
const context = {
  api: createApiClient({ baseUrl: window.location.origin }),
  queryClient,
  timeTravel,
  signIn: createSignInState(),
};
const router = createRouter({
  context,
  routeTree,
  defaultErrorComponent: PageError,
  // Data lives in the query cache, which sign-out clears. Drop inactive route contexts.
  defaultGcTime: 0,
});

// Drop the previous route contexts and any pending requests before running
// the guards from scratch for the URL currently in the address bar.
function reloadViewer() {
  app.unmount();
  context.queryClient.clear();
  window.location.reload();
}

function isSignIn(pathname: string) {
  return pathname === '/sign-in' || pathname === '/sign-in/code';
}

watchSession(context, () => {
  const { pathname, searchStr } = router.state.location;
  if (!isSignIn(pathname)) {
    void router.navigate({
      to: '/sign-in',
      search: { next: safeNext(pathname + searchStr) },
      replace: true,
    });
  }
});

// Response middleware runs in reverse. Reject stale replies first, then
// forget selections before the 401 handler can abort its own request.
context.api.use({
  onResponse({ request, response, schemaPath }) {
    if (request.signal.aborted) return;
    if (
      response.status === 401 ||
      (response.ok &&
        (schemaPath === '/api/v1/auth/email-code/verify' ||
          schemaPath === '/api/v1/auth/passkey/verify' ||
          (schemaPath === '/api/v1/session' && request.method === 'DELETE')))
    )
      timeTravel.reset();
  },
});
context.api.use(timeTravelMiddleware(timeTravel));

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

focusManager.setEventListener((onFocus) => {
  const checkViewer = createViewerCheck(context, onFocus);
  // Moving between visible windows changes focus without a visibility event.
  function checkFocus() {
    if (document.visibilityState === 'hidden') {
      onFocus();
      return;
    }
    // During a protected navigation, guards may already hold results from
    // before the focus change. Initial queries have no mounted observers or
    // cached data yet, so refetching active queries cannot replace them.
    const { isLoading, location } = router.state;
    if (isLoading && !isSignIn(location.pathname)) reloadViewer();
    else void checkViewer();
  }
  window.addEventListener('visibilitychange', checkFocus);
  window.addEventListener('focus', checkFocus);
  return () => {
    window.removeEventListener('visibilitychange', checkFocus);
    window.removeEventListener('focus', checkFocus);
  };
});

app.render(
  <StrictMode>
    <ErrorBoundary locale={locale} messages={messages}>
      <AppProviders
        clock={new SystemClock()}
        api={context.api}
        queryClient={context.queryClient}
        locale={locale}
        messages={messages}
      >
        <TimeTravelContext value={timeTravel}>
          <RouterProvider router={router} />
        </TimeTravelContext>
      </AppProviders>
    </ErrorBoundary>
  </StrictMode>,
);
