import { schema } from '@tactus/db';
import {
  SENSITIVE_COLUMN_AREAS,
  type CreateAuditionInput,
  type UpdateAuditionInput,
  type SetAuditionStageInput,
  type LeaveIdInput,
  type RecordAttendanceInput,
  type RecordRsvpInput,
  type RequestLeaveInput,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandNotFound } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { operatorOrCheck, type Policy } from './authorize.ts';

// Neither leave nor audition commands can change the affected person.
// Resolve only that ID before permission to access the row is established.
async function affectedPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  table: typeof schema.leave | typeof schema.audition,
  id: string,
) {
  const [row] = await tx
    .select({ orgPersonId: table.orgPersonId })
    .from(table)
    .where(and(eq(table.orgId, tenantOf(ctx)), eq(table.id, id)));
  if (!row) throw new CommandNotFound();
  return row.orgPersonId;
}

export function manageRsvp(
  tx: CommandTx,
  ctx: HandlerContext,
  { orgPersonId }: RecordRsvpInput,
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    if (!permissions.isSelf(orgPersonId))
      await permissions.assert('attendance:write', {
        kind: 'person',
        orgPersonId,
      });
  });
}

export function markAttendance(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordAttendanceInput,
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    const target = { kind: 'person', orgPersonId: input.orgPersonId } as const;
    await permissions.assert('attendance:write', target);
    if (input.attendanceNote !== undefined)
      await permissions.assert(
        `${SENSITIVE_COLUMN_AREAS['attendance.attendance_note']}:read_sensitive`,
        target,
      );
  });
}

export function requestOwnOrManageLeave(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RequestLeaveInput,
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    if (permissions.isSelf(input.orgPersonId)) return;
    const target = { kind: 'person', orgPersonId: input.orgPersonId } as const;
    await permissions.assert('attendance:write', target);
    if (input.leaveReason !== undefined)
      await permissions.assert(
        `${SENSITIVE_COLUMN_AREAS['leave.leave_reason']}:read_sensitive`,
        target,
      );
  });
}

function manageLeave(allowSelf: boolean) {
  return (tx: CommandTx, ctx: HandlerContext, { leaveId }: LeaveIdInput) =>
    operatorOrCheck(tx, ctx, async (permissions) => {
      const orgPersonId = await affectedPerson(tx, ctx, schema.leave, leaveId);
      if (allowSelf && permissions.isSelf(orgPersonId)) return;
      await permissions.assert('attendance:write', {
        kind: 'person',
        orgPersonId,
      });
    });
}

export const decideLeave = manageLeave(false);
export const withdrawOwnOrManageLeave = manageLeave(true);

function manageAudition(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ({ orgPersonId: string } | { auditionId: string }) & {
    auditionNotes?: string | null | undefined;
  },
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    const orgPersonId =
      'auditionId' in input
        ? await affectedPerson(tx, ctx, schema.audition, input.auditionId)
        : input.orgPersonId;
    const target = { kind: 'person', orgPersonId } as const;
    await permissions.assert('auditions:write', target);
    if (input.auditionNotes !== undefined)
      await permissions.assert(
        `${SENSITIVE_COLUMN_AREAS['audition.audition_notes']}:read_sensitive`,
        target,
      );
  });
}

export const addAudition: Policy<CreateAuditionInput> = manageAudition;
export const editAudition: Policy<UpdateAuditionInput> = manageAudition;
export const changeAuditionStage: Policy<SetAuditionStageInput> =
  manageAudition;
