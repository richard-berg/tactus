import { Temporal } from '@tactus/clock';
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
