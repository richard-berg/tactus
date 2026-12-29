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
  const last = upTo.toZonedDateTimeISO(timeZone).toPlainDate();
  for (
    let day = after.toZonedDateTimeISO(timeZone).toPlainDate();
    Temporal.PlainDate.compare(day, last) <= 0;
    day = day.add({ days: 1 })
  ) {
    if (!c.weekdays.includes(day.dayOfWeek)) continue;
    // Temporal's compatible default moves gaps forward and selects the first fold.
    const at = day.toZonedDateTime({ timeZone, plainTime }).toInstant();
    if (
      Temporal.Instant.compare(at, after) > 0 &&
      Temporal.Instant.compare(at, upTo) <= 0
    )
      result.push(at);
  }
  return result;
}
