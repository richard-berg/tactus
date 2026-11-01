// RSVPs, attendance values, and attendance (domain model §4, #34). See "Attendance" in
// packages/db/README.md. One RSVP and one attendance mark per (person, event) (invariant 4); the
// commands apply last-writer-wins on `recorded_at` (invariant 34). Migration `attendance_guard` adds
// the trigger that enforces invariants 5, 6, and 19 for every writer.
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. Each mirrors a list in @tactus/domain (RSVP_VALUES, RSVP_SOURCES, ATTENDANCE_CATEGORIES,
// ATTENDANCE_SOURCES); packages/test-db/src/attendance.test.ts compares the constraints with them.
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
import { instant } from '../temporal.ts';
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
    /** When the person answered. The latest wins. */
    recordedAt: dataClass('directory', instant('recorded_at').notNull()),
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
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, { columns: [t.eventId], foreignTable: event }),
    tenantForeignKey(t, {
      columns: [t.attendanceValueDefId],
      foreignTable: attendanceValueDef,
    }),
    tenantUniqueIndex(t, 'attendance_key').on(t.orgPersonId, t.eventId),
    tenantIndex(t, 'attendance_event_idx').on(t.eventId),
    tenantIndex(t, 'attendance_value_def_idx').on(t.attendanceValueDefId),
    // Mirrors ATTENDANCE_SOURCES.
    check(
      'attendance_source_check',
      sql`${t.source} in ('admin', 'kiosk', 'qr', 'leave', 'import')`,
    ),
  ],
);
