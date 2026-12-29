import { Temporal } from '@tactus/clock';
import type {
  EventStatus,
  InvitationMode,
  ProductionState,
} from '@tactus/domain';
import {
  firstWeekday,
  isAfter,
  rehearsalWindow,
  wallClock,
} from '../calendar.ts';
import {
  localToday,
  required,
  type GenerationStage,
  type StageContext,
} from './context.ts';
import type { SyntheticRows } from '../types.ts';

type EventRow = SyntheticRows['event'][number];
type ProductionRow = SyntheticRows['production'][number];
type SeasonRow = SyntheticRows['season'][number];

const EVENT_TYPES = [
  ['Rehearsal', '#2f7ea8', true, 'rsvp'],
  ['Concert', '#b03a5b', true, 'must_attend'],
  ['Gig', '#c77d1a', true, 'may_apply'],
  ['Social Event', '#3d8b5f', false, 'rsvp'],
  ['Meeting', '#6b6b6b', false, 'calendar_only'],
  ['Board Dates', '#4a4a8a', false, 'calendar_only'],
] as const satisfies readonly (readonly [
  string,
  string,
  boolean,
  InvitationMode,
])[];
type EventTypeName = (typeof EVENT_TYPES)[number][0];

/** A concert cycle's weekly rehearsals. */
interface Cycle {
  first: Temporal.PlainDate;
  rehearsals: number;
  concerts: number;
}

const week = (date: Temporal.PlainDate, n: number) => date.add({ days: 7 * n });
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function builder(ctx: StageContext) {
  const { orgId, shape, rows } = ctx;
  const types = new Map<EventTypeName, string>();
  for (const [name, color, tracksAttendance, mode] of EVENT_TYPES) {
    const id = ctx.newId();
    types.set(name, id);
    rows.eventType.push({
      orgId,
      id,
      name,
      color,
      tracksAttendance,
      defaultWeight: '1.00',
      defaultInvitationMode: mode,
    });
  }
  const zone = wallClock(
    localToday(ctx),
    '12:00',
    shape.timeZone,
  ).toZonedDateTimeISO(shape.timeZone).timeZoneId;

  const production = (
    season: SeasonRow,
    name: string,
    state: ProductionState,
  ): ProductionRow => {
    const row = {
      orgId,
      id: ctx.newId(),
      ensembleId: required(rows.ensemble[0]).id,
      seasonId: season.id,
      name,
      state,
      cancelledAt: null,
      invitationModeOverride: null,
      custom: {},
    };
    rows.production.push(row);
    return row;
  };

  const event = (input: {
    productionId: string | null;
    type: EventTypeName;
    title?: string;
    date: Temporal.PlainDate;
    start: string;
    minutes: number;
    callMinutes?: number;
    location?: string;
    status?: EventStatus;
    weight?: string;
  }): EventRow => {
    const startsAt = wallClock(input.date, input.start, shape.timeZone);
    const row = {
      orgId,
      id: ctx.newId(),
      productionId: input.productionId,
      eventTypeId: required(types.get(input.type)),
      title: input.title ?? input.type,
      startsAt,
      endsAt: startsAt.add({ minutes: input.minutes }),
      timeZone: zone,
      allDay: false,
      startDate: null,
      endDate: null,
      callAt:
        input.callMinutes === undefined
          ? null
          : startsAt.subtract({ minutes: input.callMinutes }),
      location: input.location ?? null,
      status: input.status ?? 'scheduled',
      public: input.type === 'Concert',
      weightOverride: input.weight ?? null,
      invitationModeOverride: null,
      scheduleChangedAt: null,
      custom: {},
    };
    rows.event.push(row);
    return row;
  };
  return { production, event };
}

/**
 * Prefer the anchor's slot, but leave enough room to finish all the cycles
 * in their season. At an annual boundary the rehearsal handles can require
 * crossing it: keep those rehearsals and make space in the adjacent season.
 */
