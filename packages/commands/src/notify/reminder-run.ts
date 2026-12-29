import { tenantOf } from '../people/profile.ts';
import { Temporal } from '@tactus/clock';
import { schema, uuidv7, type DbExecutor } from '@tactus/db';
import { NOTIFICATION_SUBJECTS } from '@tactus/domain';
import {
  cappedReminderRecipients,
  commitPlannedEmails,
  findOccurrences,
  type Occurrence,
  type ReminderRuleRow,
  type TickWindow,
} from '@tactus/notify';
import { and, eq, sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandForbidden } from '../errors.ts';
import {
  lockEventProduction,
  lockReminderSchedule,
} from '../schedule/shared.ts';
import { lockDefaultEnsemble } from '../structure/ensembles.ts';
import { reminderEmail } from './planned-email.ts';
import { lockReminderRule } from './reminder-rule.ts';

const { reminderRun: r, reminderSkip: skip } = schema;
const worker = {
  scope: 'org',
  system: ['job.notify.org_tick'],
  authorize: () => Promise.reject(new CommandForbidden()),
} as const;
const target = z.strictObject({ ruleId: z.uuid(), revision: z.uuid() });
const occurrence = target.extend({
  occurrence: z.strictObject({
    key: z.string(),
    firesAt: z.iso.datetime(),
    subject: z
      .strictObject({ type: z.enum(NOTIFICATION_SUBJECTS), id: z.uuid() })
      .nullable(),
    subjectEvent: z
      .strictObject({
        id: z.uuid(),
        productionId: z.uuid().nullable(),
        startsAt: z.iso.datetime(),
        endsAt: z.iso.datetime(),
      })
      .optional(),
  }),
});
const count = z.int().nonnegative();
export const RunReminderRuleInput = occurrence.extend({
  plan: z.strictObject({
    planned: z.array(reminderEmail),
    suppressed: z.strictObject({
      leave: count,
      cap: count,
      empty: count.default(0),
    }),
    noAddress: count,
  }),
});
export const RecordReminderFailureInput = occurrence.extend({
  errorKind: z.literal('plan_error'),
});

function skipKey({ key, firesAt }: Pick<Occurrence, 'key' | 'firesAt'>) {
  return key + '@' + firesAt.toString();
}

// Check runs by key. Distinct subjects can fire together,
// and the same subject can be rescheduled.
export async function pendingOccurrences(
  tx: DbExecutor,
  rule: ReminderRuleRow,
  window: TickWindow,
) {
  const { orgId, updatedAt, skippedThrough } = rule;
  let after = updatedAt.subtract({ microseconds: 1 });
  const recurring = rule.trigger.kind === 'recurring';
  for (const at of [window.after, recurring ? skippedThrough : null])
    if (at && Temporal.Instant.compare(at, after) > 0) after = at;
  const candidates = await findOccurrences(tx, { orgId }, rule, {
    after,
    upTo: window.upTo,
  });
  if (!candidates.length) return [];
  const keys = sql.param(candidates.map((o) => o.key));
  const existing = await tx
    .select({ key: r.occurrenceKey })
    .from(r)
    .where(
      and(
        eq(r.orgId, orgId),
        eq(r.ruleId, rule.id),
        sql`${r.occurrenceKey}=any(${keys}::text[])`,
      ),
    );
  const done = new Set(existing.map((row) => row.key));
  const pending = candidates.filter((o) => !done.has(o.key));
  if (recurring || !pending.length) return pending;
  // A skip applies only to the missed time. A moved subject may still run
  // if it never ran before. Different subjects can appear out of order.
  const skips = await tx
    .select({ key: skip.occurrenceKey, firesAt: skip.firesAt })
    .from(skip)
    .where(
      and(
        eq(skip.orgId, orgId),
        eq(skip.ruleId, rule.id),
        sql`${skip.occurrenceKey}=any(${keys}::text[])`,
      ),
    );
  const skipped = new Set(skips.map(skipKey));
  return pending.filter((o) => !skipped.has(skipKey(o)));
}

// Both runs and stale skips recheck eligibility. Take the default-ensemble
// lock before event and schedule locks, in the same order as org setup.
async function lockActiveRule(
  tx: CommandTx,
  orgId: string,
  { ruleId, revision }: z.infer<typeof target>,
) {
  const { rule, where } = await lockReminderRule(tx, orgId, ruleId);
  if (!rule?.active || rule.revision !== revision) return;
  const { trigger } = rule;
  if (trigger.kind === 'production_start_relative' && !trigger.ensembleId)
    await lockDefaultEnsemble(tx, orgId, 'shared');
  return { rule, where };
}

