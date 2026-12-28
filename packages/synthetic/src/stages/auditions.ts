import { Temporal } from '@tactus/clock';
import { seasonRange } from '@tactus/domain';
import { isAfter } from '../calendar.ts';
import { SYNTHETIC_SENSITIVE_PREFIX } from '../constants.ts';
import {
  pickShare,
  required,
  type GenerationStage,
  type StageContext,
} from './context.ts';
import { addPerson } from './people.ts';

const NOTES = [
  'steady pitch, reads well',
  'warm tone, needs work on sight-reading',
  'asked about the rehearsal schedule',
  'strong blend, limited upper range',
];

/** Each season's singers who never sang before it; none for the first season or the next. */
function newSingers(ctx: StageContext) {
  const seen = new Set<string>();
  return ctx.rows.season.map((season, i) => {
    const singers = ctx.memberships.filter((m) => m.seasonId === season.id);
    const added = singers.filter((m) => !seen.has(m.orgPersonId));
    for (const { orgPersonId } of singers) seen.add(orgPersonId);
    return i === 0 ? [] : added;
  });
}

/**
 * Each season's auditions: an accepted one for every singer new to the season after it, and others
 * (by `outcomeMix`) by applicants who never join, who are new OrgPersons. Every date is before the
 * following season starts, and not after the anchor. It runs after `history`, so the applicants
 * get no role.
 */
export const auditionsStage: GenerationStage = {
  name: 'auditions',
  after: ['people', 'history', 'definitions'],
  generate(ctx) {
    const { shape, rows, rng, orgId, anchor, handles } = ctx;
    const { acceptRate, outcomeMix } = shape.auditions;
    const slug = required(rows.org[0]).slug;
    const ensembleId = required(rows.ensemble[0]).id;
    const leaves = rows.section.filter((s) => s.parentSectionId !== null);
    const sings =
      leaves.length > 0
        ? leaves
        : rows.section.filter((s) => s.ensembleId === ensembleId);
    const profiles = rng.fork('profiles');
    const links = rng.fork('links');
    const stage = (category: string) =>
      required(rows.auditionStageDef.find((d) => d.category === category)).id;
    const joining = newSingers(ctx);
    const current = rows.season.findIndex(
      (s) => s.id === handles.currentSeason,
    );

    for (const [s, season] of rows.season.slice(0, current + 1).entries()) {
      const { from, to } = seasonRange(season, shape.timeZone);
      // Whole hours from the season's start, before it ends and by the anchor.
      const end = isAfter(to, anchor) ? anchor : to.subtract({ hours: 1 });
      const hours = Math.floor(
        (end.epochMilliseconds - from.epochMilliseconds) / 3_600_000,
      );
      const audition = (
        orgPersonId: string,
        category: string,
        sectionId: string,
      ) => {
        const inquired = rng.int(0, Math.floor(hours / 2));
        const scheduled = inquired + rng.int(0, Math.floor(hours - inquired));
        const at = (n: number): Temporal.Instant => from.add({ hours: n });
        rows.audition.push({
          orgId,
          id: ctx.newId(),
          orgPersonId,
          ensembleId,
          seasonId: season.id,
          auditionStageDefId: stage(category),
          sectionId,
          inquiredAt: at(inquired),
          scheduledAt: at(scheduled),
          auditionNotes: `${SYNTHETIC_SENSITIVE_PREFIX}${rng.pick(NOTES)}`,
        });
      };

      const accepted = joining[s + 1] ?? [];
      for (const { orgPersonId, sectionId } of accepted) {
        audition(orgPersonId, 'accepted', sectionId);
      }
      // The current season has accepted nobody yet, so it expects as many as last time.
      const base = s === current ? (joining[s]?.length ?? 0) : accepted.length;
      const others = Math.max(
        s === current ? 1 : 0,
        Math.round((base * (1 - acceptRate)) / acceptRate),
      );
      for (let i = 0; i < others; i++) {
        const id = ctx.newId();
        addPerson(ctx, profiles, {
          id,
          number: rows.orgPerson.length + 1,
          linked: links.chance(shape.linkedRate),
          slug,
        });
        const outcome = pickShare(rng, [
          ['waitlisted', outcomeMix.waitlisted],
          ['declined', outcomeMix.declined],
          ['withdrawn', outcomeMix.withdrawn],
        ]);
        audition(id, outcome, rng.pick(sings).id);
        if (s === current) handles.applicant ??= id;
      }
    }
  },
};
