import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { generateOrg, PRESETS } from './index.ts';
import { byId } from './testing/helpers.ts';

function nextRehearsalStart(anchor: Temporal.Instant) {
  const { rows, handles } = generateOrg({
    seed: 'sunday-rehearsal',
    anchor,
    shape: {
      ...PRESETS.tiny,
      timeZone: 'America/New_York',
      rehearsal: { ...PRESETS.tiny.rehearsal, weekday: 7, start: '19:15' },
    },
  });
  return byId(rows.event, handles.nextRehearsal).startsAt.toString();
}

test.each([
  {
    transition: 'spring',
    thisSunday: '2027-03-08T00:15:00Z',
    nextSunday: '2027-03-14T23:15:00Z',
  },
  {
    transition: 'autumn',
    thisSunday: '2027-10-31T23:15:00Z',
    nextSunday: '2027-11-08T00:15:00Z',
  },
])(
  'nextRehearsal advances at Sunday 19:15 in New York across the $transition clock change',
  ({ thisSunday, nextSunday }) => {
    const clock = new FixedClock(Temporal.Instant.from(thisSunday));
    const justBefore = clock.now().subtract({ nanoseconds: 1 });

    expect(nextRehearsalStart(justBefore)).toBe(thisSunday);
    expect(nextRehearsalStart(clock.now())).toBe(nextSunday);
  },
);
