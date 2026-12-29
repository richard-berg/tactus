import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { useApi } from '../app/context.ts';
import { rosters } from '../rosters/messages.ts';
import { useCan, useOrg } from '../org/index.ts';
import { EventList, Loading, State } from '../schedule/Events.tsx';
import { schedule } from '../schedule/messages.ts';
import { eventMonths } from '../schedule/months.ts';
import {
  productionQuery,
  seasonsQuery,
  type EventSummary,
} from '../schedule/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { NotFoundPage } from './NotFoundPage.tsx';

function Months({
  heading,
  events,
  anchor,
}: {
  heading: MessageDescriptor;
  events: EventSummary[];
  anchor: EventSummary | undefined;
}) {
  const { locale } = useIntl();
  const months = eventMonths(events, locale);
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xl font-semibold">
        <FormattedMessage {...heading} />
      </h2>
      {!events.length && (
        <p className="text-muted">
          <FormattedMessage {...schedule.emptyEvents} />
        </p>
      )}
      {months.map(({ firstId, month, items }) => (
        <div key={firstId}>
          <h3
            className="mt-4 mb-2 text-sm font-semibold text-muted"
            data-i18n-exempt
          >
            {month}
          </h3>
          <EventList events={items} anchor={anchor} />
        </div>
      ))}
    </section>
  );
}

export function ProductionPage() {
  const { productionId } = useParams({
    from: '/signedIn/o/$orgSlug/pages/productions/$productionId',
  });
  const org = useOrg();
  const api = useApi();
  const roster = useCan('rosters:read');
  const attendance = useCan('attendance:read');
  const { data, error } = useQuery(productionQuery(api, org.id, productionId));
  const seasons = useQuery(seasonsQuery(api, org.id));
  if (error || seasons.error)
    return <PageError error={error ?? seasons.error} />;
  if (data === null) return <NotFoundPage />;
  if (!data || !seasons.data) return <Loading />;
  const season = seasons.data.items.find((s) => s.id === data.seasonId);
  const split = data.events.findIndex(
    (e) => Temporal.Instant.compare(e.startsAt, data.asOf) > 0,
  );
  const first = split < 0 ? data.events.length : split;
  // The API orders equal starts by ID. Resolve only ties at the server's anchor instant.
  const anchor = data.events.findLast(
    (e) => e.startsAt === data.anchorAt && e.status !== 'cancelled',
  );
  return (
    <>
      <PageHeading org={org.name} displayName={data.name} />
      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <State state={data.state} />
        <Link
          to="/o/$orgSlug/schedule"
          params={{ orgSlug: org.slug }}
          search={{ seasonId: data.seasonId }}
          className="inline-flex min-h-(--tactus-min-target) items-center gap-2 text-accent underline underline-offset-4"
        >
          <FormattedMessage {...schedule.season} />
          <bdi data-i18n-exempt>{season?.name}</bdi>
        </Link>
        {roster && (
          <Link
            className="inline-flex min-h-(--tactus-min-target) items-center font-medium text-accent underline underline-offset-4"
            to="/o/$orgSlug/productions/$productionId/roster"
            params={{ orgSlug: org.slug, productionId }}
          >
            <FormattedMessage {...rosters.roster} />
          </Link>
        )}
        {attendance && (
          <Link
            className="inline-flex min-h-(--tactus-min-target) items-center font-medium text-accent underline underline-offset-4"
            to="/o/$orgSlug/productions/$productionId/attendance"
            params={{ orgSlug: org.slug, productionId }}
          >
            <FormattedMessage {...rosters.attendance} />
          </Link>
        )}
      </div>
      <Months
        heading={schedule.upcoming}
        events={data.events.slice(first)}
        anchor={anchor}
      />
      <Months
        heading={schedule.past}
        events={data.events.slice(0, first)}
        anchor={anchor}
      />
    </>
  );
}