async function record(
  tx: CommandTx,
  ctx: HandlerContext,
  input:
    | z.infer<typeof RunReminderRuleInput>
    | z.infer<typeof RecordReminderFailureInput>,
) {
  const orgId = tenantOf(ctx);
  const {
    ruleId,
    occurrence: { key, subject, subjectEvent },
  } = input;
  const locked = await lockActiveRule(tx, orgId, input);
  if (!locked) return false;
  const { rule } = locked;
  // Wait for moves first, then all edits to this schedule. READ COMMITTED
  // gives the subsequent occurrence check a fresh snapshot after both waits.
  if (subjectEvent) {
    await lockEventProduction(tx, orgId, subjectEvent.id, 'shared');
    await lockReminderSchedule(
      tx,
      orgId,
      subjectEvent.productionId ?? subjectEvent.id,
      'exclusive',
    );
  }
  const firesAt = Temporal.Instant.from(input.occurrence.firesAt);
  const pending = await pendingOccurrences(tx, rule, {
    after: firesAt.subtract({ microseconds: 1 }),
    upTo: firesAt,
  });
  // The same fire time can hide a move, a longer event or a different first
  // event. Leave it pending for a fresh audience, leave check and rendering.
  if (
    !pending.some(
      (o) =>
        o.key === key &&
        o.subject?.type === subject?.type &&
        o.subject?.id === subject?.id &&
        isDeepStrictEqual(o.subjectEvent, subjectEvent),
    )
  )
    return false;

  const plan = 'plan' in input ? input.plan : null;
  const items = plan?.planned ?? [];
  // Also enforce the cap at commit under the rule lock. Delayed ticks and
  // simultaneous subjects may have planned before another run committed.
  const capped = await cappedReminderRecipients(
    tx,
    rule,
    items.map((i) => i.orgPersonId),
    ctx.now,
    'commit',
  );
  const eligible = items.filter((i) => !capped.has(i.orgPersonId));
  const recipientCount = eligible.length;
  const outcome = !plan
    ? 'failed'
    : recipientCount
      ? 'sent'
      : 'nothing_to_send';
  const runId = uuidv7(ctx.clock);
  const [inserted] = await tx
    .insert(r)
    .values({
      orgId,
      id: runId,
      ruleId,
      occurrenceKey: key,
      firesAt,
      subjectType: subject?.type ?? null,
      subjectId: subject?.id ?? null,
      outcome,
      recipientCount,
      suppressedLeave: plan?.suppressed.leave ?? 0,
      suppressedEmpty: plan?.suppressed.empty ?? 0,
      suppressedCap: (plan?.suppressed.cap ?? 0) + capped.size,
      noAddress: eligible.filter((i) => i.mail === null).length,
      errorKind: 'errorKind' in input ? input.errorKind : null,
      committedAt: ctx.now,
    })
    .onConflictDoNothing({ target: [r.orgId, r.ruleId, r.occurrenceKey] })
    .returning({ id: r.id });
  if (!inserted) return false;
  if (recipientCount)
    await commitPlannedEmails(
      tx,
      ctx,
      { origin: 'reminder', originId: ruleId, runId },
      eligible,
    );
  await tx.emit({
    type: 'reminder_run.completed',
    ruleId,
    runId,
    outcome,
    recipientCount,
  });
  return true;
}

export const runReminderRuleCommand = defineCommand({
  ...worker,
  type: 'reminder_rule.run',
  input: RunReminderRuleInput,
  handler: (tx, ctx, input) => record(tx, ctx, input),
});
export const recordReminderFailureCommand = defineCommand({
  ...worker,
  type: 'reminder_rule.record_failure',
  input: RecordReminderFailureInput,
  handler: (tx, ctx, input) => record(tx, ctx, input),
});
export const skipReminderOccurrencesCommand = defineCommand({
  ...worker,
  type: 'reminder_rule.skip',
  input: target.extend({ through: z.iso.datetime() }),
  async handler(tx, ctx, input) {
    const locked = await lockActiveRule(tx, tenantOf(ctx), input);
    if (!locked) return 0;
    const { rule, where } = locked;
    const { ruleId, through } = input;
    const stale = await pendingOccurrences(tx, rule, {
      after: rule.updatedAt.subtract({ microseconds: 1 }),
      upTo: Temporal.Instant.from(through),
    });
    const last = stale.at(-1);
    if (!last) return 0;
    if (rule.trigger.kind === 'recurring') {
      await tx
        .update(schema.reminderRule)
        .set({ skippedThrough: last.firesAt })
        .where(where);
    } else {
      // Keep even a long outage within the PostgreSQL parameter limit.
      for (let start = 0; start < stale.length; start += 1000) {
        await tx.insert(skip).values(
          stale.slice(start, start + 1000).map(({ key, firesAt }) => ({
            orgId: rule.orgId,
            id: uuidv7(ctx.clock),
            ruleId,
            occurrenceKey: key,
            firesAt,
          })),
        );
      }
    }
    await tx.emit({
      type: 'reminder_rule.skipped',
      ruleId,
      skipped: stale.length,
    });
    return stale.length;
  },
});
