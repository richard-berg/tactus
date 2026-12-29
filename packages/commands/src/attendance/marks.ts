// `attendance.record`, `importAttendance()`, and `writeLeaveMark()` (#34). One mark per (person,
// event) (invariant 4); the latest `recorded_at` wins, except that a real mark always replaces a leave
// mark and a leave mark never replaces a real one (decision 3, invariants 6 and 34). The
// `attendance_guard` trigger enforces invariants 5, 6, and 19 for every writer; these give a friendly
// `code` first. A losing write is kept as an `attendance.write_superseded` event (ADR-030).
import type { Temporal } from '@tactus/clock';
import { schema, truncateInstant, uuidv7 } from '@tactus/db';
import {
  RecordAttendanceInput,
  resolveWrite,
  type AttendanceSource,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { markAttendance } from '../permissions/participation.ts';
import { tenantOf } from '../people/profile.ts';
import {
  clampRecordedAt,
  type CellWriteResult,
  type WriteOutcome,
} from './rsvps.ts';
import { asCategory, findAttendanceValueDef } from './values.ts';

const { attendance, attendanceValueDef, event, eventType, leave, orgPerson } =
  schema;

/**
 * The tenant's event, checked for marking: its type must track attendance
 * (`event_not_attendance_tracked`, invariant 5) and it mustn't be cancelled (`event_cancelled`,
 * invariant 19). Both 409; another org's event is `CommandNotFound`.
 */
async function markableEvent(
  tx: CommandTx,
  orgId: string,
  input: Pick<
    RecordAttendanceInput,
    'eventId' | 'orgPersonId' | 'attendanceValueDefId'
  > & { source?: AttendanceSource },
  lock?: 'share',
) {
  // Left joins let imports and direct marks check the same four parents
  // in one round trip while preserving their different rejection order.
  const query = tx
    .select({
      status: event.status,
      endsAt: event.endsAt,
      tracksAttendance: eventType.tracksAttendance,
      person: orgPerson.id,
      value: attendanceValueDef.id,
    })
    .from(event)
    .innerJoin(
      eventType,
      and(eq(eventType.orgId, orgId), eq(eventType.id, event.eventTypeId)),
    )
    .leftJoin(
      orgPerson,
      and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, input.orgPersonId)),
    )
    .leftJoin(
      attendanceValueDef,
      and(
        eq(attendanceValueDef.orgId, orgId),
        eq(attendanceValueDef.id, input.attendanceValueDefId),
      ),
    )
    .where(and(eq(event.orgId, orgId), eq(event.id, input.eventId)));
  // Only the event needs locking. PostgreSQL cannot lock nullable join rows.
  const lookup = lock ? query.for(lock, { of: event }) : query;
  let [target] = await lookup;
  // A concurrent reschedule can change event_type_id while FOR SHARE waits.
  // PostgreSQL then rechecks the locked event against the old joined type
  // and drops the row. A new statement sees the new type under that lock.
  if (!target && lock) [target] = await lookup;
  if (!target) throw new CommandNotFound();
  const missingParent = !target.person || !target.value;
  if (input.source === 'import' && missingParent) throw new CommandNotFound();
  if (!target.tracksAttendance) {
    throw new CommandRejected('event_not_attendance_tracked', { status: 409 });
  }
  if (target.status === 'cancelled') {
    throw new CommandRejected('event_cancelled', { status: 409 });
  }
  if (missingParent) throw new CommandNotFound();
  return target;
}

type MarkWrite = {
  orgId: string;
  orgPersonId: string;
  eventId: string;
  attendanceValueDefId: string;
  attendanceNote: string | null;
  /** The leave writing a leave mark; `null` for every other source. */
  leaveId: string | null;
} & (
  | { source: 'import' }
  | {
      source: Exclude<AttendanceSource, 'import'>;
      recordedAt: Temporal.Instant;
    }
);

type MarkRow = typeof attendance.$inferSelect;

/** `{ attendanceValueDefId, category }` for an event payload. */
async function markOf(
  tx: CommandTx,
  orgId: string,
  attendanceValueDefId: string,
) {
  const def = await findAttendanceValueDef(tx, orgId, attendanceValueDefId);
  return { attendanceValueDefId: def.id, category: asCategory(def.category) };
}

/**
 * Writes a mark with last-writer-wins, as `writeRsvp()` does for RSVPs: an exact repeat does nothing;
 * otherwise the row is locked and `resolveWrite()` decides, emitting `attendance.recorded` or
 * `attendance.write_superseded`. `mayReplace` can refuse to replace a row, which counts as superseded.
 */
