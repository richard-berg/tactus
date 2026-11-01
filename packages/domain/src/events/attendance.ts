// RSVP and attendance events (#34). Payloads carry IDs, values, categories, sources, and instants;
// never `rsvp.note` or `attendance.attendance_note`. `rsvp.changed` and `attendance.recorded` match the
// public webhook names (ADR-028). A losing write changes no row, so it writes no audit row; its
// `*.write_superseded` event is how both versions survive (ADR-030).
import { z } from 'zod';
import {
  ATTENDANCE_CATEGORIES,
  ATTENDANCE_SOURCES,
  ATTENDANCE_VALUE_DEF_FIELDS,
  RSVP_SOURCES,
  RSVP_VALUES,
} from '../attendance.ts';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

export const attendanceValueDefDefined = defineEvent(
  'attendance_value_def.defined',
  {
    attendanceValueDefId: z.uuid(),
    name: directoryText(),
    category: z.enum(ATTENDANCE_CATEGORIES),
  },
);

export const attendanceValueDefChanged = defineEvent(
  'attendance_value_def.changed',
  {
    attendanceValueDefId: z.uuid(),
    changedFields: z.array(z.enum(ATTENDANCE_VALUE_DEF_FIELDS)),
  },
);

export const rsvpChanged = defineEvent('rsvp.changed', {
  orgPersonId: z.uuid(),
  eventId: z.uuid(),
  /** `null` for a first answer. */
  from: z.enum(RSVP_VALUES).nullable(),
  to: z.enum(RSVP_VALUES),
  source: z.enum(RSVP_SOURCES),
  recordedAt: z.iso.datetime(),
});

export const rsvpWriteSuperseded = defineEvent('rsvp.write_superseded', {
  orgPersonId: z.uuid(),
  eventId: z.uuid(),
  value: z.enum(RSVP_VALUES),
  source: z.enum(RSVP_SOURCES),
  recordedAt: z.iso.datetime(),
});

const mark = z.object({
  attendanceValueDefId: z.uuid(),
  category: z.enum(ATTENDANCE_CATEGORIES),
});

export const attendanceRecorded = defineEvent('attendance.recorded', {
  orgPersonId: z.uuid(),
  eventId: z.uuid(),
  /** `null` for a first mark. */
  from: mark.nullable(),
  to: mark,
  source: z.enum(ATTENDANCE_SOURCES),
  recordedAt: z.iso.datetime(),
});

export const attendanceWriteSuperseded = defineEvent(
  'attendance.write_superseded',
  {
    orgPersonId: z.uuid(),
    eventId: z.uuid(),
    attendanceValueDefId: z.uuid(),
    source: z.enum(ATTENDANCE_SOURCES),
    recordedAt: z.iso.datetime(),
  },
);

export const attendanceEvents = [
  attendanceValueDefDefined,
  attendanceValueDefChanged,
  rsvpChanged,
  rsvpWriteSuperseded,
  attendanceRecorded,
  attendanceWriteSuperseded,
] as const;
