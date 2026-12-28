import type { SeededOrg } from '@tactus/synthetic';
import type { Overlay } from './overlay.ts';
import type { AudienceWorld } from './reference.ts';

export function worldFromSynthetic(
  org: SeededOrg,
  overlay: Overlay,
): AudienceWorld {
  if (org.orgId !== overlay.orgId)
    throw new Error('Unexpected synthetic tenant');
  const t = org.rows;
  const added = overlay.tables;
  const tenant = t.org.find((o) => o.id === org.orgId);
  if (!tenant) throw new Error('Missing synthetic tenant');
  return {
    orgId: org.orgId,
    anchor: org.anchor,
    timeZone: tenant.timeZone,
    seasonStarts: t.season.map((s) => s.startsOn),
    absenceRounding: overlay.absenceRounding,
    tables: {
      orgPerson: t.orgPerson.map((row) => ({
        ...row,
        ...added.orgPerson.find((p) => p.id === row.id),
      })),
      section: t.section,
      sectionAssignment: t.sectionAssignment,
      groupMembership: t.groupMembership,
      positionHolder: t.positionHolder,
      roleAssignment: [...t.roleAssignment, ...added.roleAssignment],
      production: [...t.production, ...added.production],
      event: [...t.event, ...added.event],
      eventType: t.eventType,
      rosterEntry: t.rosterEntry,
      rosterStateDef: t.rosterStateDef,
      rosterEventOverride: [
        ...t.rosterEventOverride,
        ...added.rosterEventOverride,
      ],
      productionSectionOverride: [
        ...t.productionSectionOverride,
        ...added.productionSectionOverride,
      ],
      rsvp: t.rsvp,
      attendance: t.attendance,
      attendanceValueDef: t.attendanceValueDef,
      audition: t.audition,
      auditionStageDef: t.auditionStageDef,
      customFieldDef: added.customFieldDef,
    },
  };
}
