import { Temporal } from '@tactus/clock';
import type {
  EventStatus,
  InvitationMode,
  ProductionState,
} from '@tactus/domain';
import { firstWeekday, isAfter, wallClock } from '../calendar.ts';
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

/** Days after the last rehearsal, in the order concerts are added. */
const CONCERT_DAYS = [5, 6, 4];

/** A concert cycle's weekly rehearsals. */
interface Cycle {
  first: Temporal.PlainDate;
  rehearsals: number;
  concerts: number;
}

const week = (date: Temporal.PlainDate, n: number) => date.add({ days: 7 * n });
const earliest = (a: Temporal.PlainDate, b: Temporal.PlainDate) =>
  Temporal.PlainDate.compare(a, b) <= 0 ? a : b;
const latest = (a: Temporal.PlainDate, b: Temporal.PlainDate) =>
  Temporal.PlainDate.compare(a, b) >= 0 ? a : b;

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
 * Each season's concert cycles. A season is divided into equal slots, one per cycle. In the current
 * season, the cycle of the anchor's slot is moved so that the anchor falls inside it, and the others
 * are kept clear of it, so the next tracked event is always one of its rehearsals.
 */
function placeCycles(
  ctx: StageContext,
  seasons: readonly SeasonRow[],
  current: number,
) {
  const { shape, anchor, rng } = ctx;
  const { weekday, start, minutes } = shape.rehearsal;
  const startOf = (date: Temporal.PlainDate) =>
    wallClock(date, start, shape.timeZone);
  const slot = Math.floor(52 / shape.concertCycles);

  // The first rehearsal day that starts after the anchor.
  let nextDay = firstWeekday(localToday(ctx), weekday);
  if (!isAfter(startOf(nextDay), anchor)) nextDay = week(nextDay, 1);
  const ongoing = isAfter(startOf(week(nextDay, -1)).add({ minutes }), anchor);

  let currentCycle = 0;
  /** The end of the current season's last cycle, which the next season's cycles come after. */
  let lastRunning = nextDay;
  const cycles = seasons.map((season, s) => {
    const list: Cycle[] = Array.from(
      { length: shape.concertCycles },
      (_, k) => {
        const rehearsals = rng.int(...shape.rehearsalsPerCycle);
        const offset = k * slot + rng.int(0, slot - rehearsals - 1);
        return {
          first: week(firstWeekday(season.startsOn, weekday), offset),
          rehearsals,
          concerts: rng.int(...shape.concertsPerCycle),
        };
      },
    );
    if (s === current) {
      const days = season.startsOn.until(localToday(ctx), {
        largestUnit: 'days',
      }).days;
      currentCycle = Math.min(
        Math.floor(days / 7 / slot),
        shape.concertCycles - 1,
      );
      const running = required(list[currentCycle]);
      // At least one rehearsal already over, and at least one to come.
      const before = rng.int(ongoing ? 2 : 1, running.rehearsals - 1);
      running.first = week(nextDay, -before);
      for (let k = currentCycle - 1; k >= 0; k--) {
        const cycle = required(list[k]);
        cycle.first = earliest(
          cycle.first,
          week(required(list[k + 1]).first, -(cycle.rehearsals + 1)),
        );
      }
      for (let k = currentCycle + 1; k < list.length; k++) {
        const cycle = required(list[k]);
        const previous = required(list[k - 1]);
        cycle.first = latest(
          cycle.first,
          week(previous.first, previous.rehearsals + 1),
        );
      }
      const final = required(list.at(-1));
      lastRunning = week(final.first, final.rehearsals - 1);
    } else if (s > current) {
      // So its concerts follow theirs, and there's always a `nextProduction`.
      for (const cycle of list) {
        cycle.first = latest(cycle.first, week(lastRunning, 2));
      }
    }
    return list;
  });
  return { cycles, currentCycle, nextDay };
}

/** The first week of `cycle` whose retreat Saturday doesn't fall between the anchor and `next`. */
function retreatDay(
  ctx: StageContext,
  cycle: Cycle,
  next: Temporal.Instant,
): Temporal.PlainDate {
  const { weekday } = ctx.shape.rehearsal;
  const offset = (6 - weekday + 7) % 7 || 7;
  for (let i = 0; i < cycle.rehearsals; i++) {
    const day = week(cycle.first, i).add({ days: offset });
    const starts = wallClock(day, '10:00', ctx.shape.timeZone);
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
    /** Moves a tracked event that would come before the next rehearsal to after it. */
    const clearOfNext = (date: Temporal.PlainDate, time: string) => {
      let day = date;
      const at = () => wallClock(day, time, shape.timeZone);
      while (isAfter(at(), anchor) && !isAfter(at(), next)) day = week(day, 1);
      return day;
    };

    const gigs = rng.fork('gigs');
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
        if (ctx.profile === 'chapel') {
          // This profile rehearses on Thursday for the following Sunday.
          for (let i = 0; i < cycle.rehearsals; i++) {
            events.push(
              build.event({
                productionId: production.id,
                type: 'Concert',
                title: 'Sunday service',
                date: week(cycle.first, i).add({ days: 3 }),
                start: '10:00',
                minutes: 75,
                location: 'Chapel',
              }),
            );
          }
        }
        const last = week(cycle.first, cycle.rehearsals - 1);
        for (const days of CONCERT_DAYS.slice(0, cycle.concerts)) {
          events.push(
            build.event({
              productionId: production.id,
              type: 'Concert',
              date: last.add({ days }),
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
        const date = clearOfNext(
          season.startsOn.add({ days: gigs.int(0, 357) }),
          '18:00',
        );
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
