// Pure formatters: the locale and the time zone are always explicit (ADR-025, ADR-032).
import type { Temporal } from '@tactus/clock';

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
