// RSVPs, attendance values, and attendance (domain model §4, #34): value lists, the exact absence and
// credit arithmetic, the last-writer-wins rule, and the commands' input contracts. @tactus/db mirrors
// the lists in its check constraints and the arithmetic in SQL (src/queries/attendance.ts). Every
// error message here is fixed text that never quotes the input.
import { Temporal } from '@tactus/clock';
import { z } from 'zod';
import type { AbsenceRounding } from './people/index.ts';
import { HexColor, IsoInstant } from './structure.ts';

export const RSVP_VALUES = [
  'yes',
  'no',
  'maybe',
  'partial',
  'virtual',
] as const;
export type RsvpValue = (typeof RSVP_VALUES)[number];

/** Who wrote an RSVP (X1, K12): the same words as domain-event sources. */
export const RSVP_SOURCES = ['self', 'admin', 'import', 'automation'] as const;
export type RsvpSource = (typeof RSVP_SOURCES)[number];

export const ATTENDANCE_CATEGORIES = [
  'present',
  'partial',
  'absent',
  'excused',
] as const;
export type AttendanceCategory = (typeof ATTENDANCE_CATEGORIES)[number];

export const ATTENDANCE_SOURCES = [
  'admin',
  'kiosk',
  'qr',
  'leave',
  'import',
] as const;
export type AttendanceSource = (typeof ATTENDANCE_SOURCES)[number];

/** The `attendance_value_def` columns `.update` may change, as `.changed` names them. */
export const ATTENDANCE_VALUE_DEF_FIELDS = [
  'name',
  'color',
  'sort_order',
  'category',
  'credit',
  'flag_in_debrief',
] as const;
export type AttendanceValueDefField =
  (typeof ATTENDANCE_VALUE_DEF_FIELDS)[number];

// Exact arithmetic (decision 7): credits have 3 decimals and weights 2, so a product is a whole number
// of 1e-5 units. Plain numbers hold every product exactly (at most 1000 × 99999).
const CREDIT_SCALE = 1000;
const WEIGHT_SCALE = 100;
const PRODUCT_SCALE = CREDIT_SCALE * WEIGHT_SCALE;

/** A non-negative decimal string as an integer number of `1 / scale` units. */
function scaled(value: string, scale: number): number {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(value.trim());
  if (!match) throw new TypeError('expected a non-negative decimal string');
  const digits = Math.log10(scale);
  const fraction = (match[2] ?? '').padEnd(digits, '0');
  if (fraction.length > digits && /[1-9]/.test(fraction.slice(digits))) {
    throw new TypeError('too many decimal places');
  }
  return Number(match[1]) * scale + Number(fraction.slice(0, digits) || '0');
}

/** `units / PRODUCT_SCALE` as a normalized decimal string: `'0'`, `'0.5'`, `'2'`. */
function decimal(units: number): string {
  const sign = units < 0 ? '-' : '';
  const abs = Math.abs(units);
  const whole = Math.floor(abs / PRODUCT_SCALE);
  const fraction = String(abs % PRODUCT_SCALE)
    .padStart(5, '0')
    .replace(/0+$/, '');
  return `${sign}${String(whole)}${fraction ? `.${fraction}` : ''}`;
}

/**
 * The absence points one mark costs: `(1 − credit) × weight`, floored per event when `rounding` is
 * `floor`. NULL credit (excluded, such as Excused) costs nothing. Exact: `(1 − 0.9) × 10` is `'1'`.
 * `absencePointsSql()` in @tactus/db is its SQL twin.
 */
export function absencePoints(args: {
  credit: string | null;
  weight: string;
  rounding: AbsenceRounding;
}): string {
  if (args.credit === null) return '0';
  const units =
    (CREDIT_SCALE - scaled(args.credit, CREDIT_SCALE)) *
    scaled(args.weight, WEIGHT_SCALE);
  return decimal(
    args.rounding === 'floor'
      ? Math.floor(units / PRODUCT_SCALE) * PRODUCT_SCALE
      : units,
  );
}

/** `credit × weight`, or null when credit is NULL (the mark is excluded from the count). */
export function weightedCredit(args: {
  credit: string | null;
  weight: string;
}): string | null {
  if (args.credit === null) return null;
  return decimal(
    scaled(args.credit, CREDIT_SCALE) * scaled(args.weight, WEIGHT_SCALE),
  );
}

/** A stored or incoming write, for `resolveWrite()`. */
export interface WriteStamp {
  source: string;
  recordedAt: Temporal.Instant;
}

