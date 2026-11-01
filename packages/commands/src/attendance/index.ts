// RSVPs, attendance values, and attendance (#34). Each command's logic is also exported as a
// transaction-level operation, `(tx, ctx, input) => output`, for #51's import commit, #121, and #117.
// `importRsvp()`, `importAttendance()`, and `writeLeaveMark()` are operations with no command.
export {
  importAttendance,
  recordAttendance,
  recordAttendanceCommand,
  writeLeaveMark,
} from './marks.ts';
export type { ImportAttendanceInput, WriteLeaveMarkInput } from './marks.ts';
export {
  clampRecordedAt,
  importRsvp,
  recordRsvp,
  recordRsvpCommand,
} from './rsvps.ts';
export type { ImportRsvpInput, WriteOutcome } from './rsvps.ts';
export {
  createAttendanceValueDef,
  createAttendanceValueDefCommand,
  updateAttendanceValueDef,
  updateAttendanceValueDefCommand,
} from './values.ts';

import { recordAttendanceCommand } from './marks.ts';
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
] as const;
