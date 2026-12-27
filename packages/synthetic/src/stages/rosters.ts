import { seasonRange } from '@tactus/domain';
import { isAfter } from '../calendar.ts';
import { rosterRules } from '../rosters.ts';
import { pickShare, required, type GenerationStage } from './context.ts';

const DAY = 86_400_000;

/**
 * Roster each ensemble's singers for its rehearsed productions. Some change state once.
 * Event overrides handle partial commitments and cover calls. Movable parts can change by cycle.
 */
export const rostersStage: GenerationStage = {
  name: 'rosters',
  after: ['schedule', 'definitions', 'people', 'history', 'groupsPositions'],
  generate(ctx) {
    const { shape, rows, rng, orgId, anchor, handles } = ctx;
    const state = (name: string) =>
      required(rows.rosterStateDef.find((d) => d.name === name)).id;
    const states = ['Yes', 'Partial', 'Maybe', 'No'].map(state);
    const [yes, partial, maybe, no] = states.map(required);
    const mix = shape.rosterMix;
    const initialMix = [
      [required(yes), mix.yes],
      [required(partial), mix.partial],
      [required(maybe), mix.maybe],
      [required(no), mix.no],
    ] as const;
    const rehearsal = required(
      rows.eventType.find((t) => t.name === 'Rehearsal'),
    ).id;
    const leaves = rows.section.filter((s) => s.parentSectionId !== null);
    const overrides = rng.fork('overrides');
    const sections = rng.fork('sections');

    for (const production of rows.production) {
      const events = rows.event.filter((e) => e.productionId === production.id);
      if (!events.some((e) => e.eventTypeId === rehearsal)) continue;
      const season = required(
        rows.season.find((s) => s.id === production.seasonId),
      );
      const opening = seasonRange(season, shape.timeZone).from;
      const primary = production.ensembleId === rows.ensemble[0]?.id;
      const singers = primary
        ? ctx.memberships.filter((m) => m.seasonId === season.id)
        : rows.sectionAssignment.filter(
            (a) =>
              a.ensembleId === production.ensembleId &&
              a.validDuring.from.equals(opening),
          );
      if (singers.length === 0) continue;
      const starts = events
        .map((e) => e.startsAt.epochMilliseconds)
        .sort((a, b) => a - b);
      // An event can fall just before the season, when the anchor is early in it.
      const early = required(
        events.find((e) => e.startsAt.epochMilliseconds === starts[0]),
      ).startsAt.subtract({ hours: 24 });
      const from = isAfter(opening, early) ? early : opening;
      const limit = Math.min(anchor.epochMilliseconds, required(starts.at(-1)));
      const days = Math.floor((limit - from.epochMilliseconds) / DAY);

      const entry = (
        orgPersonId: string,
        rosterStateDefId: string,
        since = from,
        to: typeof from | null = null,
      ) => {
        rows.rosterEntry.push({
          orgId,
          id: ctx.newId(),
          orgPersonId,
          productionId: production.id,
          rosterStateDefId,
          validDuring: { from: since, to },
        });
      };
      // Someone is always on the roster of `currentProduction` and of the cancelled rehearsal's
      // production, so those handles have RSVPs and marks: `member`, if they sang that season.
      const needed =
        production.id === handles.currentProduction ||
        events.some((e) => e.id === handles.cancelledEvent);
      const keeper = needed
        ? (singers.find((m) => m.orgPersonId === handles.member) ?? singers[0])
            ?.orgPersonId
        : undefined;
      for (const { orgPersonId } of singers) {
        const first = pickShare(rng, initialMix);
        const changes = rng.chance(shape.rosterChangeRate) && days >= 1;
        if (orgPersonId === keeper) entry(orgPersonId, required(yes));
        else if (changes) {
          const at = from.add({ hours: 24 * rng.int(1, days) });
          entry(orgPersonId, first, from, at);
          entry(
            orgPersonId,
            required(rng.pick(states.filter((id) => id !== first))),
            at,
          );
        } else entry(orgPersonId, first);
      }

      const partials = rows.rosterEntry.filter(
        (e) =>
          e.productionId === production.id && e.rosterStateDefId === partial,
      );
      for (const { orgPersonId, validDuring } of partials) {
        const eligible = events.filter(
          (e) =>
            e.status !== 'cancelled' &&
            !isAfter(validDuring.from, e.startsAt) &&
            (validDuring.to === null || isAfter(validDuring.to, e.startsAt)),
        );
        const count = overrides.int(0, Math.round(shape.partialOffEvents * 2));
        for (const event of overrides.sample(eligible, count)) {
          rows.rosterEventOverride.push({
            orgId,
            id: ctx.newId(),
            orgPersonId,
            eventId: event.id,
            productionId: production.id,
            category: 'off_roster',
          });
        }
      }

      if (
        ctx.profile === 'professional' &&
        production.id === handles.currentProduction
      ) {
        // A single engagement changes hands without replacing a season member.
        const subGroup = required(
          rows.personGroup.find((g) => g.name === 'Substitutes'),
        );
        const sub = required(
          rows.groupMembership.find((g) => g.groupId === subGroup.id),
        ).orgPersonId;
        const principal = required(
          singers.find((m) => m.orgPersonId !== handles.member),
        );
        const event = required(
          events.find((e) => e.id === handles.nextRehearsal),
        );
        entry(sub, required(no));
        for (const [orgPersonId, category] of [
          [principal.orgPersonId, 'off_roster'],
          [sub, 'on_roster'],
        ] as const) {
          rows.rosterEventOverride.push({
            orgId,
            id: ctx.newId(),
            orgPersonId,
            eventId: event.id,
            productionId: production.id,
            category,
          });
        }
        rows.productionSectionOverride.push({
          orgId,
          id: ctx.newId(),
          orgPersonId: sub,
          productionId: production.id,
          ensembleId: production.ensembleId,
          sectionId: principal.sectionId,
        });
      }
      if (
        !primary ||
        ctx.profile === 'quartet' ||
        ctx.profile === 'professional'
      )
        continue;
      const roster = rosterRules(rows, shape.timeZone);
      const expected = new Set(events.flatMap((e) => roster.expected(e)));
      const movers = singers.filter((m) => expected.has(m.orgPersonId));
      if (movers.length === 0) continue;
      const mover = sections.pick(movers);
      const others = leaves.filter((l) => l.id !== mover.sectionId);
      if (others.length === 0) continue;
      rows.productionSectionOverride.push({
        orgId,
        id: ctx.newId(),
        orgPersonId: mover.orgPersonId,
        productionId: production.id,
        ensembleId: production.ensembleId,
        sectionId: sections.pick(others).id,
      });
    }
  },
};
