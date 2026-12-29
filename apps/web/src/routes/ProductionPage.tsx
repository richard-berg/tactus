import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { useApi } from '../app/context.ts';
import { rosters } from '../rosters/messages.ts';
import { useCan, useOrg } from '../org/index.ts';
import { EventList, Loading, State } from '../schedule/Events.tsx';
import { schedule } from '../schedule/messages.ts';
import { eventMonths } from '../schedule/months.ts';
import {
  type ProductionDetail,
  seasonsQuery,
  type EventSummary,
} from '../schedule/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';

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

export function ProductionPage({
  production,
}: {
  production: ProductionDetail;
}) {
  const productionId = production.id;
  const org = useOrg();
  const api = useApi();
  const canListSeasons = useCan('schedule:read');
  const seasons = useQuery({
    ...seasonsQuery(api, org.id),
    enabled: canListSeasons,
  });
  if (canListSeasons && seasons.error)
    return <PageError error={seasons.error} />;
  if (canListSeasons && !seasons.data) return <Loading />;
  const season = seasons.data?.items.find((s) => s.id === production.seasonId);
  const split = production.events.findIndex(
    (e) => Temporal.Instant.compare(e.startsAt, production.asOf) > 0,
  );
  const first = split < 0 ? production.events.length : split;
  // The API orders equal starts by ID. Resolve only ties at the server's anchor instant.
  const anchor = production.events.findLast(
    (e) => e.startsAt === production.anchorAt && e.status !== 'cancelled',
  );
  return (
    <>
      <PageHeading org={org.name} displayName={production.name} />
      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <State state={production.state} />
        {canListSeasons && (
          <Link
            to="/o/$orgSlug/schedule"
            params={{ orgSlug: org.slug }}
            search={{ seasonId: production.seasonId }}
            className="inline-flex min-h-(--tactus-min-target) items-center gap-2 text-accent underline underline-offset-4"
          >
            <FormattedMessage {...schedule.season} />
            <bdi data-i18n-exempt>{season?.name}</bdi>
          </Link>
        )}
        {production.canReadRoster && (
          <Link
            className="inline-flex min-h-(--tactus-min-target) items-center font-medium text-accent underline underline-offset-4"
            to="/o/$orgSlug/productions/$productionId/roster"
            params={{ orgSlug: org.slug, productionId }}
          >
            <FormattedMessage {...rosters.roster} />
          </Link>
        )}
        {production.canReadAttendance && (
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
        events={production.events.slice(first)}
        anchor={anchor}
      />
      <Months
        heading={schedule.past}
        events={production.events.slice(0, first)}
        anchor={anchor}
      />
    </>
  );
}
