// Test-only: who the plan expects where, written from the domain model (§3, §4) and not from the
// generator's helpers, so the tests check the generator rather than repeat it.
import { Temporal } from '@tactus/clock';
import type { SyntheticOrg, SyntheticRows } from '../types.ts';

export type EventRow = SyntheticRows['event'][number];

export const before = (a: Temporal.Instant, b: Temporal.Instant) =>
  Temporal.Instant.compare(a, b) < 0;

export interface Cell {
  orgPersonId: string;
  event: EventRow;
}

/** Every (person, production event) whose effective category at the event's start is `on_roster`. */
export function expectedCells(org: SyntheticOrg): Cell[] {
  const { rows } = org;
  const category = new Map(
    rows.rosterStateDef.map((d) => [d.id, d.category] as const),
  );
  const overrides = new Map(
    rows.rosterEventOverride.map((o) => [
      `${o.orgPersonId} ${o.eventId}`,
      o.category,
    ]),
  );
  const entries = new Map<string, SyntheticRows['rosterEntry']>();
  for (const entry of rows.rosterEntry) {
    const list = entries.get(entry.productionId) ?? [];
    list.push(entry);
    entries.set(entry.productionId, list);
  }
  return rows.event.flatMap((event) => {
    const active = (entries.get(event.productionId ?? '') ?? []).filter(
      ({ validDuring: { from, to } }) =>
        !before(event.startsAt, from) &&
        (to === null || before(event.startsAt, to)),
    );
    return active
      .filter(
        (e) =>
          (overrides.get(`${e.orgPersonId} ${event.id}`) ??
            category.get(e.rosterStateDefId)) === 'on_roster',
      )
      .map((e) => ({ orgPersonId: e.orgPersonId, event }));
  });
}

export const tracked = (org: SyntheticOrg, event: EventRow) =>
  event.status !== 'cancelled' &&
  org.rows.eventType.find((t) => t.id === event.eventTypeId)
    ?.tracksAttendance === true;

/** Whether an approved leave of the person overlaps the event, in the org's time zone. */
export function onLeave(org: SyntheticOrg, { orgPersonId, event }: Cell) {
  const zone = org.shape.timeZone;
  const start = (d: Temporal.PlainDate) => d.toZonedDateTime(zone).toInstant();
  return org.rows.leave.some(
    (l) =>
      l.status === 'approved' &&
      l.orgPersonId === orgPersonId &&
      before(event.startsAt, start(l.endsOn.add({ days: 1 }))) &&
      before(start(l.startsOn), event.endsAt),
  );
}
