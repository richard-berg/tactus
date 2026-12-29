import { z } from 'zod';
import { ABSENCE_KINDS, PolicyEvaluation } from '../attendance-policy.ts';
import { PersonRef, PreRehearsalDashboard } from './pre-rehearsal.ts';

const sectionId = PersonRef.shape.sectionId;
const count = z.int().nonnegative();
const counts = z.record(z.string(), count);
const points = PolicyEvaluation.shape.people.element.shape.pointsTotal;
const step = z.object({
  position: z.int().positive(),
  name: z.string(),
  /** The final step in the configured ladder, even when only some steps appear. */
  isHighest: z.boolean().optional(),
});

export const RehearsalDebrief = z.object({
  asOf: z.iso.datetime(),
  event: PreRehearsalDashboard.shape.event.extend({ weight: points }),
  scope: PolicyEvaluation.shape.scope,
  sections: PreRehearsalDashboard.shape.sections,
  tonight: z.object({
    columns: z.array(
      z.object({
        key: z.string(),
        kind: z.enum(['attended', 'absent', 'excused', 'flagged']),
        attendanceValueDefId: z.uuid().nullable(),
        label: z.string(),
      }),
    ),
    rows: z.array(z.object({ sectionId, counts })),
    totals: counts,
  }),
  /** Localized explanation when unscored absences appear only in the counts. */
  absenceNotice: z.string().nullable(),
  absences: z.array(
    PersonRef.extend({
      kind: z.enum(ABSENCE_KINDS),
      unmarked: z.boolean(),
      points,
      pointsAfter: points,
      step: step.nullable(),
    }),
  ),
  guidance: z.array(step.extend({ guidance: z.string() })),
  hasUnmarked: z.boolean(),
  flagged: z.array(
    z.object({
      attendanceValueDefId: z.uuid(),
      name: z.string(),
      people: z.array(PersonRef),
    }),
  ),
  unexpectedMarks: z.array(PersonRef.extend({ valueName: z.string() })),
  production: z.object({
    spanStart: z.iso.datetime(),
    spanEnd: z.iso.datetime(),
    rows: z.array(z.object({ sectionId, onRoster: count, atRisk: count })),
    onRosterTotal: count,
    candidates: z.array(PersonRef),
    atRisk: z.array(
      PersonRef.extend({
        pointsTotal: points,
        pointsSoFar: points,
        flaggedCount: count,
        step: step.nullable(),
      }),
    ),
    atRiskThreshold: PolicyEvaluation.shape.atRisk.shape.threshold,
    atRiskCountsProjected: z.boolean(),
  }),
});
export type RehearsalDebrief = z.infer<typeof RehearsalDebrief>;
