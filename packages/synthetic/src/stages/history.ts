import type { InstantRange } from '@tactus/db';
import { seasonRange, type OrgRole } from '@tactus/domain';
import { required, type GenerationStage } from './context.ts';

const NIL = '00000000-0000-0000-0000-000000000000';

/**
 * A section assignment and a `member` role per singer per season, both open-ended in the current
 * one; open `member` roles for non-singers, and `org_admin` for the admins.
 */
export const historyStage: GenerationStage = {
  name: 'history',
  after: ['people'],
  generate(ctx) {
    const { shape, rows, orgId } = ctx;
    const ensembleId = required(rows.ensemble[0]).id;
    const role = (
      orgPersonId: string,
      name: OrgRole,
      validDuring: InstantRange,
    ) => {
      rows.roleAssignment.push({
        orgId,
        id: ctx.newId(),
        orgPersonId,
        role: name,
        scopeGroupId: null,
        productionId: null,
        scopeKey: NIL,
        validDuring,
      });
    };
    const ranges = new Map(
      rows.season.map((season) => {
        const { from, to } = seasonRange(season, shape.timeZone);
        const open = season.id === ctx.handles.currentSeason;
        return [season.id, { from, to: open ? null : to }];
      }),
    );
    const sing = (
      orgPersonId: string,
      sectionId: string,
      validDuring: InstantRange,
    ) => {
      rows.sectionAssignment.push({
        orgId,
        id: ctx.newId(),
        orgPersonId,
        ensembleId,
        sectionId,
        validDuring,
      });
      role(orgPersonId, 'member', validDuring);
    };
    for (const { seasonId, orgPersonId, sectionId } of ctx.memberships) {
      sing(orgPersonId, sectionId, required(ranges.get(seasonId)));
    }

    const second = rows.ensemble[1];
    if (second) {
      const section = required(
        rows.section.find((s) => s.ensembleId === second.id),
      );
      for (const [i, m] of ctx.memberships.entries()) {
        if (i % 4 !== 0 && m.orgPersonId !== ctx.handles.member) continue;
        rows.sectionAssignment.push({
          orgId,
          id: ctx.newId(),
          orgPersonId: m.orgPersonId,
          ensembleId: second.id,
          sectionId: section.id,
          validDuring: required(ranges.get(m.seasonId)),
        });
      }
    }

    const first = required(rows.season[0]);
    const start = required(ranges.get(first.id)).from;
    const singers = new Set(ctx.memberships.map((m) => m.orgPersonId));
    const alum = required(ctx.handles.alum);
    if (!singers.has(alum)) {
      // Preserve the alum handle without displacing any returning singer.
      const previous = seasonRange(
        {
          startsOn: first.startsOn.subtract({ years: 1 }),
          endsOn: first.startsOn.subtract({ days: 1 }),
        },
        shape.timeZone,
      );
      sing(alum, required(ctx.memberships[0]).sectionId, previous);
      singers.add(alum);
    }
    const nonSingers = rows.orgPerson.filter((p) => !singers.has(p.id));
    for (const { id } of nonSingers) {
      role(id, 'member', { from: start, to: null });
    }
    for (const { id } of nonSingers.slice(0, shape.admins)) {
      role(id, 'org_admin', { from: start, to: null });
    }
  },
};
