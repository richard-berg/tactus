import { Temporal } from '@tactus/clock';
import type { WeeklyCadence } from '@tactus/domain';

export interface TickWindow {
  after: Temporal.Instant;
  upTo: Temporal.Instant;
}

export function cadenceOccurrences(
  c: WeeklyCadence,
  timeZone: string,
  { after, upTo }: TickWindow,
): Temporal.Instant[] {
  const result: Temporal.Instant[] = [];
  const plainTime = Temporal.PlainTime.from(c.time);
  // A gap can move the previous date's scheduled time past local midnight.
  const first = after
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .subtract({ days: 1 });
  const last = upTo.toZonedDateTimeISO(timeZone).toPlainDate();
  for (
    let day = first;
    Temporal.PlainDate.compare(day, last) <= 0;
    day = day.add({ days: 1 })
  ) {
    if (!c.weekdays.includes(day.dayOfWeek)) continue;
    // Temporal's compatible default moves gaps forward and selects the first fold.
    const at = day.toZonedDateTime({ timeZone, plainTime }).toInstant();
    if (
      Temporal.Instant.compare(at, after) > 0 &&
      Temporal.Instant.compare(at, upTo) <= 0 &&
      // A skipped date and the following date can resolve to the same instant.
      !result.at(-1)?.equals(at)
    )
      result.push(at);
  }
  return result;
}
