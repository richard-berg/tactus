import { Temporal } from '@tactus/clock';
import { getOrg, schema, uuidv7, type DbExecutor } from '@tactus/db';
import {
  NotificationInbox,
  NOTIFICATION_SUBJECTS,
  REPORT_ERROR_KINDS,
  URGENCIES,
} from '@tactus/domain';
import {
  cadenceOccurrences,
  commitPlannedEmails,
  type PlannedEmail,
  type ReportScheduleRow,
} from '@tactus/notify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandForbidden } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { lockSchedule } from './report-schedule.ts';

const { reportRun: r, reportSchedule: s } = schema;
const system = ['job.notify.org_tick'] as const;
const authorize = () => Promise.reject(new CommandForbidden());
const occurrence = z.strictObject({
  scheduleId: z.uuid(),
  revision: z.uuid(),
  firesAt: z.iso.datetime(),
});
const address = z.strictObject({ address: z.string() });
const planned = z.strictObject({
  orgPersonId: z.uuid(),
  origin: z.literal('report'),
  originId: z.uuid(),
  category: z.literal('admin_reports'),
  urgency: z.enum(URGENCIES),
  inbox: NotificationInbox,
  subjectRef: z
    .strictObject({ type: z.enum(NOTIFICATION_SUBJECTS), id: z.uuid() })
    .nullable(),
  mail: z
    .strictObject({
      origin: z.strictObject({ kind: z.literal('org'), orgId: z.uuid() }),
      stream: z.literal('transactional'),
      from: address.extend({ name: z.string() }),
      replyTo: z.array(address).max(5),
      to: z.array(address).length(1),
      subject: z.string(),
      text: z.string(),
      html: z.string(),
      headers: z.strictObject({
        'Auto-Submitted': z.literal('auto-generated'),
      }),
      tags: z.strictObject({ category: z.literal('admin_reports') }),
    })
    .nullable(),
});
export const RunReportScheduleInput = occurrence.extend({
  planned: z.array(planned),
  excludedCount: z.int().nonnegative(),
});
export const RecordReportFailureInput = occurrence.extend({
  errorKind: z.enum(REPORT_ERROR_KINDS),
});

async function record(
  tx: CommandTx,
  ctx: HandlerContext,
  input:
    | z.infer<typeof RunReportScheduleInput>
    | z.infer<typeof RecordReportFailureInput>,
) {
  const orgId = tenantOf(ctx);
  const { scheduleId, revision } = input;
  const { schedule } = await lockSchedule(tx, orgId, scheduleId);
  if (!schedule?.active || schedule.revision !== revision) return false;
  const firesAt = Temporal.Instant.from(input.firesAt);
  if (
    schedule.skippedThrough &&
    Temporal.Instant.compare(firesAt, schedule.skippedThrough) <= 0
  )
    return false;
  // Check after the lock. A conflicting insert can assign an XID to an otherwise eventless no-op.
  const [existing] = await tx
    .select({ id: r.id })
    .from(r)
    .where(
      and(
        eq(r.orgId, orgId),
        eq(r.scheduleId, scheduleId),
        eq(r.firesAt, firesAt),
      ),
    );
  if (existing) return false;
  const items: PlannedEmail[] = 'planned' in input ? input.planned : [];
  const recipientCount = items.length;
  const outcome =
    'errorKind' in input
      ? 'failed'
      : recipientCount
        ? 'sent'
        : 'nothing_to_send';
  const runId = uuidv7(ctx.clock);
  const [inserted] = await tx
    .insert(r)
    .values({
      id: runId,
      orgId,
      revision,
      scheduleId,
      firesAt,
      outcome,
      recipientCount,
      committedAt: ctx.now,
      errorKind: 'errorKind' in input ? input.errorKind : null,
      excludedCount: 'excludedCount' in input ? input.excludedCount : 0,
    })
    .onConflictDoNothing({ target: [r.orgId, r.scheduleId, r.firesAt] })
    .returning({ id: r.id });
  if (!inserted) return false;
  if (recipientCount)
    await commitPlannedEmails(
      tx,
      ctx,
      { origin: 'report', originId: scheduleId, runId },
      items,
    );
  await tx.emit({
    type: 'report_run.completed',
    scheduleId,
    runId,
    firesAt: input.firesAt,
    outcome,
    recipientCount,
  });
  return true;
}

export const runReportScheduleCommand = defineCommand({
  type: 'report_schedule.run',
  scope: 'org',
  authorize,
  system,
  input: RunReportScheduleInput,
  handler: (tx, ctx, input) => record(tx, ctx, input),
});
export const recordReportFailureCommand = defineCommand({
  type: 'report_schedule.record_failure',
  scope: 'org',
  authorize,
  system,
  input: RecordReportFailureInput,
  handler: (tx, ctx, input) => record(tx, ctx, input),
});

// Count stale dates only since the latest decision. Include a fire exactly at creation.
export async function lastReportDecision(
  tx: DbExecutor,
  schedule: ReportScheduleRow,
) {
  const { orgId, id, updatedAt, skippedThrough } = schedule;
  const [last] = await tx
    .select({ at: r.firesAt })
    .from(r)
    .where(and(eq(r.orgId, orgId), eq(r.scheduleId, id)))
    .orderBy(desc(r.firesAt))
    .limit(1);
  let after = updatedAt.subtract({ microseconds: 1 });
  for (const at of [skippedThrough, last?.at])
    if (at && Temporal.Instant.compare(at, after) > 0) after = at;
  return after;
}

// Advance only on an outage. An ordinary minute must not write a row per schedule.
export const skipReportOccurrencesCommand = defineCommand({
  type: 'report_schedule.skip',
  scope: 'org',
  authorize,
  system,
  input: z.strictObject({
    scheduleId: z.uuid(),
    revision: z.uuid(),
    through: z.iso.datetime(),
  }),
  async handler(tx, ctx, { scheduleId, revision, through }) {
    const { schedule, where } = await lockSchedule(
      tx,
      tenantOf(ctx),
      scheduleId,
    );
    if (!schedule?.active || schedule.revision !== revision) return 0;
    // A competing tick may have committed a run or a partial skip since discovery.
    const after = await lastReportDecision(tx, schedule);
    const upTo = Temporal.Instant.from(through);
    if (Temporal.Instant.compare(upTo, after) <= 0) return 0;
    const { timeZone } = await getOrg(tx);
    const stale = cadenceOccurrences(schedule.cadence, timeZone, {
      after,
      upTo,
    });
    const skippedThrough = stale.at(-1);
    if (!skippedThrough) return 0;
    const skipped = stale.length;
    await tx.update(s).set({ skippedThrough }).where(where);
    await tx.emit({ type: 'report_schedule.skipped', scheduleId, skipped });
    return skipped;
  },
});
