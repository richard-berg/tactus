import { Temporal } from '@tactus/clock';

/** The wall-clock `time` on `date` in `timeZone`, as an instant. */
export function wallClock(
  date: Temporal.PlainDate,
  time: string,
  timeZone: string,
): Temporal.Instant {
  return date
    .toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from(time) })
    .toInstant();
}

export const isAfter = (a: Temporal.Instant, b: Temporal.Instant): boolean =>
  Temporal.Instant.compare(a, b) > 0;

/** The first `weekday` (ISO, 1 = Monday) on or after `date`. */
export function firstWeekday(
  date: Temporal.PlainDate,
  weekday: number,
): Temporal.PlainDate {
  return date.add({ days: (weekday - date.dayOfWeek + 7) % 7 });
}
