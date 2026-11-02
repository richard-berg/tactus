// Leave events (#117). Payloads hold IDs, the resulting status, and counts: never the reason
// (`sensitive`) or the dates (`personal`). Consumers read those from state.
import { z } from 'zod';
import { LEAVE_STATUSES } from '../leave.ts';
import { defineEvent } from './define.ts';

const leave = {
  leaveId: z.uuid(),
  orgPersonId: z.uuid(),
  /** The leave's status after the change. */
  status: z.enum(LEAVE_STATUSES),
};

export const leaveRequested = defineEvent('leave.requested', leave);

export const leaveApproved = defineEvent('leave.approved', {
  ...leave,
  /** Leave marks written for covered events without a real mark. */
  marksWritten: z.int().nonnegative(),
});

export const leaveDenied = defineEvent('leave.denied', {
  ...leave,
  /** This leave's marks deleted (only when it had been approved). */
  marksRemoved: z.int().nonnegative(),
});

export const leaveWithdrawn = defineEvent('leave.withdrawn', {
  ...leave,
  marksRemoved: z.int().nonnegative(),
});

export const leaveEvents = [
  leaveRequested,
  leaveApproved,
  leaveDenied,
  leaveWithdrawn,
] as const;
