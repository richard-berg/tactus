import {
  createRootRouteWithContext,
  createRoute,
  redirect,
} from '@tanstack/react-router';
import { SignIn } from './auth/SignIn.tsx';
import { requireSession, type RouterContext } from './auth/session.ts';
import { HomePage } from './routes/HomePage.tsx';
import { NotFoundPage } from './routes/NotFoundPage.tsx';
import { RootLayout } from './routes/RootLayout.tsx';

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
});

function validateSearch(search: Record<string, unknown>): { next?: string } {
  return typeof search['next'] === 'string' ? { next: search['next'] } : {};
}

const emailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch,
  beforeLoad: ({ context }) => {
    context.signIn.setAddress(undefined);
  },
  component: () => <SignIn />,
});

const codeRoute = createRoute({
  getParentRoute: () => rootRoute,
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

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: requireSession,
  component: HomePage,
});

const missingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  beforeLoad: requireSession,
  component: NotFoundPage,
});

export const routeTree = rootRoute.addChildren([
  emailRoute,
  codeRoute,
  homeRoute,
  missingRoute,
]);
