import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { useAsOfClock } from '../time-travel/hooks.ts';
import { useApi } from '../app/context.ts';
import { SignOut } from '../auth/SignOut.tsx';
import { messages as auth } from '../auth/messages.ts';
import { Button } from '../components/ui/button.tsx';
import { formatInstant } from '../format/index.ts';
import { orgsQuery } from '../org/queries.ts';
import { useOrg } from '../org/index.ts';
import { Brand, OrgLabel } from '../shell/Brand.tsx';
import { messages } from '../shell/messages.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { Standalone } from './RootLayout.tsx';

function AccountActions() {
  return (
    <>
      <Button asChild variant="link">
        <Link to="/account/passkeys">
          <FormattedMessage {...auth.passkeys} />
        </Link>
      </Button>
      <SignOut />
    </>
  );
}

export function NoOrganizations() {
  return (
    <div className="mt-10 space-y-6">
      <Brand />
      <PageHeading title={messages.empty} />
      <p className="text-muted">
        <FormattedMessage {...messages.emptyHint} />
      </p>
      <AccountActions />
    </div>
  );
}

export function OrgPicker() {
  const { data: orgs } = useQuery({
    ...orgsQuery(useApi()),
    throwOnError: true,
  });
  if (!orgs) return null;
  if (!orgs.length) return <NoOrganizations />;
  return (
    <div className="mt-10 space-y-6">
      <Brand />
      <PageHeading />
      <ul className="divide-y divide-line/25 rounded-lg border border-line/40">
        {orgs.map((org) => (
          <li key={org.id}>
            <Link
              to="/o/$orgSlug"
              params={{ orgSlug: org.slug }}
              className="flex min-h-(--tactus-min-target) flex-wrap items-center gap-3 rounded-lg p-4 wrap-anywhere hover:bg-surface hover:text-accent"
            >
              <OrgLabel org={org} />
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className="ms-auto size-5 text-accent rtl:rotate-180"
              >
                <path
                  d="m7 4 6 6-6 6"
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="2"
                />
              </svg>
            </Link>
          </li>
        ))}
      </ul>
      <AccountActions />
    </div>
  );
}

export function OrgNotFound() {
  return (
    <Standalone>
      <div className="mt-10 space-y-6">
        <Brand />
        <PageHeading title={messages.missing} />
        <Button asChild variant="link">
          <Link to="/">
            <FormattedMessage {...messages.home} />
          </Link>
        </Button>
      </div>
    </Standalone>
  );
}

export function OutsideAccessPage() {
  const { orgSlug } = useParams({ strict: false });
  return (
    <Standalone>
      <PageHeading title={messages.denied} />
      <Button asChild variant="link" className="mt-4">
        {orgSlug ? (
          <Link to="/o/$orgSlug" params={{ orgSlug }}>
            <FormattedMessage {...messages.back} />
          </Link>
        ) : (
          <Link to="/">
            <FormattedMessage {...messages.home} />
          </Link>
        )}
      </Button>
    </Standalone>
  );
}

export function ForbiddenPage() {
  const org = useOrg();
  return (
    <>
      <PageHeading title={messages.denied} org={org.name} />
      <Button asChild variant="link" className="mt-4">
        <Link to="/o/$orgSlug" params={{ orgSlug: org.slug }}>
          <FormattedMessage {...messages.back} />
        </Link>
      </Button>
    </>
  );
}

const dateMessage: MessageDescriptor = messages.date;
export function Overview() {
  const org = useOrg();
  const intl = useIntl();
  const date = formatInstant(useAsOfClock().now(), {
    locale: intl.locale,
    timeZone: org.timeZone,
    style: 'date',
  });
  return (
    <div className="max-w-2xl">
      <p className="mb-2 text-sm font-medium text-muted">
        <FormattedMessage {...dateMessage} values={{ date }} />
      </p>
      <PageHeading org={org.name} />
      <div className="mt-6 flex items-start gap-3 rounded-lg bg-surface p-5">
        <svg
          className="mt-0.5 size-6 shrink-0 text-accent"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v6m0-10v2" />
        </svg>
        <p>
          <FormattedMessage
            {...(org.status === 'evaluation'
              ? messages.evaluating
              : messages.active)}
          />
        </p>
      </div>
    </div>
  );
}
