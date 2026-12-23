import type {
  AttendanceCategory,
  AuditionCategory,
  RosterCategory,
} from '@tactus/domain';
import type { GenerationStage } from './context.ts';

const ROSTER_STATES: readonly (readonly [string, string, RosterCategory])[] = [
  ['Yes', '#3d8b5f', 'on_roster'],
  ['Partial', '#c77d1a', 'on_roster'],
  ['Maybe', '#2f7ea8', 'candidate'],
  ['No', '#6b6b6b', 'off_roster'],
];

/** The org's leave value: the `definitions` seed step names it in `org_settings`. */
export const LEAVE_VALUE = 'Leave';

/** Name, color, category, credit, and whether the debrief flags it (ADR-024, R2). */
const ATTENDANCE_VALUES: readonly (readonly [
  string,
  string,
  AttendanceCategory,
  string | null,
  boolean,
])[] = [
  ['Present', '#3d8b5f', 'present', '1.000', false],
  ['Late', '#c77d1a', 'partial', '0.500', true],
  // At retreats only.
  ['Partial', '#8e5bb5', 'partial', '0.500', false],
  ['Absent', '#b03a5b', 'absent', '0.000', false],
  ['Excused', '#6b6b6b', 'excused', null, false],
  [LEAVE_VALUE, '#4a4a8a', 'excused', null, false],
];

const AUDITION_STAGES: readonly (readonly [string, AuditionCategory])[] = [
  ['Inquiry', 'inquiry'],
  ['Scheduled', 'scheduled'],
  ['Auditioned', 'auditioned'],
  ['Accepted', 'accepted'],
  ['Waitlisted', 'waitlisted'],
  ['Declined', 'declined'],
  ['Withdrawn', 'withdrawn'],
];

/** The org-named states, values, and stages the participation stages use. */
export const definitionsStage: GenerationStage = {
  name: 'definitions',
  after: ['org'],
  generate(ctx) {
    const { orgId, rows } = ctx;
    ROSTER_STATES.forEach(([name, color, category], i) => {
      const id = ctx.newId();
      rows.rosterStateDef.push({
        orgId,
        id,
        name,
        color,
        sortOrder: i + 1,
        category,
      });
    });
    ATTENDANCE_VALUES.forEach(
      ([name, color, category, credit, flagInDebrief], i) => {
        rows.attendanceValueDef.push({
          orgId,
          id: ctx.newId(),
          name,
          color,
          sortOrder: i + 1,
          category,
          credit,
          flagInDebrief,
        });
      },
    );
    AUDITION_STAGES.forEach(([name, category], i) => {
      rows.auditionStageDef.push({
        orgId,
        id: ctx.newId(),
        name,
        sortOrder: i + 1,
        category,
      });
    });
  },
};
