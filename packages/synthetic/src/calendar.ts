import { Temporal } from '@tactus/clock';
import type { OrgShape } from './shape.ts';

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

/** The minimum set of weekly rehearsals needed on both sides of the anchor. */
export function rehearsalWindow(
  anchor: Temporal.Instant,
  timeZone: string,
  { weekday, start, minutes }: OrgShape['rehearsal'],
) {
  const today = anchor.toZonedDateTimeISO(timeZone).toPlainDate();
  let nextDay = firstWeekday(today, weekday);
  if (!isAfter(wallClock(nextDay, start, timeZone), anchor)) {
    nextDay = nextDay.add({ weeks: 1 });
  }
  let previous = nextDay.subtract({ weeks: 1 });
  let previousStart = wallClock(previous, start, timeZone);
  // A skipped weekday can resolve to later today, ahead of the anchor.
  if (isAfter(previousStart, anchor)) {
    nextDay = previous;
    previous = nextDay.subtract({ weeks: 1 });
    previousStart = wallClock(previous, start, timeZone);
  }
  const ongoing = isAfter(previousStart.add({ minutes }), anchor);
  return { nextDay, previous, ongoing };
}