async function writeMark(
  tx: CommandTx,
  ctx: HandlerContext,
  write: MarkWrite,
  mayReplace: (current: MarkRow) => boolean = () => true,
): Promise<CellWriteResult> {
  const where = and(
    eq(attendance.orgId, write.orgId),
    eq(attendance.orgPersonId, write.orgPersonId),
    eq(attendance.eventId, write.eventId),
  );
  const sameValue = (row: MarkRow) =>
    row.attendanceValueDefId === write.attendanceValueDefId &&
    row.attendanceNote === write.attendanceNote &&
    row.source === write.source &&
    row.leaveId === write.leaveId;
  const ids = { orgPersonId: write.orgPersonId, eventId: write.eventId };
  const recordingTime = async (lock?: 'share') => {
    if (write.source !== 'import') return write.recordedAt;
    const target = await markableEvent(tx, write.orgId, write, lock);
    return clampRecordedAt(ctx, target.endsAt.toString());
  };
  const superseded = async (): Promise<CellWriteResult> => {
    await tx.emit({
      type: 'attendance.write_superseded',
      ...ids,
      attendanceValueDefId: write.attendanceValueDefId,
      source: write.source,
      recordedAt,
    });
    return { outcome: 'superseded' };
  };
  const recorded = async (
    id: string,
    from: string | null,
  ): Promise<CellWriteResult> => {
    await tx.emit({
      type: 'attendance.recorded',
      ...ids,
      from: from === null ? null : await markOf(tx, write.orgId, from),
      to: await markOf(tx, write.orgId, write.attendanceValueDefId),
      source: write.source,
      recordedAt,
    });
    return { outcome: 'applied', id };
  };
  // Replays of a real mark can arrive while its first write is replacing a
  // deleted leave mark. Serialize those writers before the unlocked read so
  // an exact duplicate takes no transaction ID (invariant 41). Leave writers
  // already hold the event during rescheduling and must not wait on this lock.
  if (write.leaveId === null) {
    const scope =
      `tactus.attendance:${write.orgId}:${write.source}`.toLowerCase();
    const pair = `${write.orgPersonId}:${write.eventId}`.toLowerCase();
    // As for RSVPs, bound advisory locks during a single-transaction seed.
    await tx.execute(sql`
      select pg_advisory_xact_lock(hashtext(${scope}::text), hashtext(${pair}::text) & 255)
    `);
  }
  // Read without a lock first: an exact repeat must not take one (invariant 41).
  const [existing] = await tx.select().from(attendance).where(where);
  if (
    existing &&
    sameValue(existing) &&
    existing.recordedAt.equals(await recordingTime())
  )
    return { outcome: 'unchanged' };
  // A reschedule may have been in progress during the no-op check. Imports
  // must see the committed event end before timestamping or comparing marks.
  const at = await recordingTime('share');
  const recordedAt = at.toString();
  if (existing && !mayReplace(existing)) return superseded();
  // Imports already hold the event. Other first real inserts lock it in the
  // BEFORE trigger. Replacements and leave writes need it before the mark.
  if (write.source !== 'import' && (existing || write.leaveId !== null)) {
    await tx
      .select({ id: event.id })
      .from(event)
      .where(and(eq(event.orgId, write.orgId), eq(event.id, write.eventId)))
      .for('share');
  }
  // Even a direct writeLeaveMark call must serialize with withdrawal or denial.
  // Hold approval through any retries, before taking a mark lock, as end() does.
  if (write.leaveId !== null) {
    const [parent] = await tx
      .select({ status: leave.status })
      .from(leave)
      .where(
        and(
          eq(leave.orgId, write.orgId),
          eq(leave.id, write.leaveId),
          eq(leave.orgPersonId, write.orgPersonId),
        ),
      )
      .for('share');
    if (!parent) throw new CommandNotFound();
    if (parent.status !== 'approved') return superseded();
  }

  const lockMark = () =>
    tx.select().from(attendance).where(where).for('update');
  let [current] = existing ? await lockMark() : [];
  // Withdrawal or denial can delete a leave mark before we lock it, even
  // after an insert conflict. Insert or lock the replacement before resolving.
  while (!current) {
    const [inserted] = await tx
      .insert(attendance)
      .values({
        orgId: write.orgId,
        id: uuidv7(ctx.clock),
        ...ids,
        attendanceValueDefId: write.attendanceValueDefId,
        source: write.source,
        attendanceNote: write.attendanceNote,
        recordedAt: at,
        leaveId: write.leaveId,
      })
      .onConflictDoNothing()
      .returning({ id: attendance.id });
    if (inserted) return recorded(inserted.id, null);
    [current] = await lockMark();
  }
  if (sameValue(current) && current.recordedAt.equals(at))
    return { outcome: 'unchanged' };
  if (!mayReplace(current)) return superseded();
  if (
    resolveWrite(current, { source: write.source, recordedAt: at }) ===
    'superseded'
  )
    return superseded();
  await tx
    .update(attendance)
    .set({
      attendanceValueDefId: write.attendanceValueDefId,
      source: write.source,
      attendanceNote: write.attendanceNote,
      recordedAt: at,
      leaveId: write.leaveId,
    })
    .where(where);
  return recorded(current.id, current.attendanceValueDefId);
}

