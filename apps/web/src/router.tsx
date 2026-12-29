import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  redirect,
} from '@tanstack/react-router';
import pseudoMessages from 'virtual:tactus-pseudo-messages';
import { Passkeys } from './auth/Passkeys.tsx';
import { messages as authMessages } from './auth/messages.ts';
import { SignIn } from './auth/SignIn.tsx';
import {
  requireSession,
  useSession,
  type RouterContext,
} from './auth/session.ts';
import { HomePage } from './routes/HomePage.tsx';
import { NotFoundPage } from './routes/NotFoundPage.tsx';
import { Standalone } from './routes/RootLayout.tsx';
import { chooseOrg, requireOrg, requireCapability } from './org/guards.ts';
import { orgsQuery } from './org/queries.ts';
import {
  NoOrganizations,
  OrgPicker,
  Overview,
  OrgNotFound,
  ForbiddenPage,
} from './routes/Organizations.tsx';
import { OrgLayout } from './shell/Shell.tsx';
import { messages } from './shell/messages.ts';
import { PageHeading } from './shell/PageHeading.tsx';
import { useQuery } from '@tanstack/react-query';
import { useApi } from './app/context.ts';
import { healthQuery } from './app/health.ts';
import { useOrg } from './org/index.ts';

const rootRoute = createRootRouteWithContext<RouterContext>()({});
const publicRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'public',
  component: Standalone,
});

function validateSearch(search: Record<string, unknown>): { next?: string } {
  return typeof search['next'] === 'string' ? { next: search['next'] } : {};
}

const emailRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/sign-in',
  validateSearch,
  beforeLoad: ({ context }) => {
    context.signIn.setAddress(undefined);
  },
  component: () => <SignIn />,
});

const codeRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: '/sign-in/code',
  validateSearch,
  beforeLoad: ({ context, search }) => {
    const email = context.signIn.address();
    if (!email) return redirect({ to: '/sign-in', search, replace: true });
    return { email };
  },
  component: CodePage,
});

function CodePage() {
  const context = codeRoute.useRouteContext();
  return 'email' in context ? <SignIn email={context.email} /> : null;
}

const signedIn = createRoute({
  getParentRoute: () => rootRoute,
  id: 'signedIn',
  beforeLoad: requireSession,
  // Keep the viewer identity observed even on pages without an account menu.
  component: function SignedIn() {
    return useSession() ? <Outlet /> : null;
  },
});

const standalone = createRoute({
  getParentRoute: () => signedIn,
  id: 'standalone',
  component: Standalone,
});

const passkeysRoute = createRoute({
  getParentRoute: () => standalone,
  path: '/account/passkeys',
  component: Passkeys,
  staticData: { title: authMessages.passkeys },
});

const homeRoute = createRoute({
  getParentRoute: () => standalone,
  path: '/',
  beforeLoad: chooseOrg,
  component: NoOrganizations,
  staticData: { title: messages.empty },
});
const pickerRoute = createRoute({
  getParentRoute: () => standalone,
  path: '/orgs',
  component: OrgPicker,
  staticData: { title: messages.choose },
  beforeLoad: async ({ context }) => {
    await context.queryClient.query(orgsQuery(context.api));
  },
});
const missingRoute = createRoute({
  getParentRoute: () => standalone,
  path: '$',
  component: NotFoundPage,
});

const orgRoute = createRoute({
  getParentRoute: () => signedIn,
  path: '/o/$orgSlug',
  beforeLoad: requireOrg,
  component: OrgLayout,
  notFoundComponent: OrgNotFound,
});
const pages = createRoute({
  getParentRoute: () => orgRoute,
  id: 'pages',
  notFoundComponent: ({ data }: { data?: unknown }) =>
    data === 'forbidden' ? <ForbiddenPage /> : <NotFoundPage />,
});
const overviewRoute = createRoute({
  getParentRoute: () => pages,
  path: '/',
  component: Overview,
  staticData: { title: messages.overview },
});

// The separate Playwright bundle exercises guards and the original #70 health probe.
const e2e = pseudoMessages !== null;
const healthRoutes = e2e
  ? [
      createRoute({
        getParentRoute: () => standalone,
        path: '/test-health',
        component: HomePage,
      }),
    ]
  : [];
const guardRoutes = e2e
  ? [
      createRoute({
        getParentRoute: () => pages,
        path: 'test-admin',
        beforeLoad: requireCapability('admin:write'),
        staticData: { title: messages.admin },
        component: function AdminTest() {
          useQuery(healthQuery(useApi()));
          return <PageHeading org={useOrg().name} />;
        },
      }),
    ]
  : [];

export const routeTree = rootRoute.addChildren([
  publicRoute.addChildren([emailRoute, codeRoute]),
  signedIn.addChildren([
    standalone.addChildren([
      homeRoute,
      passkeysRoute,
      pickerRoute,
      missingRoute,
      ...healthRoutes,
    ]),
    orgRoute.addChildren([pages.addChildren([overviewRoute, ...guardRoutes])]),
  ]),
]);
