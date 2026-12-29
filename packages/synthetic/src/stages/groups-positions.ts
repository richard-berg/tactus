import type { InstantRange } from '@tactus/db';
import { seasonRange } from '@tactus/domain';
import { required, type GenerationStage } from './context.ts';

/**
 * The email groups, ranged by season; the open-ended Board; a Section Leader and a Section
 * Coordinator per parent section per season; and the two directors.
 */
export const groupsPositionsStage: GenerationStage = {
  name: 'groupsPositions',
  after: ['history'],
  generate(ctx) {
    const { shape, rows, rng, orgId, handles, memberships } = ctx;
    const group = (name: string) => {
      const id = ctx.newId();
      rows.personGroup.push({
        orgId,
        id,
        name,
        kind: 'manual',
        expression: null,
      });
      return id;
    };
    const member = (
      groupId: string,
      orgPersonId: string,
      validDuring: InstantRange,
    ) => {
      rows.groupMembership.push({
        orgId,
        id: ctx.newId(),
        groupId,
        groupKind: 'manual',
        orgPersonId,
        validDuring,
      });
    };
    const position = (
      name: string,
      category: string,
      maxHolders: number | null,
    ) => {
      const id = ctx.newId();
      rows.position.push({ orgId, id, name, category, maxHolders });
      return id;
    };
    const hold = (
      positionId: string,
      orgPersonId: string,
      validDuring: InstantRange,
    ) => {
      rows.positionHolder.push({
        orgId,
        id: ctx.newId(),
        positionId,
        orgPersonId,
        validDuring,
      });
    };

    const chorus = group('Chorus Emails');
    const social = group('Social Emails');
    const board = group('Board');
    const leader = position('Section Leader', 'Section', null);
    const coordinator = position('Section Coordinator', 'Section', null);
    const artistic = position('Artistic Director', 'Staff', 1);
    const executive = position('Executive Director', 'Staff', 1);

    const linked = new Set(
      rows.orgPerson.filter((p) => p.personId !== null).map((p) => p.id),
    );
    const parents = rows.section.filter((s) => s.parentSectionId === null);
    const parentOf = new Map(
      rows.section.map((s) => [s.id, s.parentSectionId ?? s.id]),
    );
    for (const season of rows.season) {
      const singers = memberships.filter((m) => m.seasonId === season.id);
      if (singers.length === 0) continue;
      const { from, to } = seasonRange(season, shape.timeZone);
      const open = season.id === handles.currentSeason;
      const range = { from, to: open ? null : to };
      for (const [groupId, share] of [
        [chorus, shape.groups.chorusEmails],
        [social, shape.groups.socialEmails],
      ] as const) {
        const count = Math.round(share * singers.length);
        for (const { orgPersonId } of rng.sample(singers, count)) {
          member(groupId, orgPersonId, range);
        }
      }
      for (const parent of parents) {
        const section = singers
          .filter((m) => parentOf.get(m.sectionId) === parent.id)
          .map((m) => m.orgPersonId);
        if (section.length === 0) continue;
        // A leader can sign in, if anyone in the section can.
        const withAccount = section.filter((id) => linked.has(id));
        const first = rng.pick(withAccount.length > 0 ? withAccount : section);
        const others = section.filter((id) => id !== first);
        hold(leader, first, range);
        hold(coordinator, others.length > 0 ? rng.pick(others) : first, range);
        if (open && linked.has(first)) handles.sectionLeader ??= first;
      }
    }

    const sang = new Set(memberships.map((m) => m.orgPersonId));
    // Current members outside the regular voice sections, including any cover pool.
    const staff = [
      ...new Set(
        rows.roleAssignment
          .filter(
            (r) =>
              r.role === 'member' &&
              r.validDuring.to === null &&
              !sang.has(r.orgPersonId),
          )
          .map((r) => r.orgPersonId),
      ),
    ];
    const current = required(
      rows.season.find((s) => s.id === handles.currentSeason),
    );
    const singers = memberships
      .filter((m) => m.seasonId === current.id)
      .map((m) => m.orgPersonId);
    const since = {
      from: seasonRange(current, shape.timeZone).from,
      to: null,
    };
    if (
      ctx.profile === 'professional' ||
      ctx.profile === 'partners' ||
      ctx.profile === 'children'
    ) {
      const id = group(
        ctx.profile === 'professional'
          ? 'Substitutes'
          : ctx.profile === 'partners'
            ? 'Session Volunteers'
            : 'Family Contacts',
      );
      for (const person of staff.slice(shape.admins)) member(id, person, since);
    }
    const seats = rng.sample([...staff, ...singers], shape.groups.boardSize);
    for (const orgPersonId of seats) member(board, orgPersonId, since);

    const start = {
      from: seasonRange(required(rows.season[0]), shape.timeZone).from,
      to: null,
    };
    const director = required(staff[0]);
    hold(executive, director, start);
    hold(artistic, staff[1] ?? director, start);
  },
};