function placeCycles(
  ctx: StageContext,
  seasons: readonly SeasonRow[],
  current: number,
) {
  const { shape, anchor, rng } = ctx;
  const { weekday } = shape.rehearsal;
  const slot = Math.floor(52 / shape.concertCycles);
  const { nextDay, ongoing } = rehearsalWindow(
    anchor,
    shape.timeZone,
    shape.rehearsal,
  );

  let currentCycle = 0;
  const cycles = seasons.map((season, s) => {
    const first = firstWeekday(season.startsOn, weekday);
    const list = Array.from({ length: shape.concertCycles }, (_, k) => {
      const rehearsals = rng.int(...shape.rehearsalsPerCycle);
      return {
        offset: k * slot + rng.int(0, slot - rehearsals - 1),
        rehearsals,
        concerts: rng.int(...shape.concertsPerCycle),
      };
    });
    if (s === current) {
      // One week includes a rehearsal and up to six days for the concerts.
      // Packing the other cycles back to back gives each cycle its legal window.
      const weeks = Math.floor((first.until(season.endsOn).days + 1) / 7);
      const spare = weeks - list.reduce((n, c) => n + c.rehearsals, 0);
      let used = 0;
      const windows = list.map((cycle) => {
        const min = used;
        used += cycle.rehearsals;
        return { min, max: min + spare };
      });
      const days = season.startsOn.until(localToday(ctx)).days;
      const preferred = Math.min(Math.floor(days / 7 / slot), list.length - 1);
      const next = first.until(nextDay).days / 7;
      const needed = ongoing ? 2 : 1;
      // Prefer the anchor's usual slot. In a packed season the neighbouring
      // cycle may be the only one with room for both rehearsal handles.
      const fits = (cycle: (typeof list)[number], k: number) => {
        const { min, max } = required(windows[k]);
        return min + needed <= next && next <= max + cycle.rehearsals - 1;
      };
      currentCycle = fits(required(list[preferred]), preferred)
        ? preferred
        : list.findIndex(fits);
      if (currentCycle < 0) {
        // An overnight rehearsal can fall between two fully packed cycles.
        // Keep the earlier rehearsals in season and use the partial final
        // week for concerts. Only an opening anchor needs an earlier start.
        currentCycle = Math.max(
          0,
          windows.findLastIndex(({ min }) => min + needed <= next),
        );
      }
      const running = required(list[currentCycle]);
      const before = rng.int(needed, running.rehearsals - 1);
      const { min, max } = required(windows[currentCycle]);
      running.offset = clamp(
        clamp(next - before, min, max),
        next - running.rehearsals + 1,
        next - needed,
      );
      // Keep a free week between cycles wherever the season allows it.
      for (let k = currentCycle - 1; k >= 0; k--) {
        const cycle = required(list[k]);
        const latest = required(list[k + 1]).offset - cycle.rehearsals - 1;
        cycle.offset = Math.max(
          required(windows[k]).min,
          Math.min(cycle.offset, latest),
        );
      }
      for (let k = currentCycle + 1; k < list.length; k++) {
        const cycle = required(list[k]);
        const previous = required(list[k - 1]);
        const earliest = previous.offset + previous.rehearsals + 1;
        cycle.offset = Math.min(
          required(windows[k]).max,
          Math.max(cycle.offset, earliest),
        );
      }
    }
    return list.map(({ offset, rehearsals, concerts }) => ({
      first: week(first, offset),
      rehearsals,
      concerts,
    }));
  });
  // Even at a season boundary, the next production can start only once
  // the previous one's rehearsal weeks (including concerts) are over.
  const ordered = cycles.flat();
  const running = current * shape.concertCycles + currentCycle;
  for (let i = running - 1; i >= 0; i--) {
    const cycle = required(ordered[i]);
    const limit = week(required(ordered[i + 1]).first, -cycle.rehearsals);
    if (Temporal.PlainDate.compare(cycle.first, limit) > 0) cycle.first = limit;
  }
  for (let i = running + 1; i < ordered.length; i++) {
    const cycle = required(ordered[i]);
    const previous = required(ordered[i - 1]);
    const limit = week(previous.first, previous.rehearsals);
    if (Temporal.PlainDate.compare(cycle.first, limit) < 0) cycle.first = limit;
  }
  return { cycles, currentCycle, nextDay };
}

/** Pick a Saturday in this cycle's rehearsal weeks, outside the gap before `next`. */
function retreatDay(
  ctx: StageContext,
  cycle: Cycle,
  next: Temporal.Instant,
): Temporal.PlainDate {
  const saturday = firstWeekday(cycle.first, 6);
  // Prefer the first Saturday after opening day. If the cycle starts on
  // Saturday, try opening day last instead of entering the next cycle.
  const preferred = saturday.equals(cycle.first) ? 1 : 0;
  for (let i = 0; i < cycle.rehearsals; i++) {
    const day = week(saturday, (preferred + i) % cycle.rehearsals);
    const starts = wallClock(day, '10:00', ctx.shape.timeZone);
    if (
      !starts.toZonedDateTimeISO(ctx.shape.timeZone).toPlainDate().equals(day)
    )
      continue;
    if (!isAfter(starts, ctx.anchor) || isAfter(starts, next)) return day;
  }
  throw new Error('no week of the cycle can hold the retreat');
}

