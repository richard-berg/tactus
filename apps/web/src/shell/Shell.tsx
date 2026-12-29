import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Outlet,
  useMatches,
  useParams,
  useRouteContext,
} from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useState, useContext } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../auth/session.ts';
import { I18nProvider } from '../i18n/I18nProvider.tsx';
import { resolveLocale, SUPPORTED_LOCALES } from '../i18n/locale.ts';
import { PSEUDO_LOCALE } from '../i18n/pseudo.ts';
import { allows } from '../org/access.ts';
import {
  OrgContext,
  useOrgCapabilities,
  useOrg,
  useOrgMembership,
} from '../org/index.ts';
import {
  isForbidden,
  MembershipUnavailable,
  membershipQuery,
  orgsQuery,
  type OrgSummary,
} from '../org/queries.ts';
import { rememberOrg } from '../org/storage.ts';
import { ErrorPage } from '../routes/ErrorPage.tsx';
import {
  ForbiddenPage,
  OrgNotFound,
  OutsideAccessPage,
} from '../routes/Organizations.tsx';
import { SkipLink } from '../routes/RootLayout.tsx';
import { useSelection } from '../time-travel/hooks.ts';
import { messages as travel } from '../time-travel/messages.ts';
import { UnconfirmedTimeTravel } from '../time-travel/middleware.ts';
import {
  TimeTravelAnnouncement,
  TimeTravelError,
} from '../time-travel/TimeTravelBanner.tsx';
import { shellBanners } from './banners.ts';
import { Header } from './Header.tsx';
import { messages } from './messages.ts';
import { Navigation } from './Navigation.tsx';

export function PageError({
  error,
  reloadOnExit = true,
}: {
  error: unknown;
  reloadOnExit?: boolean;
}) {
  const org = useContext(OrgContext);
  if (
    error instanceof UnconfirmedTimeTravel ||
    error instanceof MembershipUnavailable
  )
    return (
      <TimeTravelError
        orgId={error.orgId}
        mismatch={error instanceof UnconfirmedTimeTravel}
        reloadOnExit={reloadOnExit}
      />
    );
  if (!isForbidden(error)) return <ErrorPage />;
  return org ? <ForbiddenPage /> : <OutsideAccessPage />;
}

// Read the guard's result without starting a competing access query. The
// pending view has no membership or capabilities and renders no tenant data.
export function PendingOrg() {
  const { orgSlug } = useParams({ strict: false });
  const session = useSession();
  const { data, isFetching, error } = useQuery({
    ...orgsQuery(useApi()),
    enabled: false,
  });
  if (!session || !orgSlug || isFetching || error) return null;
  const org = data?.find((item) => item.slug === orgSlug);
  return org ? <ApplyingTime orgId={org.id} /> : null;
}

function ApplyingTime({ orgId }: { orgId: string }) {
  const intl = useIntl();
  const { state, asOf } = useSelection(orgId);
  if (!asOf) return null;
  return (
    <div
      role="region"
      aria-label={intl.formatMessage(messages.notices)}
      className="flex items-center justify-between gap-3 bg-surface p-4"
    >
      <FormattedMessage {...travel.applying} />
      <Button
        size="sm"
        onClick={() => {
          state.clear(orgId);
        }}
      >
        <FormattedMessage {...travel.exit} />
      </Button>
    </div>
  );
}

export function OrgLayout() {
  const { membership } = useRouteContext({
    from: '/signedIn/o/$orgSlug',
  });
  return <OrgView key={membership.org.id} orgId={membership.org.id} />;
}

function OrgView({ orgId }: { orgId: string }) {
  const selection = useSelection(orgId);
  const [initialVersion] = useState(selection.version);
  // Keep one live region mounted while replacing the org's query observers.
  return (
    <>
      <TimeTravelAnnouncement
        initialVersion={initialVersion}
        selection={selection}
      />
      <Membership key={selection.version} orgId={orgId} />
    </>
  );
}

function Membership({ orgId }: { orgId: string }) {
  const api = useApi();
  const intl = useIntl();
  const session = useSession();
  const { data: orgs, error: orgsError } = useQuery({
    ...orgsQuery(api),
    enabled: Boolean(session),
  });
  const { data, error } = useQuery({
    ...membershipQuery(api, orgId),
    enabled: Boolean(session),
  });
  if (data === null || (orgs && !orgs.some((org) => org.id === orgId)))
    return <OrgNotFound />;
  // A mounted OrgView refetches when the selection clears. A guard error
  // instead needs to restart navigation because no such observer exists yet.
  if (orgsError || error)
    return <PageError error={orgsError ?? error} reloadOnExit={false} />;
  if (!session || !orgs) return null;
  if (!data) return <ApplyingTime orgId={orgId} />;
  const locale =
    intl.locale === PSEUDO_LOCALE
      ? intl.locale
      : resolveLocale({
          person: session.person.locale,
          org: data.org.locale,
          browser: navigator.languages,
          supported: SUPPORTED_LOCALES,
        });
  return (
    <I18nProvider locale={locale} messages={intl.messages}>
      <OrgContext
        key={data.org.id}
        value={{ membership: data, capabilities: new Set(data.capabilities) }}
      >
        <Shell orgs={orgs} email={session.person.email} slug={data.org.slug} />
      </OrgContext>
    </I18nProvider>
  );
}

function Notices() {
  const intl = useIntl();
  if (!shellBanners.length) return null;
  return (
    <div
      role="region"
      aria-label={intl.formatMessage(messages.notices)}
      className="empty:hidden"
    >
      {shellBanners
        .toSorted((a, b) => a.order - b.order)
        .map(({ id, Component }) => (
          <Component key={id} />
        ))}
    </div>
  );
}

export function Shell({
  orgs,
  email,
  slug,
}: {
  orgs: readonly OrgSummary[];
  email: string;
  slug: string;
}) {
  // Key by the committed match. The URL changes before the old page unmounts.
  const match = useMatches({ select: (matches) => matches.at(-1) });
  const active = match?.context;
  const capabilities = useOrgCapabilities();
  const { productionAttendance } = useOrgMembership();
  const allowed =
    !(active && 'requiredCapability' in active) ||
    allows(
      active.requiredCapability,
      (c) => capabilities.has(c),
      productionAttendance,
    );
  useEffect(() => {
    rememberOrg(slug);
  }, [slug]);
  return (
    <div className="flex min-h-dvh flex-col wrap-anywhere">
      <SkipLink />
      <Header orgs={orgs} email={email} />
      <Notices />
      <div className="grow lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
        <Navigation />
        <main id="main" tabIndex={-1} className="px-4 py-8 lg:p-12">
          {allowed ? <PageContent key={match?.id} /> : <ForbiddenPage />}
        </main>
      </div>
    </div>
  );
}

// Handle background refusals as well as initial queries. Only the current
// page's active queries can replace it. A late response from a previous org
// must not affect the new one.
function PageContent() {
  const cache = useQueryClient().getQueryCache();
  const { id } = useOrg();
  const [denied, setDenied] = useState(false);
  useLayoutEffect(
    () =>
      cache.subscribe((event) => {
        if (
          event.type !== 'updated' ||
          event.action.type !== 'error' ||
          !isForbidden(event.action.error)
        )
          return;
        const queryKey: unknown = event.query.queryKey;
        if (
          event.query.isActive() &&
          Array.isArray(queryKey) &&
          (queryKey[0] !== 'org' || queryKey[1] === id)
        )
          setDenied(true);
      }),
    [cache, id],
  );
  return denied ? <ForbiddenPage /> : <Outlet />;
}
