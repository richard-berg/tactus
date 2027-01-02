// Pure formatters: the locale and the time zone are always explicit (ADR-025, ADR-032).
import { Temporal } from '@tactus/clock';

const DATE = { dateStyle: 'medium' } as const;
const TIME = { timeStyle: 'short' } as const;
const INSTANT_STYLES = {
  date: DATE,
  time: TIME,
  dateTime: { ...DATE, ...TIME },
} as const;

export function formatInstant(
  instant: Temporal.Instant,
  options: {
    locale: string;
    timeZone: string;
    style: keyof typeof INSTANT_STYLES;
  },
): string {
  return instant.toLocaleString(options.locale, {
    ...INSTANT_STYLES[options.style],
    timeZone: options.timeZone,
  });
}

/** A production ends just before its exclusive upper bound in the org's zone. */
export function productionDates(
  span: { from: string; to: string },
  timeZone: string,
) {
  return {
    from: Temporal.Instant.from(span.from)
      .toZonedDateTimeISO(timeZone)
      .toPlainDate(),
    to: Temporal.Instant.from(span.to)
      .subtract({ nanoseconds: 1 })
      .toZonedDateTimeISO(timeZone)
      .toPlainDate(),
  };
}

export function formatPlainDate(
  date: Temporal.PlainDate,
  options: { locale: string },
): string {
  return date.toLocaleString(options.locale, DATE);
}

export function formatPlainTime(
  time: Temporal.PlainTime,
  options: { locale: string },
): string {
  return time.toLocaleString(options.locale, TIME);
}

/** A string is an exact decimal, such as `'0.5'`. */
export function formatNumber(
  value: number | `${number}`,
  options: { locale: string },
): string {
  // Attendance credit (3 decimals) times event weight (2) can need all 5 places.
  return new Intl.NumberFormat(
    options.locale,
    typeof value === 'string' ? { maximumFractionDigits: 5 } : undefined,
  ).format(value);
}

export function eventTimeContext(
  start: Temporal.Instant,
  eventZone: string,
  viewerZone: string,
) {
  const local = start.toZonedDateTimeISO(eventZone);
  return {
    date: local.toPlainDate(),
    // Compare the same instant in both zones. Aliases are equivalent, but
    // two distinct zones can have the same offset on the event date.
    showViewer: !local.equals(start.toZonedDateTimeISO(viewerZone)),
  };
}

function repeatedTime(local: Temporal.ZonedDateTime) {
  // An instant always maps to a valid wall time. Different resolutions
  // therefore mean this time occurs twice, including for a lone call time.
  const wall = local.toPlainDateTime();
  const zone = local.timeZoneId;
  return !wall
    .toZonedDateTime(zone, { disambiguation: 'earlier' })
    .equals(wall.toZonedDateTime(zone, { disambiguation: 'later' }));
}

/** Include the local date on a rollover and distinguish repeated times at DST fallback. */
export function formatEventTime(
  instant: Temporal.Instant,
  options: {
    locale: string;
    timeZone: string;
    eventDate: Temporal.PlainDate;
    showZone: boolean;
  },
) {
  const { locale, timeZone, eventDate, showZone } = options;
  const local = instant.toZonedDateTimeISO(timeZone);
  const sameDate = local.toPlainDate().equals(eventDate);
  return instant.toLocaleString(locale, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    ...(showZone
      ? { timeZoneName: 'short' }
      : repeatedTime(local)
        ? { timeZoneName: 'shortOffset' }
        : {}),
    ...(sameDate ? {} : { day: 'numeric', month: 'short', year: 'numeric' }),
  });
}