export const scheduleStage: GenerationStage = {
  name: 'schedule',
  after: ['structure'],
  generate(ctx) {
    const { shape, rows, rng, anchor, handles } = ctx;
    const build = builder(ctx);
    const { start, minutes } = shape.rehearsal;
    const seasons = rows.season;
    const current = seasons.findIndex((s) => s.id === handles.currentSeason);
    const { cycles, currentCycle, nextDay } = placeCycles(
      ctx,
      seasons,
      current,
    );
    const next = wallClock(nextDay, start, shape.timeZone);
    const ended = (row: EventRow) => !isAfter(row.endsAt, anchor);
    const beforeNext = (at: Temporal.Instant) =>
      isAfter(at, anchor) && !isAfter(at, next);
    const gigs = rng.fork('gigs');
    // A skipped local date can resolve to the same instant as the following day.
    const occupied = new Set<bigint>();
    if (start === '18:00' || start === '19:30') {
      for (const cycle of cycles.flat()) {
        for (let i = 0; i < cycle.rehearsals; i++) {
          const at = wallClock(week(cycle.first, i), start, shape.timeZone);
          occupied.add(at.epochNanoseconds);
        }
      }
    }
    // Preserve each draw and its preferred weekday when possible. A collision
    // moves just that gig, without changing the stream for later productions.
    const gigDay = (season: SeasonRow) => {
      let day = season.startsOn.add({ days: gigs.int(0, 357) });
      for (let i = 0; i < 366; i++) {
        if (Temporal.PlainDate.compare(day, season.endsOn) > 0)
          day = season.startsOn;
        const at = wallClock(day, '18:00', shape.timeZone);
        if (beforeNext(at)) day = week(day, 1);
        else if (
          occupied.has(at.epochNanoseconds) ||
          !at.toZonedDateTimeISO(shape.timeZone).toPlainDate().equals(day)
        )
          day = day.add({ days: 1 });
        else {
          occupied.add(at.epochNanoseconds);
          return day;
        }
      }
      throw new Error('no free gig date in the season');
    };
    // Concerts normally follow the last rehearsal. At the end of a season
    // the cycle can have a post-concert rehearsal, even in the next season.
    const concertDates = (
      season: SeasonRow,
      cycle: Cycle,
      rehearsals: readonly EventRow[],
    ) => {
      const last = week(cycle.first, cycle.rehearsals - 1);
      const finalDay = required(rehearsals.at(-1))
        .startsAt.toZonedDateTimeISO(shape.timeZone)
        .toPlainDate();
      const dates: Temporal.PlainDate[] = [];
      const tryDate = (day: Temporal.PlainDate) => {
        const at = wallClock(day, '19:30', shape.timeZone);
        if (
          beforeNext(at) ||
          occupied.has(at.epochNanoseconds) ||
          !at.toZonedDateTimeISO(shape.timeZone).toPlainDate().equals(day)
        )
          return;
        occupied.add(at.epochNanoseconds);
        dates.push(day);
      };
      for (const days of [5, 6, 4, 3, 2, 1]) {
        const day = last.add({ days });
        if (
          Temporal.PlainDate.compare(day, season.endsOn) <= 0 &&
          Temporal.PlainDate.compare(day, finalDay) > 0
        )
          tryDate(day);
        if (dates.length === cycle.concerts) break;
      }
      const [minimum] = shape.concertsPerCycle;
      if (dates.length < minimum) {
        const booked = new Set(
          rehearsals.map((e) =>
            e.startsAt
              .toZonedDateTimeISO(shape.timeZone)
              .toPlainDate()
              .toString(),
          ),
        );
        for (
          let day = season.endsOn;
          dates.length < minimum;
          day = day.subtract({ days: 1 })
        ) {
          if (Temporal.PlainDate.compare(day, season.startsOn) < 0)
            throw new Error('no concert date in the season');
          if (!booked.has(day.toString())) tryDate(day);
        }
      }
      return dates;
    };
    const standalone = rng.fork('standalone');
    const running: EventRow[] = [];
    for (const [s, season] of seasons.entries()) {
      const upcoming = s > current;
      const list = required(cycles[s]);
      const retreatCycles = list.map((_, k) => k);
      // The running cycle only if there's no other.
      if (s === current) {
        retreatCycles.splice(currentCycle, 1);
        retreatCycles.push(currentCycle);
      }
      const retreats = new Set(retreatCycles.slice(0, shape.retreatsPerSeason));

      for (const [k, cycle] of list.entries()) {
        const production = build.production(
          season,
          `${season.name} Concert ${String(k + 1)}`,
          upcoming ? 'proposed' : 'confirmed',
        );
        const second = rows.ensemble[1];
        if (second && k % 2 === 1) production.ensembleId = second.id;
        const events: EventRow[] = [];
        for (let i = 0; i < cycle.rehearsals; i++) {
          events.push(
            build.event({
              productionId: production.id,
              type: 'Rehearsal',
              date: week(cycle.first, i),
              start,
              minutes,
              location: 'Synthetic Rehearsal Hall',
            }),
          );
        }
        const dates = concertDates(season, cycle, events);
        if (ctx.profile === 'chapel') {
          // Use in-season Sundays after Thursday rehearsals, keeping the
          // next rehearsal first among tracked events after the anchor.
          for (let i = 0; i < cycle.rehearsals; i++) {
            const date = week(cycle.first, i).add({ days: 3 });
            if (
              Temporal.PlainDate.compare(date, season.startsOn) < 0 ||
              Temporal.PlainDate.compare(date, season.endsOn) > 0 ||
              beforeNext(wallClock(date, '10:00', shape.timeZone))
            )
              continue;
            events.push(
              build.event({
                productionId: production.id,
                type: 'Concert',
                title: 'Sunday service',
                date,
                start: '10:00',
                minutes: 75,
                location: 'Chapel',
              }),
            );
          }
        }
        for (const date of dates) {
          events.push(
            build.event({
              productionId: production.id,
              type: 'Concert',
              date,
              start: '19:30',
              minutes: 120,
              callMinutes: 60,
              location: 'Synthetic Concert Hall',
            }),
          );
        }
        if (retreats.has(k)) {
          const row = build.event({
            productionId: production.id,
            type: 'Rehearsal',
            title: 'Retreat',
            date: retreatDay(ctx, cycle, next),
            start: '10:00',
            minutes: 420,
            weight: '2.00',
          });
          events.push(row);
          if (s === current) handles.retreat ??= row.id;
        }
        if (s === current && k === currentCycle) {
          handles.currentProduction = production.id;
          running.push(...events);
        }
        if (!upcoming && events.every(ended)) production.state = 'completed';
        if (upcoming) handles.nextSeasonProduction ??= production.id;
      }

      for (let j = 0; j < shape.gigs; j++) {
        const date = gigDay(season);
        const cancelled = gigs.chance(0.05);
        const production = build.production(
          season,
          `${season.name} Gig ${String(j + 1)}`,
          upcoming ? 'polling' : 'confirmed',
        );
        const row = build.event({
          productionId: production.id,
          type: 'Gig',
          date,
          start: '18:00',
          minutes: 120,
          callMinutes: 30,
          location: 'Synthetic Venue',
          status: upcoming ? 'tentative' : 'scheduled',
        });
        if (!upcoming && ended(row)) {
          production.state = cancelled ? 'cancelled' : 'completed';
          if (cancelled) {
            row.status = 'cancelled';
            production.cancelledAt = row.startsAt.subtract({ hours: 7 * 24 });
          }
        }
      }

      for (let j = 0; j < shape.standaloneEventsPerSeason; j++) {
        build.event({
          productionId: null,
          type: standalone.pick(['Social Event', 'Meeting', 'Board Dates']),
          date: season.startsOn.add({ days: standalone.int(0, 364) }),
          start: '18:00',
          minutes: 90,
        });
      }
    }

    const rehearsal = required(
      rows.eventType.find((t) => t.name === 'Rehearsal'),
    ).id;
    const isPlainRehearsal = (e: EventRow) =>
      e.eventTypeId === rehearsal && e.weightOverride === null && ended(e);
    const inCurrent = running.filter(isPlainRehearsal);
    const pastRehearsal = required(inCurrent.at(-1));
    handles.pastRehearsal = pastRehearsal.id;
    handles.nextRehearsal = required(
      running.find(
        (e) => e.startsAt.equals(next) && e.eventTypeId === rehearsal,
      ),
    ).id;

    // At least one past rehearsal is always cancelled, the current production's if it can spare one.
    const past = rows.event.filter(
      (e) => isPlainRehearsal(e) && e.id !== pastRehearsal.id,
    );
    const forced = required(inCurrent.length > 1 ? inCurrent[0] : past.at(-1));
    handles.cancelledEvent = forced.id;
    const cancellations = rng.fork('cancellations');
    for (const row of past) {
      if (cancellations.chance(shape.cancelledEventRate) || row === forced) {
        row.status = 'cancelled';
      }
    }

    handles.pastProduction = required(
      rows.production.find((p) => p.state === 'completed'),
    ).id;
    const anchors = new Map<string, Temporal.Instant>();
    for (const e of rows.event) {
      if (e.productionId === null || e.status === 'cancelled') continue;
      const known = anchors.get(e.productionId);
      if (!known || isAfter(e.startsAt, known)) {
        anchors.set(e.productionId, e.startsAt);
      }
    }
    const mine = required(anchors.get(required(handles.currentProduction)));
    const [following] = [...anchors]
      .filter(([, at]) => isAfter(at, mine))
      .sort(([, a], [, b]) => Temporal.Instant.compare(a, b));
    handles.nextProduction = required(following)[0];
  },
};
