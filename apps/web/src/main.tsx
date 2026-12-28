// The composition root: the only place the clock, query client, API client, and router are created.
import { createApiClient } from '@tactus/api-client';
import { SystemClock } from '@tactus/clock';
import { QueryClient } from '@tanstack/react-query';
import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import pseudoMessages from 'virtual:tactus-pseudo-messages';
import { createSignInState, watchSession } from './auth/session.ts';
import { safeNext } from './auth/input.ts';
import { AppProviders } from './app/AppProviders.tsx';
import {
  requestedLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
} from './i18n/locale.ts';
import { englishMessages } from './i18n/messages.ts';
import { PSEUDO_LOCALE } from './i18n/pseudo.ts';
import { routeTree } from './router.tsx';
import { ErrorPage } from './routes/ErrorPage.tsx';
import './styles.css';

const supported: string[] = [
  ...SUPPORTED_LOCALES,
  ...(pseudoMessages === null ? [] : [PSEUDO_LOCALE]),
];
const locale =
  requestedLocale(window.location.search, supported) ??
  resolveLocale({ browser: navigator.languages, supported });

const context = {
  api: createApiClient({ baseUrl: window.location.origin }),
  queryClient: new QueryClient(),
  signIn: createSignInState(),
};
const router = createRouter({
  context,
  routeTree,
  defaultErrorComponent: ErrorPage,
});

watchSession(context, () => {
  const { pathname, searchStr } = router.state.location;
  if (pathname !== '/sign-in' && pathname !== '/sign-in/code') {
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

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');

createRoot(root).render(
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
