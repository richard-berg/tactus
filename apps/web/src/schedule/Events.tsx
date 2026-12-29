import { Temporal } from '@tactus/clock';
import { Link } from '@tanstack/react-router';
import { FormattedMessage, type IntlShape, useIntl } from 'react-intl';
import {
  eventTimeContext,
  formatEventTime,
  formatNumber,
  formatPlainDate,
} from '../format/index.ts';
import { resolveTimeZone } from '../i18n/locale.ts';
import { useOrg } from '../org/index.ts';
import { schedule } from './messages.ts';
import type { EventSummary, Production } from './queries.ts';

export function Loading() {
  return (
    <p role="status">
      <FormattedMessage {...schedule.loading} />
    </p>
  );
}

export function State({ state }: { state: Production['state'] }) {
  return (
    <span className="inline-flex w-fit rounded-full border border-accent/25 bg-accent/10 px-3 py-1 text-sm font-medium text-accent">
      <FormattedMessage {...schedule.state} values={{ state }} />
    </span>
  );
}

export function formatDateRange(
  intl: IntlShape,
  from: Temporal.PlainDate,
  to: Temporal.PlainDate,
) {
  const first = formatPlainDate(from, intl);
  return from.equals(to)
    ? first
    : intl.formatMessage(schedule.period, {
        from: first,
        to: formatPlainDate(to, intl),
      });
}

export function DateRange({
  from,
  to,
}: {
  from: Temporal.PlainDate;
  to: Temporal.PlainDate;
}) {
  const intl = useIntl();
  return <span data-i18n-exempt>{formatDateRange(intl, from, to)}</span>;
}

export function EventTime({ event }: { event: EventSummary }) {
  const intl = useIntl();
  const { timeZone, startsAt, endsAt, callAt, startDate, endDate } = event;
  if (event.allDay && startDate && endDate)
    return (
      <>
        <DateRange
          from={Temporal.PlainDate.from(startDate)}
          to={Temporal.PlainDate.from(endDate)}
        />
        <span className="block">
          <FormattedMessage {...schedule.allDay} />
        </span>
      </>
    );
  const viewer = resolveTimeZone();
  const { date, showViewer } = eventTimeContext(
    Temporal.Instant.from(startsAt),
    timeZone,
    viewer,
  );
  function times(from: string, to?: string) {
    function local(zone: string) {
      const format = (value: string, relativeTo = date) =>
        formatEventTime(Temporal.Instant.from(value), {
          locale: intl.locale,
          timeZone: zone,
          eventDate: relativeTo,
          showZone: zone === timeZone,
        });
      return (
        <span data-i18n-exempt>
          {to
            ? intl.formatMessage(schedule.period, {
                from: format(from),
                to: format(
                  to,
                  Temporal.Instant.from(from)
                    .toZonedDateTimeISO(zone)
                    .toPlainDate(),
                ),
              })
            : format(from)}
        </span>
      );
    }
    return (
      <>
        {local(timeZone)}
        {showViewer && (
          <>
            {' '}
            <span className="block text-sm text-muted">
              <FormattedMessage
                {...schedule.viewer}
                values={{ time: local(viewer) }}
              />
            </span>
          </>
        )}
      </>
    );
  }
  return (
    <>
      <time dateTime={startsAt} data-i18n-exempt>
        {formatPlainDate(date, intl)}
      </time>
      {callAt && (
        <span className="block font-medium">
          <FormattedMessage
            {...schedule.call}
            values={{ time: times(callAt) }}
          />
        </span>
      )}
      <span className="block">{times(startsAt, endsAt)}</span>
    </>
  );
}

export function EventType({ event }: { event: EventSummary }) {
  const { eventType: type, weight } = event;
  const intl = useIntl();
  const color = /^#[0-9a-f]{6}$/.test(type.color) ? type.color : 'currentColor';
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="inline-flex max-w-full items-center gap-2">
        <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0">
          <circle cx="6" cy="6" r="6" fill={color} />
        </svg>
        <bdi data-i18n-exempt>{type.name}</bdi>
      </span>
      {weight !== '1.00' && (
        <span className="text-muted">
          <FormattedMessage
            {...schedule.weight}
            values={{ weight: formatNumber(weight as `${number}`, intl) }}
          />
        </span>
      )}
    </span>
  );
}

export function EventFlags({
  event,
  performance,
}: {
  event: EventSummary;
  performance?: boolean;
}) {
  return (
    <>
      {event.status !== 'scheduled' && (
        <span className="rounded border border-line/40 px-2 py-0.5 text-sm font-semibold">
          <FormattedMessage
            {...schedule.status}
            values={{ status: event.status }}
          />
        </span>
      )}
      {performance && (
        <span className="rounded bg-accent/10 px-2 py-0.5 text-sm font-semibold text-accent">
          <FormattedMessage {...schedule.performance} />
        </span>
      )}
    </>
  );
}

export function EventList({
  events,
  anchor,
}: {
  events: EventSummary[];
  anchor?: EventSummary | undefined;
}) {
  const { slug: orgSlug } = useOrg();
  if (!events.length)
    return (
      <p className="text-muted">
        <FormattedMessage {...schedule.emptyEvents} />
      </p>
    );
  return (
    <ol className="divide-y divide-line/20 rounded-lg border border-line/25 bg-surface/50">
      {events.map((event) => (
        <li key={event.id}>
          <Link
            to="/o/$orgSlug/events/$eventId"
            params={{ orgSlug, eventId: event.id }}
            className="grid min-h-(--tactus-min-target) gap-2 rounded-lg p-4 wrap-anywhere hover:bg-accent/5 md:grid-cols-[1fr_1.2fr] md:gap-6"
          >
            <div className={event.status === 'cancelled' ? 'line-through' : ''}>
              <EventTime event={event} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <bdi
                  className={
                    event.status === 'cancelled'
                      ? 'font-semibold line-through'
                      : 'font-semibold text-accent'
                  }
                  data-i18n-exempt
                >
                  {event.title}
                </bdi>
                <EventFlags event={event} performance={event === anchor} />
              </div>
              <div className="mt-1 text-sm">
                <EventType event={event} />
              </div>
              {event.location && (
                <bdi data-i18n-exempt className="mt-1 block text-sm text-muted">
                  {event.location}
                </bdi>
              )}
            </div>
          </Link>
        </li>
      ))}
    </ol>
  );
}
