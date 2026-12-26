// `leave.request`, `leave.approve`, `leave.deny`, and `leave.withdraw` (#117), and
// `applyApprovedLeaves()`, which #32's event commands call. Approval writes a leave mark
// (`writeLeaveMark()`, `source = 'leave'`, `leave_id` = the leave) on each covered event without a real
// mark; withdrawal or denial after approval deletes exactly the marks with this `leave_id`, and the
// audit log keeps them. A real mark always wins (invariant 6). `leave_reason` is `sensitive`: no event,
// rejection, or error raised here carries it.
import { Temporal } from '@tactus/clock';
import {
  actorOrgPersonId,
  getOrg,
  getOrgSettings,
  leaveCoveredEvents,
  schema,
  truncateInstant,
  uuidv7,
} from '@tactus/db';
import {
  LeaveIdInput,
  leaveTransition,
  RequestLeaveInput,
  type LeaveStatus,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { writeLeaveMark } from '../attendance/marks.ts';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { postgresError } from '../pg-error.ts';
import { requireOrgPerson } from '../structure/shared.ts';

const { attendance, attendanceValueDef, leave } = schema;

type LeaveRow = typeof leave.$inferSelect;

/** The tenant's leave, locked `FOR NO KEY UPDATE` so transitions run one at a time, or `CommandNotFound`. */
async function lockLeave(
  tx: CommandTx,
  orgId: string,
  leaveId: string,
): Promise<LeaveRow> {
  const [row] = await tx
    .select()
    .from(leave)
    .where(and(eq(leave.orgId, orgId), eq(leave.id, leaveId)))
    .for('no key update');
  if (!row) throw new CommandNotFound();
  return row;
}

function checkTransition(from: string, to: LeaveStatus): void {
  if (!leaveTransition(from as LeaveStatus, to)) {
    throw new CommandRejected('invalid_transition', { status: 409 });
  }
}

/**
 * The org's leave attendance value, if it's set and `excused` (locked `FOR SHARE`, so its category
 * can't change underneath), else `null`.
 */
async function usableLeaveValue(
  tx: CommandTx,
  orgId: string,
): Promise<string | null> {
  const { leaveAttendanceValueId } = await getOrgSettings(tx);
  if (leaveAttendanceValueId === null) return null;
  const [value] = await tx
    .select({ category: attendanceValueDef.category })
    .from(attendanceValueDef)
    .where(
      and(
        eq(attendanceValueDef.orgId, orgId),
        eq(attendanceValueDef.id, leaveAttendanceValueId),
      ),
    )
    .for('share');
  return value?.category === 'excused' ? leaveAttendanceValueId : null;
}

/** Writes this leave's mark on each of `eventIds`; returns how many were written. */
async function writeMarks(
  tx: CommandTx,
  ctx: HandlerContext,
  row: Pick<LeaveRow, 'id' | 'orgPersonId'>,
  attendanceValueDefId: string,
  eventIds: readonly string[],
): Promise<number> {
  let written = 0;
  for (const eventId of eventIds) {
    const { outcome } = await writeLeaveMark(tx, ctx, {
      orgPersonId: row.orgPersonId,
      eventId,
      attendanceValueDefId,
      leaveId: row.id,
    });
    if (outcome === 'applied') written += 1;
  }
  return written;
}

/** Approves a locked `requested` leave and writes its marks; emits `leave.approved`. */
async function approve(
  tx: CommandTx,
  ctx: HandlerContext,
  row: LeaveRow,
  approverOrgPersonId: string | null,
): Promise<{ marksWritten: number }> {
  const orgId = row.orgId;
  const valueId = await usableLeaveValue(tx, orgId);
  if (valueId === null) {
    throw new CommandRejected('leave_value_not_configured', { status: 409 });
  }
  await tx
    .update(leave)
    .set({
      status: 'approved',
      approvedAt: truncateInstant(ctx.now),
      approverOrgPersonId,
    })
    .where(and(eq(leave.orgId, orgId), eq(leave.id, row.id)));
  const { timeZone } = await getOrg(tx);
  const { rows } = await tx.execute<{ event_id: string }>(
    sql`select c.event_id from ${leaveCoveredEvents(row.id, timeZone)} c order by c.event_id`,
  );
  const marksWritten = await writeMarks(
    tx,
    ctx,
    row,
    valueId,
    rows.map((r) => r.event_id),
  );
  await tx.emit({
    type: 'leave.approved',
    leaveId: row.id,
    orgPersonId: row.orgPersonId,
    status: 'approved',
    marksWritten,
  });
  return { marksWritten };
}

/** Deletes this leave's marks; returns how many. The audit log keeps them. */
async function removeMarks(
  tx: CommandTx,
  orgId: string,
  leaveId: string,
): Promise<number> {
  const deleted = await tx
    .delete(attendance)
    .where(and(eq(attendance.orgId, orgId), eq(attendance.leaveId, leaveId)))
    .returning({ id: attendance.id });
  return deleted.length;
}

/**
 * Inserts a leave as `requested` and emits `leave.requested`. Dates are inclusive, in the org's time
 * zone; `endsOn < startsOn` is `invalid_range` (422). Overlapping another requested or approved leave
 * of the person is `leave_overlap` (`leave_active_no_overlap` decides). If the org doesn't require
 * approval, it's approved at once with no approver, as `leave.approve` would (so the same
 * `leave_value_not_configured`). Returns `{ leaveId }`.
 */
export async function requestLeave(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RequestLeaveInput,
): Promise<{ leaveId: string }> {
  const orgId = tenantOf(ctx);
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  const startsOn = Temporal.PlainDate.from(input.startsOn);
  const endsOn = Temporal.PlainDate.from(input.endsOn);
  if (Temporal.PlainDate.compare(endsOn, startsOn) < 0) {
    throw new CommandRejected('invalid_range', { status: 422 });
  }
  const leaveId = uuidv7(ctx.clock);
  const row: LeaveRow = {
    orgId,
    id: leaveId,
    orgPersonId: input.orgPersonId,
    startsOn,
    endsOn,
    leaveReason: input.leaveReason ?? null,
    status: 'requested',
    approverOrgPersonId: null,
    approvedAt: null,
    endedAt: null,
  };
  try {
    await tx.insert(leave).values(row);
  } catch (error) {
    // Its Drizzle error quotes the insert's parameters, the reason included, so it never escapes.
    const pg = postgresError(error);
    if (pg?.code === '23P01' && pg.constraint === 'leave_active_no_overlap') {
      throw new CommandRejected('leave_overlap', { status: 409 });
    }
    throw error;
  }
  await tx.emit({
    type: 'leave.requested',
    leaveId,
    orgPersonId: input.orgPersonId,
    status: 'requested',
  });
  if (!(await getOrgSettings(tx)).leaveApprovalRequired) {
    await approve(tx, ctx, row, null);
  }
  return { leaveId };
}

export const requestLeaveCommand = defineCommand({
  type: 'leave.request',
  scope: 'org',
  input: RequestLeaveInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: requestLeave,
});

/**
 * Approves a `requested` leave (else `invalid_transition`): sets `approved_at` (never cleared, K8) and
 * the approver (the actor's OrgPerson, or `null`), then writes a leave mark on each covered event
 * without a real mark. The org's leave value must be set and `excused`, else
 * `leave_value_not_configured`. Emits `attendance.recorded` per mark, then `leave.approved`.
 */
export async function approveLeave(
  tx: CommandTx,
  ctx: HandlerContext,
  input: LeaveIdInput,
): Promise<{ marksWritten: number }> {
  const row = await lockLeave(tx, tenantOf(ctx), input.leaveId);
  checkTransition(row.status, 'approved');
  return approve(tx, ctx, row, await actorOrgPersonId(tx, ctx));
}

export const approveLeaveCommand = defineCommand({
  type: 'leave.approve',
  scope: 'org',
  input: LeaveIdInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: approveLeave,
});

/**
 * Ends a `requested` or `approved` leave (else `invalid_transition`). From `approved`, it sets
 * `ended_at` and deletes the leave's marks. Denying records the actor as the approver.
 */
async function end(
  tx: CommandTx,
  ctx: HandlerContext,
  leaveId: string,
  to: 'denied' | 'withdrawn',
): Promise<{ row: LeaveRow; marksRemoved: number }> {
  const orgId = tenantOf(ctx);
  const row = await lockLeave(tx, orgId, leaveId);
  checkTransition(row.status, to);
  const wasApproved = row.status === 'approved';
  await tx
    .update(leave)
    .set({
      status: to,
      ...(wasApproved ? { endedAt: truncateInstant(ctx.now) } : {}),
      ...(to === 'denied'
        ? { approverOrgPersonId: await actorOrgPersonId(tx, ctx) }
        : {}),
    })
    .where(and(eq(leave.orgId, orgId), eq(leave.id, row.id)));
  const marksRemoved = wasApproved ? await removeMarks(tx, orgId, row.id) : 0;
  return { row, marksRemoved };
}

/** Denies a `requested` or `approved` leave and emits `leave.denied`; see `end()`. */
export async function denyLeave(
  tx: CommandTx,
  ctx: HandlerContext,
  input: LeaveIdInput,
): Promise<{ marksRemoved: number }> {
  const { row, marksRemoved } = await end(tx, ctx, input.leaveId, 'denied');
  await tx.emit({
    type: 'leave.denied',
    leaveId: row.id,
    orgPersonId: row.orgPersonId,
    status: 'denied',
    marksRemoved,
  });
  return { marksRemoved };
}

export const denyLeaveCommand = defineCommand({
  type: 'leave.deny',
  scope: 'org',
  input: LeaveIdInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: denyLeave,
});

/** Withdraws a `requested` or `approved` leave and emits `leave.withdrawn`; see `end()`. */
export async function withdrawLeave(
  tx: CommandTx,
  ctx: HandlerContext,
  input: LeaveIdInput,
): Promise<{ marksRemoved: number }> {
  const { row, marksRemoved } = await end(tx, ctx, input.leaveId, 'withdrawn');
  await tx.emit({
    type: 'leave.withdrawn',
    leaveId: row.id,
    orgPersonId: row.orgPersonId,
    status: 'withdrawn',
    marksRemoved,
  });
  return { marksRemoved };
}

export const withdrawLeaveCommand = defineCommand({
  type: 'leave.withdraw',
  scope: 'org',
  input: LeaveIdInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: withdrawLeave,
});

/**
 * Writes leave marks on `eventId` for every approved leave that now covers it (decision 5), for
 * `event.create` and for `event.update` when the schedule or production changes. A mark it already has
 * stays, even if the event no longer overlaps a leave. Without a usable leave value it writes nothing.
 * Returns how many marks it wrote.
 */
export async function applyApprovedLeaves(
  tx: CommandTx,
  ctx: HandlerContext,
  eventId: string,
): Promise<number> {
  const orgId = tenantOf(ctx);
  // Without a usable value, don't wait on a leave. Withdrawal may itself be
  // waiting on a real attendance write whose guard needs this event.
  const valueId = await usableLeaveValue(tx, orgId);
  if (valueId === null) return 0;
  const { timeZone } = await getOrg(tx);
  const covering = await tx
    .select({ id: leave.id, orgPersonId: leave.orgPersonId })
    .from(leave)
    .where(
      and(
        eq(leave.orgId, orgId),
        eq(leave.status, 'approved'),
        sql`exists (select from ${leaveCoveredEvents(sql`${leave.id}`, timeZone)} c
          where c.event_id = ${eventId}::uuid)`,
      ),
    )
    .orderBy(leave.id)
    // Hold approval through the mark writes. If lockLeave() got there first,
    // PostgreSQL rechecks the approved status after waiting for it.
    .for('share');
  let written = 0;
  for (const row of covering) {
    written += await writeMarks(tx, ctx, row, valueId, [eventId]);
  }
  return written;
}
