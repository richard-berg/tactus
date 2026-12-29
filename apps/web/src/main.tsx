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
import {
  requestedLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
} from './i18n/locale.ts';
import { englishMessages } from './i18n/messages.ts';
import { PSEUDO_LOCALE } from './i18n/pseudo.ts';
import { PageError } from './shell/Shell.tsx';
import { routeTree } from './router.tsx';
import './styles.css';

const supported: string[] = [
  ...SUPPORTED_LOCALES,
  ...(pseudoMessages === null ? [] : [PSEUDO_LOCALE]),
];
const locale =
  requestedLocale(window.location.search, supported) ??
  resolveLocale({ browser: navigator.languages, supported });

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');
const app = createRoot(root);

const context = {
  api: createApiClient({ baseUrl: window.location.origin }),
  queryClient: new QueryClient({
    queryCache: new QueryCache({
      onError(error) {
        if (error instanceof SessionChanged) reloadViewer();
      },
    }),
  }),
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
    <AppProviders
      clock={new SystemClock()}
      api={context.api}
      queryClient={context.queryClient}
      locale={locale}
      messages={
        locale === PSEUDO_LOCALE && pseudoMessages !== null
          ? pseudoMessages
          : englishMessages
      }
    >
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>,
);
