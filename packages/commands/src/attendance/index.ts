// RSVPs, attendance values, and attendance (#34). Each command's logic is also exported as a
// transaction-level operation, `(tx, ctx, input) => output`, for #51's import commit, #121, and #117.
// Imports and leave marks are operations with no separate command.
export {
  importAttendance,
  importAttendanceCell,
  recordAttendance,
  recordAttendanceCommand,
  writeLeaveMark,
} from './marks.ts';
export type { ImportAttendanceInput, WriteLeaveMarkInput } from './marks.ts';
export {
  assertStepThresholds,
  ConfigureAttendancePolicyInput,
  configureAttendancePolicy,
  configureAttendancePolicyCommand,
  evaluateAttendancePolicy,
} from './policy.ts';
export type { ReadTx } from './policy.ts';
export {
  clampRecordedAt,
  importRsvp,
  importRsvpCell,
  recordRsvp,
  recordRsvpCommand,
} from './rsvps.ts';
export type {
  CellWriteResult,
  ImportRsvpInput,
  WriteOutcome,
} from './rsvps.ts';
export {
  createAttendanceValueDef,
  createAttendanceValueDefCommand,
  updateAttendanceValueDef,
  updateAttendanceValueDefCommand,
} from './values.ts';

import { recordAttendanceCommand } from './marks.ts';
import { configureAttendancePolicyCommand } from './policy.ts';
import { recordRsvpCommand } from './rsvps.ts';
import {
  createAttendanceValueDefCommand,
  updateAttendanceValueDefCommand,
} from './values.ts';

export const attendanceCommands = [
  createAttendanceValueDefCommand,
  updateAttendanceValueDefCommand,
  recordRsvpCommand,
  recordAttendanceCommand,
  configureAttendancePolicyCommand,
] as const;
