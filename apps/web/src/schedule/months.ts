import { Temporal } from '@tactus/clock';
import type { EventSummary } from './queries.ts';

// Across time zones an earlier local month can recur. Only group adjacent
// events so the API's start-time and ID order survives those transitions.
export function eventMonths<
  T extends Pick<EventSummary, 'id' | 'startsAt' | 'timeZone'>,
>(events: readonly T[], locale: string) {
  const groups: { firstId: string; month: string; items: T[] }[] = [];
  for (const event of events) {
    const month = Temporal.Instant.from(event.startsAt).toLocaleString(locale, {
      month: 'long',
      year: 'numeric',
      timeZone: event.timeZone,
    });
    const previous = groups.at(-1);
    if (previous?.month === month) previous.items.push(event);
    else groups.push({ firstId: event.id, month, items: [event] });
  }
  return groups;
}
