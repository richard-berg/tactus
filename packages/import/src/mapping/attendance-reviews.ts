// Shared review contracts. Keep these independent of snapshots, worker operations and storage.
import {
  AttendanceValueName,
  ChoirGeniusGridRow,
  CreateAttendanceValueDefInput,
  CreateRosterStateDefInput,
  ExternalKey,
  HexColor,
  PROFILE_PRESETS,
  RSVP_VALUES,
} from '@tactus/domain';
import { z } from 'zod';

const state = CreateRosterStateDefInput.omit({ sortOrder: true })
  .extend({ action: z.literal('state') })
  .strict();
export const statusLabel = {
  kind: 'rosters.status_label',
  proposal: z.strictObject({
    label: z.string().min(1),
    color: HexColor.nullable(),
    conflict: z.enum(['duplicate_name', 'multiple_states']).optional(),
  }),
  value: z.discriminatedUnion('action', [
    state,
    z.strictObject({ action: z.literal('none') }),
  ]),
};

const rule = z.strictObject({
  enabled: z.boolean(),
  label: z.string().regex(/\S/),
});
export const partialOverride = {
  kind: 'rosters.partial_override',
  proposal: rule,
  value: rule,
};

const preset = z.strictObject({ preset: z.enum(PROFILE_PRESETS) });
const answer = z.enum(RSVP_VALUES);
export const rsvpValues = {
  kind: 'rsvp.values',
  proposal: preset,
  value: z.strictObject({ '1': answer, '0.5': answer, '0': answer, v: answer }),
};

export const attendanceValues = {
  kind: 'attendance.values',
  proposal: preset.extend({
    conflictingLeaveValue: AttendanceValueName.optional(),
  }),
  value: z
    .strictObject({
      defs: z.array(CreateAttendanceValueDefInput.strict()).min(1),
      map: z.strictObject({
        '1': AttendanceValueName,
        '0': AttendanceValueName,
        '0.5': z.strictObject({
          normal: AttendanceValueName,
          weighted: AttendanceValueName,
        }),
      }),
    })
    .refine(
      ({ defs, map }) => {
        const names = new Set(defs.map((d) => d.name));
        return (
          names.size === defs.length &&
          [map['1'], map['0'], map['0.5'].normal, map['0.5'].weighted].every(
            (name) => names.has(name),
          )
        );
      },
      { error: 'Invalid attendance value mapping' },
    ),
};

const rowChoice = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('drop') }),
  z.strictObject({ action: z.literal('assign'), clusterKey: ExternalKey }),
]);
export const unresolvedRow = {
  kind: 'attendance.unresolved_row',
  proposal: z.strictObject({
    rowName: ChoirGeniusGridRow.shape.rowName,
    resolution: ChoirGeniusGridRow.shape.resolution,
    cellCount: z.int().nonnegative(),
    matches: z.array(
      z.strictObject({ clusterKey: ExternalKey, displayName: z.string() }),
    ),
    conflict: z.boolean().optional(),
  }),
  value: rowChoice,
  sourceIds(value: z.output<typeof rowChoice>) {
    return value.action === 'assign' ? [value.clusterKey.sourceId] : [];
  },
};

const skippedCounts = z.strictObject({
  untracked: z.int().nonnegative(),
  cancelled: z.int().nonnegative(),
});
export const skipped = {
  kind: 'attendance.skipped',
  proposal: skippedCounts,
  value: skippedCounts,
  readOnly: true,
};

export const rosterKinds = [
  statusLabel,
  partialOverride,
  unresolvedRow,
] as const;
export const attendanceKinds = [rsvpValues, attendanceValues, skipped] as const;
