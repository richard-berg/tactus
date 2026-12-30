import {
  Outlet,
  lazyRouteComponent,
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
import { ImportIndex } from './features/import/Frame.tsx';
import { Sources } from './features/import/Sources.tsx';
import { History } from './features/import/History.tsx';
import { RunPage } from './features/import/RunPage.tsx';
import { m as imports } from './features/import/messages.ts';
import { attendanceReportAccess, pipelineAccess } from './org/access.ts';
import { reports, policy } from './reports/messages.ts';
import { AttendancePolicyPage } from './routes/AttendancePolicyPage.tsx';
import { Debrief } from './routes/Debrief.tsx';
import { PreRehearsal } from './routes/PreRehearsal.tsx';
import { Pipeline } from './routes/Pipeline.tsx';
import { Schedule } from './routes/Schedule.tsx';
import { RosterPage } from './routes/RosterPage.tsx';
import { AttendancePage } from './routes/AttendancePage.tsx';
import { rosters } from './rosters/messages.ts';
import { requireProductionCapability } from './schedule/ProductionAccess.tsx';
import { ProductionPage } from './routes/ProductionPage.tsx';
import { EventPage } from './routes/EventPage.tsx';
import { schedule } from './schedule/messages.ts';
import { allowlist, outbox } from './evaluation/messages.ts';
import { outboxSearch } from './evaluation/queries.ts';
import { Allowlist } from './routes/Allowlist.tsx';
import { CapturedMessage, Outbox } from './routes/Outbox.tsx';
import { People } from './routes/People.tsx';
import { PersonPage } from './routes/PersonPage.tsx';
import { people } from './people/messages.ts';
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
import { OrgLayout, PendingOrg } from './shell/Shell.tsx';
import { messages } from './shell/messages.ts';
import { PageHeading } from './shell/PageHeading.tsx';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useApi } from './app/context.ts';
import { healthQuery } from './app/health.ts';
import { CommandButton } from './time-travel/CommandButton.tsx';
import { ProblemNotice } from './components/ProblemNotice.tsx';
import { FormattedMessage } from 'react-intl';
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

// The first pending match owns the fallback. A fresh visit can still
// have the signed-in parent pending while the organization guard runs.
const pendingOrg = {
  pendingComponent: PendingOrg,
  pendingMs: 0,
  pendingMinMs: 0,
};

