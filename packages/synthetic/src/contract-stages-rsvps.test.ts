import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { PRESETS } from './shape.ts';
import { at, byId } from './testing/helpers.ts';
import { before } from './testing/participation.ts';

function rehearsalTimes(instant: string) {
  const clock = new FixedClock(Temporal.Instant.from(instant));
  const { tiny } = PRESETS;
  const { rows, handles, anchor } = generateOrg({
    seed: 'rsvp-precision',
    shape: { ...tiny, rsvp: { ...tiny.rsvp, responseRate: 0 } },
    anchor: clock.now(),
  });

  expect(rows.rsvp).toHaveLength(2);
  function recordedAtFor(eventId: string) {
    const answers = rows.rsvp.filter((row) => row.eventId === eventId);
    expect(answers).toHaveLength(1);
    const { recordedAt } = at(answers);
    expect(before(recordedAt, byId(rows.event, eventId).startsAt)).toBe(true);
    expect(before(anchor, recordedAt)).toBe(false);
    return recordedAt.toString();
  }

  return {
    next: recordedAtFor(handles.nextRehearsal),
    cancelled: recordedAtFor(handles.cancelledEvent),
  };
}

test('planned rehearsal RSVPs use the recording command’s microsecond precision', () => {
  const nanos = rehearsalTimes('2027-01-20T00:00:00.123456789Z');
  const micros = rehearsalTimes('2027-01-20T00:00:00.123456Z');
  expect(nanos).toEqual(micros);
  expect(micros.next).toMatch(/\.123456Z$/);
});
