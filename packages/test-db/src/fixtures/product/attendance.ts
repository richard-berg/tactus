// Product fixtures for RSVPs and attendance (#34), on top of `seedSchedule()`: each org's reference
// attendance values (R2), RSVPs and marks for the completed production (imported, as ADR-024 does),
// and RSVPs for the upcoming one. Fixed UUIDv7 IDs and synthetic notes only. Written directly as the
// migrator, inside `asTenant()`, because @tactus/test-db can't depend on @tactus/commands; #121 seeds
// the same shape through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';
import { ORG_A_PEOPLE, ORG_B_PEOPLE } from './orgs.ts';
import {
  ORG_A_EVENTS,
  ORG_B_EVENTS,
  seedSchedule,
  SYNTHETIC_EVENTS,
} from './schedule.ts';

type ValueDefRow = typeof schema.attendanceValueDef.$inferSelect;
type RsvpRow = typeof schema.rsvp.$inferSelect;
type MarkRow = typeof schema.attendance.$inferSelect;

const id = (suffix: string) => `01920000-0000-7000-8000-000000000${suffix}`;

/** When the completed production's RSVPs were imported (their `recorded_at`, X1). */
export const ATTENDANCE_IMPORTED_AT = Temporal.Instant.from(
  '2026-10-15T04:00:00Z',
);

const valueIds = (prefix: '90' | '91') => ({
  /** `present`, credit 1. */
  present: id(`${prefix}1`),
  /** `partial`, credit 0.5, flagged in the debrief. */
  late: id(`${prefix}2`),
  /** `partial`, credit 0.5. */
  partial: id(`${prefix}3`),
  /** `absent`, credit 0. */
  absent: id(`${prefix}4`),
  /** `excused`, credit NULL (excluded). */
  excused: id(`${prefix}5`),
});

export const ORG_A_ATTENDANCE_VALUES = valueIds('90');
export const ORG_B_ATTENDANCE_VALUES = valueIds('91');

const values = (
  orgId: string,
  ids: ReturnType<typeof valueIds>,
): ValueDefRow[] =>
  (
    [
      [ids.present, 'Present', '#43a047', 'present', '1.000', false],
      [ids.late, 'Late', '#fb8c00', 'partial', '0.500', true],
      [ids.partial, 'Partial', '#fdd835', 'partial', '0.500', false],
      [ids.absent, 'Absent', '#e53935', 'absent', '0.000', false],
      [ids.excused, 'Excused', '#757575', 'excused', null, false],
    ] as const
  ).map(([valueId, name, color, category, credit, flagInDebrief], i) => ({
    orgId,
    id: valueId,
    name,
    color,
    sortOrder: i + 1,
    category,
    credit,
    flagInDebrief,
  }));

export const SYNTHETIC_ATTENDANCE_VALUES: readonly ValueDefRow[] = [
  ...values(ORG_A, ORG_A_ATTENDANCE_VALUES),
  ...values(ORG_B, ORG_B_ATTENDANCE_VALUES),
];

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id) as [string, string];

let counter = 0;
/** `…5NN` for RSVPs and `…9NN` (from `…920`) for marks. */
const nextId = (kind: 'rsvp' | 'mark') => {
  counter += 1;
  return kind === 'rsvp'
    ? id(`5${counter.toString(16).padStart(2, '0')}`)
    : id(`9${(0x20 + counter).toString(16).padStart(2, '0')}`);
};

const endOf = (eventId: string): Temporal.Instant => {
  const row = SYNTHETIC_EVENTS.find((e) => e.id === eventId);
  if (!row) throw new Error(`no synthetic event ${eventId}`);
  return row.endsAt;
};

const rsvp = (
  orgId: string,
  orgPersonId: string,
  eventId: string,
  value: RsvpRow['value'],
  fields: Partial<RsvpRow> = {},
): RsvpRow => ({
  orgId,
  id: nextId('rsvp'),
  orgPersonId,
  eventId,
  value,
  note: null,
  source: 'import',
  recordedAt: ATTENDANCE_IMPORTED_AT,
  ...fields,
});

const mark = (
  orgId: string,
  orgPersonId: string,
  eventId: string,
  attendanceValueDefId: string,
): MarkRow => ({
  orgId,
  id: nextId('mark'),
  orgPersonId,
  eventId,
  attendanceValueDefId,
  source: 'import',
  attendanceNote: null,
  recordedAt: endOf(eventId),
});

const SPRING = ORG_A_EVENTS.spring;
const WINTER = ORG_A_EVENTS.winter;
const V = ORG_A_ATTENDANCE_VALUES;
/** A member's answer in late October 2026 (`SYNTHETIC_NOW` is 2026-10-31). */
const answered = (day: number) =>
  Temporal.Instant.from(`2026-10-${String(day).padStart(2, '0')}T12:00:00Z`);

