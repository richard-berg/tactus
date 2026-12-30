import {
  compareDecimals,
  type CreateAttendanceValueDefInput,
  type ProfilePreset,
} from '@tactus/domain';
import type { z } from 'zod';
import {
  defineStage,
  subjectKey,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import { matchLeaveValue } from '../leave-value.ts';
import {
  attendanceKinds,
  attendanceValues,
  rsvpValues,
  skipped,
} from './attendance-reviews.ts';
import type { PersonGrid } from './grids.ts';
import { required } from './people.ts';
import type { ScheduleResult } from './schedule.ts';
import type { StructureResult } from './structure.ts';

const defs: CreateAttendanceValueDefInput[] = [
  { name: 'Present', color: '#3d8b5f', category: 'present', credit: '1.000' },
  {
    name: 'Late',
    color: '#c77d1a',
    category: 'partial',
    credit: '0.500',
    flagInDebrief: true,
  },
  { name: 'Partial', color: '#8e5bb5', category: 'partial', credit: '0.500' },
  { name: 'Absent', color: '#b03a5b', category: 'absent', credit: '0.000' },
  { name: 'Excused', color: '#6b6b6b', category: 'excused', credit: null },
];

function presetValues(
  preset: ProfilePreset,
): z.infer<typeof attendanceValues.value> {
  const cantori = preset === 'cantori';
  return {
    defs: defs
      .filter((def) => cantori || def.name !== 'Late')
      .map((def, i) => ({ flagInDebrief: false, ...def, sortOrder: i + 1 })),
    map: {
      '1': 'Present',
      '0': 'Absent',
      '0.5': { normal: cantori ? 'Late' : 'Partial', weighted: 'Partial' },
    },
  };
}

function valueKey(sourceId: string, name: string) {
  return { sourceId, type: 'import.attendance_value', id: name };
}

function gridPreferences(input: StageInput, sourceId: string) {
  const shared = {
    subject: input.preset,
    proposal: { preset: input.preset },
    blocking: false,
    sortKey: 'default',
  };
  const answers = input.decide(rsvpValues, {
    ...shared,
    subjectKey: subjectKey(sourceId, rsvpValues.kind, 'default'),
    defaultValue: { '1': 'yes', '0.5': 'maybe', '0': 'no', v: 'virtual' },
  });
  const key = subjectKey(sourceId, attendanceValues.kind, 'default');
  const defaults = presetValues(input.preset);
  const selected =
    input.savedDecision?.(attendanceValues, key, input.preset) ?? defaults;
  const { leaveValue } = input;
  const conflict =
    leaveValue &&
    selected.defs.some(
      (def) =>
        matchLeaveValue(
          leaveValue,
          def,
          input.refs.get(valueKey(sourceId, def.name))?.entityId,
        ) === 'conflict',
    );
  const { defs, map } = input.decide(attendanceValues, {
    ...shared,
    subjectKey: key,
    proposal: {
      ...shared.proposal,
      ...(conflict && { conflictingLeaveValue: leaveValue.name }),
    },
    reopen: conflict === true,
    defaultValue: defaults,
  });
  return { answers, defs, map };
}

function preferences(
  input: StageInput,
  sourceId: string,
  writes: PlannedWrite[],
  grid: ReturnType<typeof gridPreferences> | undefined,
) {
  const cantori = input.preset === 'cantori';
  // Without CG there are no grid definitions to review. Only an unconfigured
  // Cantori leave setting needs a value, using the same preset as the grid.
  const defs =
    grid?.defs ??
    (cantori && !input.leaveValue
      ? presetValues(input.preset).defs.filter(
          (def) => def.category === 'excused',
        )
      : []);
  for (const [index, def] of defs.entries()) {
    writes.push({
      op: 'attendance_value_def.upsert',
      key: valueKey(sourceId, def.name),
      input: {
        sortOrder: index + 1,
        flagInDebrief: false,
        ...def,
        ...(!grid && { leaveDefault: true }),
      },
    });
  }
  const partial = grid && Object.values(grid.answers).includes('partial');
  const excused = defs.find((d) => d.category === 'excused');
  if (cantori || partial) {
    writes.push({
      op: 'org_settings.import',
      key: { sourceId, type: 'import.org_settings', id: 'default' },
      input: {
        ...(partial && { rsvpPartialEnabled: true }),
        ...(cantori && { absenceRounding: 'floor' }),
        ...(!grid && excused && { expectedLeaveValue: excused }),
      },
      ...(cantori &&
        excused && {
          refs: { leaveAttendanceValueId: valueKey(sourceId, excused.name) },
        }),
    });
  }
  if (cantori) {
    writes.push({
      op: 'attendance_policy.import',
      key: { sourceId, type: 'import.attendance_policy', id: 'default' },
      input: { preset: input.preset },
      refs: { ensembleId: input.prior<StructureResult>('structure').ensemble },
    });
  }
}

export const attendanceStage = defineStage({
  name: 'attendance',
  after: ['rosters'],
  kinds: attendanceKinds,
  run(input) {
    const writes: PlannedWrite[] = [];
    const cg = input.sources.find((s) => s.connector === 'choirgenius');
    const grid = cg && gridPreferences(input, cg.id);
    // Keep existing CG keys. A Monday-only profile shares the default ensemble's source.
    const sourceId =
      cg?.id ?? input.prior<StructureResult>('structure').ensemble.sourceId;
    preferences(input, sourceId, writes, grid);
    if (!cg || !grid) return Promise.resolve({ writes });
    const { events } = input.prior<ScheduleResult>('schedule');
    const grids = input.prior<ReadonlyMap<string, PersonGrid>>('rosters');
    const { answers, map } = grid;
    const counts = { cancelled: 0, untracked: 0 };

    for (const {
      orgPersonId,
      forecast,
      attendance,
      skipped,
    } of grids.values()) {
      counts.cancelled += skipped.cancelled;
      counts.untracked += skipped.untracked;
      for (const [eventKey, value] of forecast) {
        writes.push({
          op: 'rsvp.import',
          key: null,
          input: { value: answers[value] },
          refs: { orgPersonId, eventId: required(events.get(eventKey)).key },
        });
      }
      for (const [eventKey, value] of attendance) {
        const event = required(events.get(eventKey));
        const name =
          value === '0.5'
            ? map[value][
                compareDecimals(event.weight, '1') > 0 ? 'weighted' : 'normal'
              ]
            : map[value];
        writes.push({
          op: 'attendance.import',
          key: null,
          input: {},
          refs: {
            orgPersonId,
            eventId: event.key,
            attendanceValueDefId: valueKey(cg.id, name),
          },
        });
      }
    }
    input.decide(skipped, {
      subjectKey: subjectKey(cg.id, skipped.kind, 'default'),
      subject: counts,
      proposal: counts,
      defaultValue: counts,
      blocking: false,
      sortKey: 'default',
    });
    return Promise.resolve({ writes });
  },
});
