import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { formatInstant } from '../format/index.ts';
import { useOrg } from '../org/index.ts';
import {
  EventFlags,
  EventTime,
  EventType,
  Loading,
} from '../schedule/Events.tsx';
import { schedule } from '../schedule/messages.ts';
import { eventQuery } from '../schedule/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { NotFoundPage } from './NotFoundPage.tsx';

export function EventPage() {
  const { eventId } = useParams({
    from: '/signedIn/o/$orgSlug/pages/events/$eventId',
  });
  const org = useOrg();
  const { locale } = useIntl();
  const { data, error } = useQuery(eventQuery(useApi(), org.id, eventId));
  if (error) return <PageError error={error} />;
  if (data === null) return <NotFoundPage />;
  if (!data) return <Loading />;
  const { location, production, scheduleChangedAt } = data;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className={data.status === 'cancelled' ? 'line-through' : ''}>
          <PageHeading org={org.name} displayName={data.title} />
        </div>
        <EventFlags event={data} />
      </div>
      <dl className="mt-6 grid gap-x-6 gap-y-2 rounded-lg border border-line/25 bg-surface/50 p-5 wrap-anywhere sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] sm:gap-y-5 [&>dt]:font-semibold [&>dd]:mb-3">
        <dt>
          <FormattedMessage {...schedule.when} />
        </dt>
        <dd className={data.status === 'cancelled' ? 'line-through' : ''}>
          <EventTime event={data} />
        </dd>
        {location && (
          <>
            <dt>
              <FormattedMessage {...schedule.where} />
            </dt>
            <dd>
              <bdi data-i18n-exempt>{location}</bdi>
            </dd>
          </>
        )}
        <dt>
          <FormattedMessage {...schedule.type} />
        </dt>
        <dd>
          <EventType event={data} />
        </dd>
        <dt>
          <FormattedMessage {...schedule.visibility} />
        </dt>
        <dd>
          <FormattedMessage
            {...schedule.public}
            values={{ visible: String(data.public) }}
          />
        </dd>
        {production && (
          <>
            <dt>
              <FormattedMessage {...schedule.production} />
            </dt>
            <dd>
              <Link
                to="/o/$orgSlug/productions/$productionId"
                params={{ orgSlug: org.slug, productionId: production.id }}
                className="inline-flex min-h-(--tactus-min-target) items-center text-accent underline underline-offset-4"
              >
                <bdi data-i18n-exempt>{production.name}</bdi>
              </Link>
            </dd>
          </>
        )}
      </dl>
      {scheduleChangedAt && (
        <p className="mt-4 text-sm text-muted">
          <FormattedMessage
            {...schedule.changed}
            values={{
              date: formatInstant(Temporal.Instant.from(scheduleChangedAt), {
                locale,
                timeZone: data.timeZone,
                style: 'date',
              }),
            }}
          />
        </p>
      )}
    </>
  );
}
