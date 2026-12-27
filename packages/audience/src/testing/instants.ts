import { Temporal } from '@tactus/clock';
import * as fc from 'fast-check';
import type { AudienceWorld } from './reference.ts';

export function arbitraryInstant(world: AudienceWorld) {
  const { tables: t, timeZone } = world;
  const edges: Temporal.Instant[] = [world.anchor];
  for (const event of t.event) edges.push(event.startsAt, event.endsAt);
  for (const row of [
    ...t.sectionAssignment,
    ...t.groupMembership,
    ...t.positionHolder,
    ...t.roleAssignment,
    ...t.rosterEntry,
  ]) {
    edges.push(row.validDuring.from);
    if (row.validDuring.to) edges.push(row.validDuring.to);
  }
  for (const row of [...t.attendance, ...t.rsvp]) edges.push(row.recordedAt);
  for (const start of world.seasonStarts)
    edges.push(start.toZonedDateTime(timeZone).toInstant());
  const lo = Math.min(...edges.map((t) => t.epochMilliseconds)) - 90 * 86400000;
  const hi = Math.max(...edges.map((t) => t.epochMilliseconds)) + 90 * 86400000;
  let transition = Temporal.Instant.fromEpochMilliseconds(lo)
    .toZonedDateTimeISO(timeZone)
    .getTimeZoneTransition('next');
  while (transition && transition.epochMilliseconds <= hi) {
    edges.push(transition.toInstant());
    transition = transition.getTimeZoneTransition('next');
  }
  const boundary = fc
    .tuple(fc.constantFrom(...edges), fc.integer({ min: -1, max: 1 }))
    .map(([at, microseconds]) => at.add({ microseconds }));
  return fc.oneof(
    { weight: 4, arbitrary: boundary },
    {
      weight: 1,
      arbitrary: fc
        .integer({ min: lo, max: hi })
        .map((n) => Temporal.Instant.fromEpochMilliseconds(n)),
    },
  );
}
