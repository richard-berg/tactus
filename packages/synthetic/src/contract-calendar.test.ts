import { FixedClock, Temporal } from '@tactus/clock';
import { seasonRange } from '@tactus/domain';
import { expect, test } from 'vitest';
import { generateOrg, PRESETS, validateSyntheticOrg } from './index.ts';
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

test('fifty gigs per season keep distinct starts even at the rehearsal time', () => {
  const shape = {
    ...PRESETS.tiny,
    gigs: 50,
    rehearsal: { ...PRESETS.tiny.rehearsal, start: '18:00' },
  };
  const org = generateOrg({ seed: 'crowded', shape });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const events = org.rows.event.filter((e) => e.productionId !== null);
  expect(events.filter((e) => e.title === 'Gig')).toHaveLength(150);
  expect(new Set(events.map((e) => e.startsAt.epochNanoseconds)).size).toBe(
    events.length,
  );
});

test('gigs keep distinct starts across the skipped December 30 in Apia', () => {
  const org = generateOrg({
    seed: 'apia20',
    shape: { ...PRESETS.tiny, timeZone: 'Pacific/Apia', gigs: 50 },
    anchor: new FixedClock(Temporal.Instant.from('2012-11-20T12:00:00Z')).now(),
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const gigs = org.rows.event.filter((event) => event.title === 'Gig');
  const start = Temporal.Instant.from('2011-12-31T04:00:00Z');
  expect(gigs).toHaveLength(150);
  expect(gigs.filter((event) => event.startsAt.equals(start))).toHaveLength(1);
});

test('a skipped Friday in Apia cannot push a concert onto the next cycle’s Saturday rehearsal', () => {
  const org = generateOrg({
    seed: 'apia',
    anchor: new FixedClock(Temporal.Instant.from('2012-01-05T00:00:00Z')).now(),
    shape: {
      ...PRESETS.tiny,
      timeZone: 'Pacific/Apia',
      seasonStartMonth: 12,
      rehearsal: { weekday: 6, start: '19:30', minutes: 120 },
      concertCycles: 10,
      rehearsalsPerCycle: [4, 4],
      concertsPerCycle: [2, 2],
    },
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const concerts = org.rows.event
    .filter((event) => event.title === 'Concert')
    .map((event) =>
      event.startsAt
        .toZonedDateTimeISO(org.shape.timeZone)
        .toPlainDate()
        .toString(),
    );
  expect(concerts).toContain('2011-12-28');
  expect(concerts).toContain('2011-12-29');
  expect(concerts).not.toContain('2011-12-31');
});

test('a skipped Saturday in Kiritimati keeps the retreat out of the next cycle', () => {
  const org = generateOrg({
    seed: '237',
    anchor: new FixedClock(Temporal.Instant.from('1994-12-21T12:00:00Z')).now(),
    shape: {
      ...PRESETS.tiny,
      timeZone: 'Pacific/Kiritimati',
      seasonStartMonth: 4,
      rehearsal: { weekday: 6, start: '10:00', minutes: 120 },
      concertCycles: 4,
      rehearsalsPerCycle: [3, 12],
      retreatsPerSeason: 4,
    },
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const retreats = org.rows.event.filter((e) => e.title === 'Retreat');
  expect(retreats).toHaveLength(12);
  const current = retreats.find(
    (e) => e.productionId === org.handles.currentProduction,
  );
  // Dec 24 is the next rehearsal and Dec 31 never occurs. Jan 7
  // belongs to the next cycle, so use the opening Saturday instead.
  expect(current?.startsAt.toString()).toBe('1994-12-17T20:00:00Z');
});

test('concerts use the preceding evenings when Kiritimati skips the season’s final date', () => {
  const org = generateOrg({
    seed: 'apia',
    anchor: new FixedClock(Temporal.Instant.from('1994-12-24T20:00:00Z')).now(),
    shape: {
      ...PRESETS.tiny,
      timeZone: 'Pacific/Kiritimati',
      seasonStartMonth: 1,
      rehearsal: { weekday: 7, start: '19:00', minutes: 120 },
      concertsPerCycle: [2, 2],
    },
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const concerts = org.rows.event
    .filter(
      (event) =>
        event.productionId === org.handles.currentProduction &&
        event.title === 'Concert',
    )
    .map((event) =>
      event.startsAt
        .toZonedDateTimeISO(org.shape.timeZone)
        .toPlainDate()
        .toString(),
    );
  expect(new Set(concerts)).toEqual(new Set(['1994-12-29', '1994-12-30']));
});

test('a skipped Friday rehearsal still counts as next on Saturday morning', () => {
  const org = generateOrg({
    seed: 'apia',
    anchor: new FixedClock(Temporal.Instant.from('2011-12-31T00:00:00Z')).now(),
    shape: {
      ...PRESETS.tiny,
      timeZone: 'Pacific/Apia',
      seasonStartMonth: 1,
      rehearsal: { weekday: 5, start: '19:00', minutes: 120 },
      concertsPerCycle: [2, 2],
    },
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const next = byId(org.rows.event, org.handles.nextRehearsal);
  expect(next.startsAt.toString()).toBe('2011-12-31T05:00:00Z');
});

test('chapel services stay in season and leave the next Thursday rehearsal first after a Friday anchor', () => {
  const org = generateOrg({
    seed: 'services',
    shape: 'chapel',
    anchor: new FixedClock(Temporal.Instant.from('2027-08-27T12:00:00Z')).now(),
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const services = org.rows.event.filter((e) => e.title === 'Sunday service');
  expect(services.length).toBeGreaterThan(30);
  for (const service of services) {
    const production = byId(org.rows.production, service.productionId ?? '');
    const season = byId(org.rows.season, production.seasonId);
    const local = service.startsAt
      .toZonedDateTimeISO(org.shape.timeZone)
      .toPlainDate();
    expect(local.dayOfWeek).toBe(7);
    expect(
      Temporal.PlainDate.compare(local, season.startsOn),
    ).toBeGreaterThanOrEqual(0);
    expect(
      Temporal.PlainDate.compare(local, season.endsOn),
    ).toBeLessThanOrEqual(0);
  }
});

test('reference rehearsals on opposite sides of the September boundary never collide', () => {
  const org = generateOrg({
    seed: 'reference-0',
    shape: 'reference',
    anchor: new FixedClock(Temporal.Instant.from('2027-09-02T00:00:00Z')).now(),
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const events = org.rows.event.filter((e) => e.productionId !== null);
  expect(new Set(events.map((e) => e.startsAt.epochNanoseconds)).size).toBe(
    events.length,
  );
});

test.each([
  { shape: 'tiny', seed: 'final-evening', date: '2027-08-24' },
  { shape: 'reference', seed: 'reference-0', date: '2027-08-26' },
  { shape: 'reference', seed: 'reference-0', date: '2027-08-29' },
] as const)(
  '$shape uses the one evening left after August 30 at anchor $date',
  ({ shape: preset, seed, date }) => {
    const org = generateOrg({
      seed,
      shape: preset,
      anchor: new FixedClock(Temporal.Instant.from(`${date}T12:00:00Z`)).now(),
    });
    expect(validateSyntheticOrg(org)).toEqual([]);
    const { rows, handles, shape } = org;
    const dates = rows.event
      .filter(
        (e) =>
          e.productionId === handles.currentProduction && e.title === 'Concert',
      )
      .map((e) =>
        e.startsAt.toZonedDateTimeISO(shape.timeZone).toPlainDate().toString(),
      );
    expect(dates).toEqual(['2027-08-31']);
  },
);

test('the current cycle can have a post-concert rehearsal after its season ends', () => {
  const org = generateOrg({
    seed: 'required',
    shape: { ...PRESETS.tiny, concertsPerCycle: [2, 3] },
    anchor: new FixedClock(Temporal.Instant.from('2027-08-31T12:00:00Z')).now(),
  });
  const { rows, handles } = org;
  const concerts = rows.event.filter(
    (e) =>
      e.productionId === handles.currentProduction && e.title === 'Concert',
  );
  expect(concerts).toHaveLength(2);
  expect(validateSyntheticOrg(org)).toEqual([]);
  const season = byId(rows.season, handles.currentSeason);
  const { to } = seasonRange(season, org.shape.timeZone);
  const next = byId(rows.event, handles.nextRehearsal);
  expect(next.productionId).toBe(handles.currentProduction);
  expect(Temporal.Instant.compare(next.startsAt, to)).toBeGreaterThanOrEqual(0);
  for (const concert of concerts) {
    expect(Temporal.Instant.compare(concert.endsAt, to)).toBeLessThanOrEqual(0);
  }
  const [concert] = concerts;
  if (!concert) throw new Error('missing concert');
  concert.startsAt = concert.startsAt.add({ hours: 24 * 7 });
  expect(validateSyntheticOrg(org)).toContain(
    `eventSeason: event ${concert.id}`,
  );
});

test('early anchors keep the retreat in season even if the past rehearsal precedes it', () => {
  const org = generateOrg({
    seed: 'opening-week',
    anchor: new FixedClock(Temporal.Instant.from('2028-09-01T12:00:00Z')).now(),
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const { rows, handles, shape } = org;
  const { from } = seasonRange(
    byId(rows.season, handles.currentSeason),
    shape.timeZone,
  );
  const past = byId(rows.event, handles.pastRehearsal);
  const retreat = byId(rows.event, handles.retreat);
  expect(Temporal.Instant.compare(past.startsAt, from)).toBeLessThan(0);
  expect(
    Temporal.Instant.compare(retreat.startsAt, from),
  ).toBeGreaterThanOrEqual(0);
  // Moving the whole call further into the prior season is valid too.
  const earlier = { hours: 24 * 7 };
  past.startsAt = past.startsAt.subtract(earlier);
  past.endsAt = past.endsAt.subtract(earlier);
  for (const rsvp of rows.rsvp) {
    if (rsvp.eventId === past.id)
      rsvp.recordedAt = rsvp.recordedAt.subtract(earlier);
  }
  expect(validateSyntheticOrg(org)).toEqual([]);
});

test.each([1, 3])(
  'an overnight anchor between packed cycles keeps all rehearsals in season with %i concerts',
  (count) => {
    const org = generateOrg({
      seed: 'candidate',
      anchor: new FixedClock(
        Temporal.Instant.from('2028-03-01T00:00:00Z'),
      ).now(),
      shape: {
        ...PRESETS.tiny,
        timeZone: 'UTC',
        rehearsal: { weekday: 2, start: '23:00', minutes: 180 },
        concertCycles: 2,
        rehearsalsPerCycle: [25, 25],
        concertsPerCycle: [count, count],
      },
    });
    expect(validateSyntheticOrg(org)).toEqual([]);
    const { rows, handles, shape } = org;
    const season = byId(rows.season, handles.currentSeason);
    const { from, to } = seasonRange(season, shape.timeZone);
    const outside = rows.event.filter(
      (event) =>
        event.productionId !== null &&
        byId(rows.production, event.productionId).seasonId === season.id &&
        (Temporal.Instant.compare(event.startsAt, from) < 0 ||
          Temporal.Instant.compare(event.startsAt, to) >= 0),
    );
    expect(outside).toEqual([]);
    expect(
      rows.event.filter(
        (event) =>
          event.productionId !== null &&
          event.title === 'Concert' &&
          byId(rows.production, event.productionId).seasonId === season.id,
      ),
    ).toHaveLength(2 * count);
  },
);

test('an adjacent packed season keeps all mandatory concerts inside it', () => {
  const org = generateOrg({
    seed: 'packed',
    shape: {
      ...PRESETS.tiny,
      timeZone: 'UTC',
      rehearsal: { weekday: 4, start: '23:00', minutes: 180 },
      rehearsalsPerCycle: [51, 51],
      concertsPerCycle: [3, 3],
    },
    anchor: new FixedClock(Temporal.Instant.from('2028-08-31T23:30:00Z')).now(),
  });
  expect(validateSyntheticOrg(org)).toEqual([]);
  const next = byId(org.rows.season, org.handles.nextSeason);
  const { to } = seasonRange(next, org.shape.timeZone);
  const after = org.rows.event.filter(
    (e) =>
      e.productionId === org.handles.nextSeasonProduction &&
      Temporal.Instant.compare(e.startsAt, to) >= 0,
  );
  expect(after).toEqual([]);
  expect(
    org.rows.event.filter(
      (event) =>
        event.productionId === org.handles.nextSeasonProduction &&
        event.title === 'Concert',
    ),
  ).toHaveLength(3);
});

test.each(['2027-09-07T12:00:00Z', '2027-08-22T12:00:00Z'])(
  'cycles stay in season with room for exactly one rehearsal on one side of %s',
  (instant) => {
    const org = generateOrg({
      seed: 'boundary',
      shape: {
        ...PRESETS.tiny,
        concertCycles: 4,
        rehearsalsPerCycle: [12, 12],
        concertsPerCycle: [3, 3],
      },
      anchor: new FixedClock(Temporal.Instant.from(instant)).now(),
    });
    expect(validateSyntheticOrg(org)).toEqual([]);
    const { rows, shape } = org;
    for (const event of rows.event) {
      if (event.productionId === null) continue;
      const production = byId(rows.production, event.productionId);
      const season = byId(rows.season, production.seasonId);
      const { from, to } = seasonRange(season, shape.timeZone);
      expect(
        Temporal.Instant.compare(event.startsAt, from),
      ).toBeGreaterThanOrEqual(0);
      expect(Temporal.Instant.compare(event.endsAt, to)).toBeLessThanOrEqual(0);
    }
  },
);