/**
 * Org A's spring production (completed, imported): the linked person said no to rehearsal 2 and was
 * marked Absent there, and was Partial at the weight-2 retreat; the tenor was Absent at rehearsal 2
 * without saying no (AWOL, for #62) and Excused at the retreat; the alto was Late at rehearsal 1. The
 * bass has RSVPs but no marks. Every value is used. The winter production has RSVPs only, from
 * members (`self`): yes, `maybe`, a `partial` (org A enables Partial), and a no. Org B: one Present and
 * one Absent at its spring rehearsal 1, and a yes for its winter concert.
 */
export const SYNTHETIC_RSVPS: readonly RsvpRow[] = [
  ...[SPRING.rehearsal1, SPRING.retreat, SPRING.rehearsal4, SPRING.concert].map(
    (e) => rsvp(ORG_A, A_LIN, e, 'yes'),
  ),
  rsvp(ORG_A, A_LIN, SPRING.rehearsal2, 'no'),
  ...Object.values(SPRING).map((e) => rsvp(ORG_A, A_ALTO, e, 'yes')),
  ...Object.values(SPRING).map((e) => rsvp(ORG_A, A_TENOR, e, 'yes')),
  ...Object.values(SPRING).map((e) => rsvp(ORG_A, A_BASS, e, 'yes')),
  rsvp(ORG_A, A_LIN, WINTER.rehearsal1, 'yes', {
    source: 'self',
    recordedAt: answered(21),
  }),
  rsvp(ORG_A, A_ALTO, WINTER.rehearsal1, 'maybe', {
    source: 'self',
    recordedAt: answered(22),
    note: 'Synthetic note: may be late',
  }),
  rsvp(ORG_A, A_TENOR, WINTER.rehearsal2, 'partial', {
    source: 'self',
    recordedAt: answered(23),
  }),
  rsvp(ORG_A, A_BASS, WINTER.concert, 'no', {
    source: 'self',
    recordedAt: answered(24),
  }),
  rsvp(ORG_B, B_LIN, ORG_B_EVENTS.winter.concert, 'yes', {
    source: 'self',
    recordedAt: answered(26),
  }),
];

export const SYNTHETIC_ATTENDANCE: readonly MarkRow[] = [
  mark(ORG_A, A_LIN, SPRING.rehearsal1, V.present),
  mark(ORG_A, A_ALTO, SPRING.rehearsal1, V.late),
  mark(ORG_A, A_TENOR, SPRING.rehearsal1, V.partial),
  mark(ORG_A, A_LIN, SPRING.rehearsal2, V.absent),
  mark(ORG_A, A_ALTO, SPRING.rehearsal2, V.present),
  mark(ORG_A, A_TENOR, SPRING.rehearsal2, V.absent),
  mark(ORG_A, A_LIN, SPRING.retreat, V.partial),
  mark(ORG_A, A_ALTO, SPRING.retreat, V.present),
  mark(ORG_A, A_TENOR, SPRING.retreat, V.excused),
  ...[SPRING.rehearsal4, SPRING.concert].flatMap((e) =>
    [A_LIN, A_ALTO, A_TENOR].map((p) => mark(ORG_A, p, e, V.present)),
  ),
  mark(
    ORG_B,
    B_LIN,
    ORG_B_EVENTS.spring.rehearsal1,
    ORG_B_ATTENDANCE_VALUES.present,
  ),
  mark(
    ORG_B,
    B_SOPRANO,
    ORG_B_EVENTS.spring.rehearsal1,
    ORG_B_ATTENDANCE_VALUES.absent,
  ),
];

/**
 * Runs `seedSchedule()`, then writes each org's attendance values, RSVPs, and marks with that org as
 * the tenant, at `SYNTHETIC_NOW`. Idempotent within a database: rows that exist are left alone. Run
 * it as the migrator.
 */
export async function seedAttendance(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedSchedule(migrator);
  const db = drizzle({ client: migrator });
  for (const orgId of [ORG_A, ORG_B]) {
    const own = <T extends { orgId: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.orgId === orgId);
    await asTenant(migrator, orgId, async () => {
      await db
        .insert(schema.attendanceValueDef)
        .values(own(SYNTHETIC_ATTENDANCE_VALUES))
        .onConflictDoNothing();
      await db
        .insert(schema.rsvp)
        .values(own(SYNTHETIC_RSVPS))
        .onConflictDoNothing();
      await db
        .insert(schema.attendance)
        .values(own(SYNTHETIC_ATTENDANCE))
        .onConflictDoNothing();
    });
  }
}