const signedIn = createRoute({
  getParentRoute: () => rootRoute,
  id: 'signedIn',
  beforeLoad: requireSession,
  ...pendingOrg,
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
  ...pendingOrg,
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

const peopleRoute = createRoute({
  getParentRoute: () => pages,
  path: 'people',
  beforeLoad: requireCapability('people:read'),
  component: People,
  staticData: { title: people.title },
});

const personRoute = createRoute({
  getParentRoute: () => pages,
  path: 'people/$orgPersonId',
  beforeLoad: requireCapability('people:read'),
  component: PersonPage,
  staticData: { title: people.profile },
});

const scheduleRoute = createRoute({
  getParentRoute: () => pages,
  path: 'schedule',
  validateSearch: (search: Record<string, unknown>): { seasonId?: string } =>
    typeof search['seasonId'] === 'string'
      ? { seasonId: search['seasonId'] }
      : {},
  beforeLoad: requireCapability('schedule:read'),
  component: Schedule,
  staticData: { title: schedule.title },
});

const productionRoute = createRoute({
  getParentRoute: () => pages,
  path: 'productions/$productionId',
  component: requireProductionCapability('schedule:read', ProductionPage),
  staticData: { title: schedule.production },
});

const rosterRoute = createRoute({
  getParentRoute: () => pages,
  path: 'productions/$productionId/roster',
  component: requireProductionCapability('rosters:read', RosterPage),
  staticData: { title: rosters.roster },
});
const attendanceRoute = createRoute({
  getParentRoute: () => pages,
  path: 'productions/$productionId/attendance',
  component: requireProductionCapability('attendance:read', AttendancePage),
  staticData: { title: rosters.attendance },
});

const eventRoute = createRoute({
  getParentRoute: () => pages,
  path: 'events/$eventId',
  // EventPage gates rendering on the event-specific server check.
  // Assigned production managers may lack organization-wide schedule access.
  component: EventPage,
  staticData: { title: schedule.event },
});

const importRoute = createRoute({
  getParentRoute: () => pages,
  path: 'admin/import',
  beforeLoad: requireCapability('admin:write'),
});
const importIndex = createRoute({
  getParentRoute: () => importRoute,
  path: '/',
  component: ImportIndex,
  staticData: { title: imports.title },
});
const importSources = createRoute({
  getParentRoute: () => importRoute,
  path: 'sources',
  component: Sources,
  staticData: { title: imports.sources },
});
const importHistory = createRoute({
  getParentRoute: () => importRoute,
  path: 'history',
  component: History,
  staticData: { title: imports.history },
});
const importRun = createRoute({
  getParentRoute: () => importRoute,
  path: 'runs/$runId',
  component: RunPage,
  staticData: { title: imports.run },
});
const importReview = createRoute({
  getParentRoute: () => importRoute,
  path: 'runs/$runId/review',
  component: () => <RunPage review />,
  staticData: { title: imports.reviewTitle },
});
const outboxRoute = createRoute({
  getParentRoute: () => pages,
  path: 'admin/evaluation/outbox',
  validateSearch: outboxSearch,
  beforeLoad: requireCapability('admin:read'),
  component: Outbox,
  staticData: { title: outbox.title },
});
const capturedMessageRoute = createRoute({
  getParentRoute: () => pages,
  path: 'admin/evaluation/outbox/$capturedMailId',
  beforeLoad: requireCapability('admin:read'),
  component: CapturedMessage,
  staticData: { title: outbox.message },
});
const allowlistRoute = createRoute({
  getParentRoute: () => pages,
  path: 'admin/evaluation/allowlist',
  beforeLoad: requireCapability('admin:read'),
  component: Allowlist,
  staticData: { title: allowlist.title },
});

function reportEvent(search: Record<string, unknown>): { event?: string } {
  return typeof search['event'] === 'string' ? { event: search['event'] } : {};
}

const debriefRoute = createRoute({
  getParentRoute: () => pages,
  path: 'reports/debrief',
  validateSearch: reportEvent,
  beforeLoad: requireCapability(attendanceReportAccess),
  component: Debrief,
  staticData: { title: reports.debrief },
});
const preRehearsalRoute = createRoute({
  getParentRoute: () => pages,
  path: 'reports/pre-rehearsal',
  validateSearch: reportEvent,
  beforeLoad: requireCapability(attendanceReportAccess),
  component: PreRehearsal,
  staticData: { title: reports.preTitle },
});
const pipelineRoute = createRoute({
  getParentRoute: () => pages,
  path: 'reports/pipeline',
  beforeLoad: requireCapability(pipelineAccess),
  component: Pipeline,
  staticData: { title: reports.pipelineTitle },
});
const policyRoute = createRoute({
  getParentRoute: () => pages,
  path: 'settings/attendance-policy',
  beforeLoad: requireCapability('admin:write'),
  component: AttendancePolicyPage,
  staticData: { title: policy.title },
});

const importEditor = createRoute({
  getParentRoute: () => importRoute,
  path: 'runs/$runId/review/$screen',
  component: lazyRouteComponent(
    () => import('./features/import/review/ReviewPage.tsx'),
    'ReviewPage',
  ),
  staticData: { title: imports.reviewTitle },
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
          const api = useApi();
          useQuery(healthQuery(api));
          const org = useOrg();
          const probe = useMutation({
            mutationFn: () =>
              api.POST('/api/v1/orgs/{orgId}/mail-allowlist', {
                params: { path: { orgId: org.id } },
                body: { address: 'probe@example.test' },
              }),
          });
          return (
            <>
              <PageHeading org={org.name} />
              <CommandButton
                onClick={() => {
                  probe.mutate();
                }}
              >
                <FormattedMessage {...messages.admin} />
              </CommandButton>
              {probe.data?.error && (
                <ProblemNotice problem={probe.data.error} />
              )}
            </>
          );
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
    orgRoute.addChildren([
      pages.addChildren([
        overviewRoute,
        peopleRoute,
        personRoute,
        scheduleRoute,
        productionRoute,
        rosterRoute,
        attendanceRoute,
        eventRoute,
        importRoute.addChildren([
          importIndex,
          importSources,
          importHistory,
          importRun,
          importReview,
          importEditor,
        ]),
        outboxRoute,
        capturedMessageRoute,
        allowlistRoute,
        debriefRoute,
        preRehearsalRoute,
        pipelineRoute,
        policyRoute,
        ...guardRoutes,
      ]),
    ]),
  ]),
]);
