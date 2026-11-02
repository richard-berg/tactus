// Leave of absence (domain model §4, #117): statuses, the transition rule (decision 7), and the
// commands' input contracts. Dates are inclusive local dates in the org's time zone (decision 1);
// `dateRangeToInstants()` converts them. `leaveReason` is `sensitive` (ADR-017), named for its column
// so key redaction catches it. Every error message here is fixed text that never quotes the input.
import { z } from 'zod';
import { IsoDate } from './structure.ts';

export const LEAVE_STATUSES = [
  'requested',
  'approved',
  'denied',
  'withdrawn',
] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

/** The statuses that block another leave over the same dates (decision 3). */
export const ACTIVE_LEAVE_STATUSES = ['requested', 'approved'] as const;

const TRANSITIONS: Readonly<Record<LeaveStatus, readonly LeaveStatus[]>> = {
  requested: ['approved', 'denied', 'withdrawn'],
  approved: ['withdrawn', 'denied'],
  denied: [],
  withdrawn: [],
};

/**
 * Whether a leave may move from `from` to `to` (decision 7): `requested → approved | denied |
 * withdrawn`; `approved → withdrawn | denied`; `denied` and `withdrawn` are final.
 */
export function leaveTransition(from: LeaveStatus, to: LeaveStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

const id = z.uuid({ error: 'Invalid ID' });

/** `sensitive`: may be health-related (Art. 9). */
const LeaveReason = z
  .string({ error: 'Invalid reason' })
  .max(2000, { error: 'Invalid reason' });

export const RequestLeaveInput = z.object({
  orgPersonId: id,
  /** The first day, in the org's time zone. */
  startsOn: IsoDate,
  /** The last day (inclusive). */
  endsOn: IsoDate,
  leaveReason: LeaveReason.optional(),
});
export type RequestLeaveInput = z.infer<typeof RequestLeaveInput>;

export const LeaveIdInput = z.object({ leaveId: id });
export type LeaveIdInput = z.infer<typeof LeaveIdInput>;
