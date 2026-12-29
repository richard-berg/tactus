// RSVPs, attendance values, and attendance (domain model §4, #34), and leave (#117). See "Attendance"
// and "Leave" in packages/db/README.md. One RSVP and one attendance mark per (person, event)
// (invariant 4); the commands apply last-writer-wins on `recorded_at` (invariant 34). Migration
// `attendance_guard` adds the trigger that enforces invariants 5, 6, and 19 for every writer.
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. Each mirrors a list in @tactus/domain (RSVP_VALUES, RSVP_SOURCES, ATTENDANCE_CATEGORIES,
// ATTENDANCE_SOURCES, LEAVE_STATUSES); packages/test-db/src/attendance.test.ts and leave.test.ts
// compare the constraints with them.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  numeric,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant, plainDate } from '../temporal.ts';
import { orgPerson } from './people.ts';
import { event } from './schedule.ts';

export const rsvp = tenantTable(
  'rsvp',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    eventId: dataClass('directory', uuid('event_id').notNull()),
    value: dataClass('directory', text('value').notNull()),
    note: dataClass('personal', text('note')),
    /** `import` rows have no history: time travel shows them at every instant (X1). */
    source: dataClass('directory', text('source').notNull()),
    /** Last write, including note edits. Determines visibility and which write wins. */
    recordedAt: dataClass('directory', instant('recorded_at').notNull()),
    /** When the current answer was first given, and whether it came from an import (#185).
     * Without separate answer history these default to recorded_at and source = 'import'. */
    answerChangedAt: dataClass('directory', instant('answer_changed_at')),
    answerImported: dataClass('directory', boolean('answer_imported')),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, { columns: [t.eventId], foreignTable: event }),
    tenantUniqueIndex(t, 'rsvp_key').on(t.orgPersonId, t.eventId),
    tenantIndex(t, 'rsvp_event_idx').on(t.eventId),
    // Mirrors RSVP_VALUES.
    check(
      'rsvp_value_check',
      sql`${t.value} in ('yes', 'no', 'maybe', 'partial', 'virtual')`,
    ),
    // Mirrors RSVP_SOURCES.
    check(
      'rsvp_source_check',
      sql`${t.source} in ('self', 'admin', 'import', 'automation')`,
    ),
  ],
);

/** An org-defined attendance value, such as Present or Late (ADR-024). */
export const attendanceValueDef = tenantTable(
  'attendance_value_def',
  {
    name: dataClass('directory', text('name').notNull()),
    /** Lower-case `#rrggbb`. */
    color: dataClass('directory', text('color').notNull()),
    sortOrder: dataClass('directory', integer('sort_order').notNull()),
    category: dataClass('directory', text('category').notNull()),
    /** `numeric(4,3)` in `[0, 1]`, read as an exact string; NULL excludes the value from the count. */
    credit: dataClass(
      'directory',
      numeric('credit', { precision: 4, scale: 3, mode: 'string' }),
    ),
    /** Such as Late: shown in the debrief. */
    flagInDebrief: dataClass(
      'directory',
      boolean('flag_in_debrief').notNull().default(false),
    ),
  },
  (t) => [
    tenantUniqueIndex(t, 'attendance_value_def_name_idx').on(t.name),
    check(
      'attendance_value_def_color_check',
      sql`${t.color} ~ '^#[0-9a-f]{6}$'`,
    ),
    // Mirrors ATTENDANCE_CATEGORIES.
    check(
      'attendance_value_def_category_check',
      sql`${t.category} in ('present', 'partial', 'absent', 'excused')`,
    ),
    check(
      'attendance_value_def_credit_check',
      sql`${t.credit} between 0 and 1`,
    ),
  ],
);

export const attendance = tenantTable(
  'attendance',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    eventId: dataClass('directory', uuid('event_id').notNull()),
    attendanceValueDefId: dataClass(
      'directory',
      uuid('attendance_value_def_id').notNull(),
    ),
    source: dataClass('directory', text('source').notNull()),
    /**
     * An admin's private note. Named distinctively because redaction is by key at any depth, so a bare
     * `note` would also redact the RSVP note in logs.
     */
    attendanceNote: dataClass('sensitive', text('attendance_note')),
    /** When it was marked. The latest wins, except that a leave mark never replaces a real one. */
    recordedAt: dataClass('directory', instant('recorded_at').notNull()),
    /** The leave that wrote a leave mark (#117), set exactly when `source = 'leave'`. */
    leaveId: dataClass('directory', uuid('leave_id')),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, { columns: [t.eventId], foreignTable: event }),
    tenantForeignKey(t, {
      columns: [t.attendanceValueDefId],
      foreignTable: attendanceValueDef,
    }),
    tenantForeignKey(t, { columns: [t.leaveId], foreignTable: leave }),
    tenantUniqueIndex(t, 'attendance_key').on(t.orgPersonId, t.eventId),
    tenantIndex(t, 'attendance_event_idx').on(t.eventId),
    tenantIndex(t, 'attendance_value_def_idx').on(t.attendanceValueDefId),
    tenantIndex(t, 'attendance_leave_idx').on(t.leaveId),
    // Mirrors ATTENDANCE_SOURCES.
    check(
      'attendance_source_check',
      sql`${t.source} in ('admin', 'kiosk', 'qr', 'leave', 'import')`,
    ),
    check(
      'attendance_leave_check',
      sql`(${t.source} = 'leave') = (${t.leaveId} is not null)`,
    ),
  ],
);

/**
 * A leave of absence (#117): inclusive local dates in the org's time zone (decision 1). Its dates
 * never change; withdraw and request again (decision 6). `approved_at` is set once and never cleared,
 * and `ended_at` is set when an approved leave is withdrawn or denied, so "on approved leave as of T"
 * is answerable for any T (K8, `approvedLeaves()`). Migration `leave_constraints` adds
 * `leave_active_no_overlap` (decision 3).
 */
export const leave = tenantTable(
  'leave',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    /** The first day. */
    startsOn: dataClass('personal', plainDate('starts_on').notNull()),
    /** The last day (inclusive). */
    endsOn: dataClass('personal', plainDate('ends_on').notNull()),
    /** May be health-related. Named distinctively, because redaction is by key at any depth. */
    leaveReason: dataClass('sensitive', text('leave_reason')),
    status: dataClass('personal', text('status').notNull()),
    /** Who approved or denied it. */
    approverOrgPersonId: dataClass('directory', uuid('approver_org_person_id')),
    approvedAt: dataClass('directory', instant('approved_at')),
    endedAt: dataClass('directory', instant('ended_at')),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, {
      columns: [t.approverOrgPersonId],
      foreignTable: orgPerson,
    }),
    tenantIndex(t, 'leave_org_person_idx').on(t.orgPersonId),
    check('leave_dates_check', sql`${t.endsOn} >= ${t.startsOn}`),
    // Mirrors LEAVE_STATUSES.
    check(
      'leave_status_check',
      sql`${t.status} in ('requested', 'approved', 'denied', 'withdrawn')`,
    ),
    check(
      'leave_ended_check',
      sql`${t.endedAt} is null or ${t.approvedAt} is not null`,
    ),
  ],
);
