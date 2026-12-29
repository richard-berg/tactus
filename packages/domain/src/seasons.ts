import { Temporal } from '@tactus/clock';

/**
 * A closed `[from, to)` range of instants. It's assignable to `InstantRange` from `@tactus/db`, which
 * this package can't import.
 */
export interface ClosedInstantRange {
  from: Temporal.Instant;
  to: Temporal.Instant;
}

/**
 * An inclusive range of local dates, as instants in `timeZone`: from the start of `startsOn` to the
 * start of the day after `endsOn`, so `[from, to)`. A day that begins with a DST gap starts at its
 * first valid instant. The leave task and #35 reuse it for their own date ranges.
 */
export function dateRangeToInstants(
  range: { startsOn: Temporal.PlainDate; endsOn: Temporal.PlainDate },
  timeZone: string,
): ClosedInstantRange {
  return {
    from: range.startsOn.toZonedDateTime({ timeZone }).toInstant(),
    to: range.endsOn.add({ days: 1 }).toZonedDateTime({ timeZone }).toInstant(),
  };
}

/** A season's inclusive dates as instants in the org's time zone (X3). See `dateRangeToInstants()`. */
export const seasonRange: (
  season: { startsOn: Temporal.PlainDate; endsOn: Temporal.PlainDate },
  timeZone: string,
) => ClosedInstantRange = dateRangeToInstants;

/** The maximum elapsed time in one event-list request, including across DST changes. */
export const EVENT_WINDOW_HOURS = 400 * 24;

/** X6. The latest season to start holds through gaps. Before the first, currentIndex is -1. */
export function seasonTimeline<
  T extends { id: string; startsOn: Temporal.PlainDate | string },
>(seasons: readonly T[], asOf: Temporal.Instant, timeZone: string) {
  const today = asOf.toZonedDateTimeISO(timeZone).toPlainDate();
  const ordered = seasons.toSorted(
    (a, b) =>
      Temporal.PlainDate.compare(a.startsOn, b.startsOn) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const currentIndex = ordered.findLastIndex(
    (s) => Temporal.PlainDate.compare(s.startsOn, today) <= 0,
  );
  return { ordered, currentIndex };
}
