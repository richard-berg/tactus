import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import {
  noTokenMinter,
  planReminderRun,
  type Occurrence,
  type ReminderRuleRow,
} from '@tactus/notify';
import { and, eq } from 'drizzle-orm';
import {
  pendingOccurrences,
  recordReminderFailureCommand,
  runReminderRuleCommand,
  RunReminderRuleInput,
  skipReminderOccurrencesCommand,
} from './reminder-run.ts';
import type { DueFinder, WorkerDeps } from './tick.ts';

async function runOccurrence(
  job: WorkerDeps,
  rule: ReminderRuleRow,
  occurrence: Occurrence,
) {
  const { firesAt } = occurrence;
  const input = {
    ruleId: rule.id,
    revision: rule.revision,
    occurrence: { ...occurrence, firesAt: firesAt.toString() },
  };
  let commit;
  try {
    const config = job.notifyConfig;
    if (!config) throw new Error('Missing notification configuration');
    const plan = await job.read(firesAt, (tx, ctx) =>
      planReminderRun(ctx, tx, rule, occurrence, {
        tokens: noTokenMinter,
        config,
      }),
    );
    commit = RunReminderRuleInput.parse({ ...input, plan });
  } catch {
    if (
      await job.run(recordReminderFailureCommand, {
        ...input,
        errorKind: 'plan_error',
      })
    )
      job.log.warn(
        { ruleId: rule.id, firesAt: input.occurrence.firesAt },
        'reminder planning failed',
      );
    return;
  }
  await job.run(runReminderRuleCommand, commit);
}

export const reminderFinder: DueFinder = {
  name: 'reminders',
  async run(job, { orgId }, window) {
    const r = schema.reminderRule;
    const { due, missed } = await job.read(window.upTo, async (tx) => {
      const rules = await tx
        .select()
        .from(r)
        .where(and(eq(r.orgId, orgId), eq(r.active, true)))
        .orderBy(r.id);
      const due: { rule: ReminderRuleRow; occurrence: Occurrence }[] = [];
      const missed: { ruleId: string; revision: string; through: string }[] =
        [];
      for (const rule of rules) {
        const pending = await pendingOccurrences(tx, rule, {
          after: rule.updatedAt.subtract({ microseconds: 1 }),
          upTo: window.upTo,
        });
        let through;
        for (const occurrence of pending) {
          if (Temporal.Instant.compare(occurrence.firesAt, window.after) <= 0)
            through = occurrence.firesAt;
          else due.push({ rule, occurrence });
        }
        if (through)
          missed.push({
            ruleId: rule.id,
            revision: rule.revision,
            through: through.toString(),
          });
      }
      return { due, missed };
    });
    for (const skip of missed) {
      const skipped = await job.run(skipReminderOccurrencesCommand, skip);
      if (skipped)
        job.log.warn(
          { ruleId: skip.ruleId, skipped },
          'stale reminders skipped',
        );
    }
    for (const { rule, occurrence } of due.sort((a, b) =>
      Temporal.Instant.compare(a.occurrence.firesAt, b.occurrence.firesAt),
    ))
      await runOccurrence(job, rule, occurrence);
  },
};