/**
 * Records a mark (`source` `admin`, `kiosk`, or `qr`). `recordedAt` defaults to the command's instant
 * and is clamped to it. A type that doesn't track attendance is `event_not_attendance_tracked`; a
 * cancelled event is `event_cancelled`. Another org's person, event, or value is `CommandNotFound`.
 */
export async function recordAttendance(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordAttendanceInput,
): Promise<{ outcome: WriteOutcome }> {
  const orgId = tenantOf(ctx);
  await markableEvent(tx, orgId, input);
  const { outcome } = await writeMark(tx, ctx, {
    orgId,
    orgPersonId: input.orgPersonId,
    eventId: input.eventId,
    attendanceValueDefId: input.attendanceValueDefId,
    source: input.source,
    attendanceNote: input.attendanceNote ?? null,
    recordedAt: clampRecordedAt(ctx, input.recordedAt),
    leaveId: null,
  });
  return { outcome };
}

export const recordAttendanceCommand = defineCommand({
  type: 'attendance.record',
  scope: 'org',
  input: RecordAttendanceInput,
  system: ['seed.synthetic'],
  authorize: markAttendance,
  handler: recordAttendance,
});

export interface ImportAttendanceInput {
  orgPersonId: string;
  eventId: string;
  attendanceValueDefId: string;
  attendanceNote?: string | null;
}

/**
 * Writes an imported mark (#51, #132): `source = 'import'`, `recorded_at` = the event's end
 * (ADR-024), clamped to the command's instant, with last-writer-wins. An unknown person or value
 * is `CommandNotFound` even if the event is cancelled or does not track attendance.
 */
export async function importAttendance(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ImportAttendanceInput,
): Promise<{ outcome: WriteOutcome }> {
  const { outcome } = await importAttendanceCell(tx, ctx, input);
  return { outcome };
}

/** The grid writer also needs the persisted row's ID for applied writes. */
export async function importAttendanceCell(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ImportAttendanceInput,
): Promise<CellWriteResult> {
  const orgId = tenantOf(ctx);
  return writeMark(tx, ctx, {
    orgId,
    orgPersonId: input.orgPersonId,
    eventId: input.eventId,
    attendanceValueDefId: input.attendanceValueDefId,
    source: 'import',
    attendanceNote: input.attendanceNote ?? null,
    leaveId: null,
  });
}

export interface WriteLeaveMarkInput {
  orgPersonId: string;
  eventId: string;
  attendanceValueDefId: string;
  /** The leave writing it (#117), recorded in `attendance.leave_id`. */
  leaveId: string;
}

/**
 * Writes a leave mark (`source = 'leave'`, `leave_id = leaveId`) at the command's instant. A real mark
 * always wins, so with a non-leave mark present it's a no-op (`unchanged`, no event). Another leave's
 * mark is replaced and becomes this leave's. A write for a leave that is no longer approved is
 * superseded. Checks as `attendance.record`.
 */
export async function writeLeaveMark(
  tx: CommandTx,
  ctx: HandlerContext,
  input: WriteLeaveMarkInput,
): Promise<{ outcome: WriteOutcome }> {
  const orgId = tenantOf(ctx);
  await markableEvent(tx, orgId, input);
  const [real] = await tx
    .select({ source: attendance.source })
    .from(attendance)
    .where(
      and(
        eq(attendance.orgId, orgId),
        eq(attendance.orgPersonId, input.orgPersonId),
        eq(attendance.eventId, input.eventId),
      ),
    );
  if (real && real.source !== 'leave') return { outcome: 'unchanged' };
  const { outcome } = await writeMark(
    tx,
    ctx,
    {
      orgId,
      ...input,
      source: 'leave',
      attendanceNote: null,
      recordedAt: truncateInstant(ctx.now),
    },
    (current) => current.source === 'leave',
  );
  return { outcome };
}
