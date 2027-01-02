import { Temporal } from '@tactus/clock';
import { productionDates } from '../format/index.ts';
import type { Production } from '../schedule/queries.ts';

export type Timing = {
  local: string | null;
  selected: string[];
};

export function effectiveInstant(local: string, timeZone: string) {
  try {
    return Temporal.PlainDateTime.from(local)
      .toZonedDateTime(timeZone, { disambiguation: 'reject' })
      .toInstant()
      .toString();
  } catch {
    return undefined;
  }
}

export function eligibleProductions(
  items: readonly Production[],
  ensembleId: string,
) {
  return items
    .filter(
      (item) =>
        item.ensembleId === ensembleId &&
        item.state !== 'completed' &&
        item.state !== 'cancelled',
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

// Compare displayed calendar dates, not raw instants. Separate gigs may
// share the same date, or have no scheduled events at all.
export function adoptionLabels(items: readonly Production[], timeZone: string) {
  const counts = new Map<string, number>();
  const labels = items.map(({ id, name, span }) => {
    const dates = span && productionDates(span, timeZone);
    const key = JSON.stringify([
      name.normalize().trim().replace(/\s+/g, ' ').toLowerCase(),
      dates,
    ]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { id, name, dates, key };
  });
  return labels.map(({ key, ...item }) => ({
    ...item,
    showId: counts.get(key) !== 1,
  }));
}
