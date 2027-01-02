// #381, D11. This checks a warning acknowledgement. It cannot grant permission.
import type { TimeContext } from '@tactus/clock';
import { z } from 'zod';

const id = z.uuid().toLowerCase();
const acknowledgement = z.strictObject({
  /** Server reference to one immutable command, including its exact input. */
  operationId: id,
  /** Changes with the applicable policy, matched facts or displayed warning. */
  decisionId: id,
});
const binding = acknowledgement.extend({
  orgId: id,
  actorOrgPersonId: id,
  orgPersonId: id,
});

export type AttendanceAcknowledgement = z.input<typeof acknowledgement>;
export type AttendanceWarningBinding = z.input<typeof binding>;

/**
 * Trusted command-side inputs only, except for the two submitted IDs. Resolve
 * current anew under lock after wall-clock authorization and policy evaluation.
 * Null means no override record. The command owns denial, refresh and replay.
 */
export function planAttendanceOverride(
  ctx: Pick<TimeContext, 'timeTravel'> & {
    issued: AttendanceWarningBinding;
    current: AttendanceWarningBinding | null;
    /** A missing idempotency lookup cannot authorize a new record. */
    alreadyRecorded: boolean | null;
  },
  submitted: unknown,
) {
  if (ctx.timeTravel !== null || ctx.alreadyRecorded !== false) return null;
  const original = binding.safeParse(ctx.issued);
  const latest = binding.safeParse(ctx.current);
  const response = acknowledgement.safeParse(submitted);
  if (!original.success || !latest.success || !response.success) return null;
  const now = latest.data;
  if (
    original.data.orgId !== now.orgId ||
    original.data.actorOrgPersonId !== now.actorOrgPersonId ||
    original.data.orgPersonId !== now.orgPersonId ||
    original.data.operationId !== now.operationId ||
    original.data.decisionId !== now.decisionId ||
    response.data.operationId !== now.operationId ||
    response.data.decisionId !== now.decisionId
  )
    return null;

  // Persist with the authorized operation under a unique (orgId, operationId).
  // Resolve configured recipients privately. Never forward a reason or note.
  return {
    audit: now,
    notifyConfigured: { orgId: now.orgId, operationId: now.operationId },
  };
}
