import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { formatInstant } from '../../format/index.ts';
import { useOrg } from '../../org/index.ts';
import { PageHeading } from '../../shell/PageHeading.tsx';
import { PageError } from '../../shell/Shell.tsx';
import type { Failure } from './commands.ts';
import { m } from './messages.ts';
import {
  isActive,
  profileQuery,
  requiresWipe,
  runsQuery,
  sourcesQuery,
  type RunSummary,
} from './queries.ts';

export function ImportIndex() {
  const api = useApi();
  const org = useOrg();
  const profile = useQuery(profileQuery(api, org.id));
  const sources = useQuery(sourcesQuery(api, org.id));
  const runs = useQuery(runsQuery(api, org.id));
  const error = profile.error ?? sources.error ?? runs.error;
  if (error) return <PageError error={error} />;
  if (
    profile.isPending ||
    !sources.data ||
    !runs.data ||
    profile.isFetching ||
    sources.isFetching ||
    runs.isFetching
  )
    return <Loading />;
  const params = { orgSlug: org.slug };
  if (!profile.data || !sources.data.length)
    return (
      <Navigate replace to="/o/$orgSlug/admin/import/sources" params={params} />
    );
  const active = runs.data.find(isActive);
  return active ? (
    <Navigate
      replace
      to="/o/$orgSlug/admin/import/runs/$runId"
      params={{ ...params, runId: active.id }}
    />
  ) : (
    <Navigate replace to="/o/$orgSlug/admin/import/history" params={params} />
  );
}

// The latest failure alone cannot tell us whether an older import left data.
export function NextImport({
  runs,
  children,
}: {
  runs: RunSummary[];
  children: ReactNode;
}) {
  const org = useOrg();
  const active = runs.find(isActive);
  if (active)
    return (
      <Button asChild>
        <Link
          to="/o/$orgSlug/admin/import/runs/$runId"
          params={{ orgSlug: org.slug, runId: active.id }}
        >
          <FormattedMessage {...m.viewRun} />
        </Link>
      </Button>
    );
  if (org.status !== 'evaluation' || runs.some(requiresWipe))
    return (
      <p>
        <FormattedMessage
          {...(org.status === 'evaluation' ? m.replayHelp : m.live)}
        />
      </p>
    );
  return children;
}

export function Loading() {
  return (
    <p role="status">
      <FormattedMessage {...m.loading} />
    </p>
  );
}

export function Frame({
  page,
  children,
}: {
  page: 'sources' | 'history' | 'run' | 'review';
  children: ReactNode;
}) {
  const org = useOrg();
  const params = { orgSlug: org.slug };
  return (
    <div className="@container/import max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line/25 pb-4">
        <PageHeading org={org.name} />
        <div className="flex flex-wrap gap-2">
          {page !== 'sources' && (
            <Button asChild variant="outline" size="sm">
              <Link to="/o/$orgSlug/admin/import/sources" params={params}>
                <FormattedMessage {...m.sources} />
              </Link>
            </Button>
          )}
          {page !== 'history' && (
            <Button asChild variant="outline" size="sm">
              <Link to="/o/$orgSlug/admin/import/history" params={params}>
                <FormattedMessage {...m.history} />
              </Link>
            </Button>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}

export const inputClass =
  'mt-1 block min-h-(--tactus-min-target) w-full min-w-0 rounded-md border border-line bg-bg px-3 py-2 aria-invalid:border-danger';
export const dialogClass =
  'm-auto w-[calc(100%-2rem)] max-w-lg space-y-4 rounded-lg border border-line/40 bg-bg p-5 text-sm text-fg sm:p-6 sm:text-base backdrop:bg-fg/40';

export function Timestamp({ value }: { value: string }) {
  const { locale } = useIntl();
  const { timeZone } = useOrg();
  return (
    <time dateTime={value} data-i18n-exempt>
      {formatInstant(Temporal.Instant.from(value), {
        timeZone,
        locale,
        style: 'dateTime',
      })}
    </time>
  );
}

export function CommandError({ failure }: { failure: Failure }) {
  if (!failure) return null;
  return (
    <p role="alert" className="text-danger">
      <FormattedMessage
        {...failure.message}
        values={{ minutes: failure.minutes }}
      />
    </p>
  );
}
