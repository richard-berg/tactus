import { Temporal } from '@tactus/clock';
import { isAfter } from '../calendar.ts';
import { SYNTHETIC_SENSITIVE_PREFIX } from '../constants.ts';
import { rosterRules } from '../rosters.ts';
import { required, type GenerationStage } from './context.ts';

const REASONS = [
  'family commitment',
  'travel for work',
  'a course on rehearsal nights',
  'recovering from a procedure',
];

/**
 * Per season with singers, `leavesPerSeason` approved leaves, each over a rehearsal or concert its
 * singer is expected at, and one more that isn't approved: still requested in the current season,
 * else denied or withdrawn. One leave per person per season, so none overlap. `member` takes none.
 */
export const leavesStage: GenerationStage = {
  name: 'leaves',
  after: ['rosters'],
  generate(ctx) {
    const { shape, rows, rng, orgId, anchor, handles } = ctx;
    if (shape.leavesPerSeason === 0) return;
    const roster = rosterRules(rows, shape.timeZone);
    const local = (i: Temporal.Instant) =>
      i.toZonedDateTimeISO(shape.timeZone).toPlainDate();
    const events = rows.event
      .filter((e) => roster.tracked(e))
      .map((e) => ({
        date: local(e.startsAt),
        expected: new Set(roster.expected(e)),
      }));

    for (const season of rows.season) {
      const singers = ctx.memberships
        .filter(
          (m) => m.seasonId === season.id && m.orgPersonId !== handles.member,
        )
        .map((m) => m.orgPersonId);
      /** The dates of the season's events the singer is expected at. */
      const datesOf = (orgPersonId: string) =>
        events
          .filter(
            (e) =>
              e.expected.has(orgPersonId) &&
              Temporal.PlainDate.compare(e.date, season.startsOn) >= 0 &&
              Temporal.PlainDate.compare(e.date, season.endsOn) <= 0,
          )
          .map((e) => e.date);
      // Singers with something to miss first, so approved leaves cover events.
      const chosen = rng
        .sample(singers, singers.length)
        .map((orgPersonId) => ({ orgPersonId, theirs: datesOf(orgPersonId) }))
        .sort(
          (a, b) =>
            Number(a.theirs.length === 0) - Number(b.theirs.length === 0),
        )
        .slice(0, shape.leavesPerSeason + 1);
      for (const [i, { orgPersonId, theirs }] of chosen.entries()) {
        const approved = i < shape.leavesPerSeason;
        const days = 7 * rng.int(...shape.leaveWeeks);
        const latest = season.endsOn.subtract({ days: days - 1 });
        const day =
          theirs.length > 0
            ? rng.pick(theirs)
            : season.startsOn.add({
                days: rng.int(0, season.startsOn.until(latest).days),
              });
        const startsOn =
          Temporal.PlainDate.compare(day, latest) > 0 ? latest : day;
        const start = startsOn
          .toZonedDateTime({ timeZone: shape.timeZone })
          .toInstant();
        const approvedAt = (isAfter(start, anchor) ? anchor : start).subtract({
          hours: 24 * rng.int(1, 30),
        });
        const status = approved
          ? 'approved'
          : season.id === handles.currentSeason
            ? 'requested'
            : rng.pick(['denied', 'withdrawn']);
        rows.leave.push({
          orgId,
          id: ctx.newId(),
          orgPersonId,
          startsOn: required(startsOn),
          endsOn: startsOn.add({ days: days - 1 }),
          leaveReason: `${SYNTHETIC_SENSITIVE_PREFIX}${rng.pick(REASONS)}`,
          status,
          approverOrgPersonId: null,
          approvedAt: approved ? approvedAt : null,
          endedAt: null,
        });
      }
    }
  },
};