/**
 * Whether an incoming RSVP or attendance write replaces the stored one (decision 3, invariant 34):
 * a leave mark never replaces a non-leave mark, and a non-leave mark always replaces a leave mark,
 * whatever the times; otherwise the later `recordedAt` wins, and a tie goes to the later arrival.
 */
export function resolveWrite(
  existing: WriteStamp | null,
  incoming: WriteStamp,
): 'apply' | 'superseded' {
  if (existing === null) return 'apply';
  const existingLeave = existing.source === 'leave';
  const incomingLeave = incoming.source === 'leave';
  if (!existingLeave && incomingLeave) return 'superseded';
  if (existingLeave && !incomingLeave) return 'apply';
  return Temporal.Instant.compare(incoming.recordedAt, existing.recordedAt) < 0
    ? 'superseded'
    : 'apply';
}

const CREDIT_PATTERN = /^(0(\.\d{1,3})?|1(\.0{1,3})?)$/;

/**
 * A credit, `numeric(4,3)` in `[0, 1]`: a number or a decimal string with at most three decimals,
 * normalized to the string Postgres returns (`0.5` → `'0.500'`).
 */
export const Credit = z
  .union(
    [
      z
        .string({ error: 'Invalid credit' })
        .regex(CREDIT_PATTERN, { error: 'Invalid credit' }),
      z
        .number({ error: 'Invalid credit' })
        .min(0, { error: 'Invalid credit' })
        .max(1, { error: 'Invalid credit' })
        .refine((n) => Math.round(n * 1000) / 1000 === n, {
          error: 'Invalid credit',
        }),
    ],
    { error: 'Invalid credit' },
  )
  .transform((value) => {
    if (typeof value === 'number') return value.toFixed(3);
    const [whole, fraction = ''] = value.split('.');
    return `${whole ?? '0'}.${fraction.padEnd(3, '0')}`;
  });

const id = z.uuid({ error: 'Invalid ID' });

export const AttendanceValueName = z
  .string({ error: 'Invalid name' })
  .trim()
  .min(1, { error: 'Invalid name' })
  .max(60, { error: 'Invalid name' });

const SortOrder = z.int({ error: 'Invalid sort order' }).min(0).max(100_000);

/** A free-text note, at most 2,000 characters. */
const Note = (error: string) => z.string({ error }).max(2000, { error });

export const CreateAttendanceValueDefInput = z.object({
  name: AttendanceValueName,
  color: HexColor,
  /** Defaults to one past the last. */
  sortOrder: SortOrder.optional(),
  category: z.enum(ATTENDANCE_CATEGORIES),
  /** `null` excludes the value from the count, such as Excused. */
  credit: Credit.nullable(),
  flagInDebrief: z.boolean().optional(),
});
export type CreateAttendanceValueDefInput = z.infer<
  typeof CreateAttendanceValueDefInput
>;

export const UpdateAttendanceValueDefInput = z
  .object({
    attendanceValueDefId: id,
    name: AttendanceValueName.optional(),
    color: HexColor.optional(),
    sortOrder: SortOrder.optional(),
    category: z.enum(ATTENDANCE_CATEGORIES).optional(),
    credit: Credit.nullable().optional(),
    flagInDebrief: z.boolean().optional(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([key, v]) => key !== 'attendanceValueDefId' && v !== undefined,
      ),
    { error: 'Expected at least one field' },
  );
export type UpdateAttendanceValueDefInput = z.infer<
  typeof UpdateAttendanceValueDefInput
>;

export const RecordRsvpInput = z.object({
  orgPersonId: id,
  eventId: id,
  value: z.enum(RSVP_VALUES),
  /** `personal`. */
  note: Note('Invalid note').nullable().optional(),
  /** When the person answered; defaults to the command's instant and is clamped to it. */
  recordedAt: IsoInstant.optional(),
  /** `import` only through `importRsvp()` (K12). */
  source: z.enum(['self', 'admin', 'automation']).optional(),
});
export type RecordRsvpInput = z.infer<typeof RecordRsvpInput>;

export const RecordAttendanceInput = z.object({
  orgPersonId: id,
  eventId: id,
  attendanceValueDefId: id,
  /** `leave` and `import` only through `writeLeaveMark()` and `importAttendance()`. */
  source: z.enum(['admin', 'kiosk', 'qr']),
  /** `sensitive`: an admin's private note. */
  attendanceNote: Note('Invalid note').nullable().optional(),
  /** When it was marked; defaults to the command's instant and is clamped to it. */
  recordedAt: IsoInstant.optional(),
});
export type RecordAttendanceInput = z.infer<typeof RecordAttendanceInput>;
