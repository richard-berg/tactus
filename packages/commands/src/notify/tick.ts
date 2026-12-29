import { Temporal } from '@tactus/clock';
import { getOrg, schema } from '@tactus/db';
import {
  cadenceOccurrences,
  noTokenMinter,
  planReportRun,
  ReportPlanError,
  type TickWindow,
  type ReportScheduleRow,
} from '@tactus/notify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../define.ts';
import { CommandForbidden, CommandMisuseError } from '../errors.ts';
import { defineTask } from '../jobs.ts';
import {
  defineCron,
  defineTaskHandler,
  type JobContext,
} from '../jobs/define.ts';
import {
  lastReportDecision,
  runReportScheduleCommand,
  RunReportScheduleInput,
  recordReportFailureCommand,
  skipReportOccurrencesCommand,
} from './report-run.ts';

const tickInput = { tickAt: z.iso.datetime() };
export const orgTickTask = defineTask('notify.org_tick', tickInput);
export const fanOutTicksCommand = defineCommand({
  type: 'notify.fan_out_ticks',
  scope: 'platform',
  input: z.strictObject(tickInput),
  system: ['job.notify.tick'],
  authorize: () => Promise.reject(new CommandForbidden()),
  async handler(tx, _ctx, { tickAt }) {
    const orgs = await tx
      .select({ id: schema.org.id })
      .from(schema.org)
      .orderBy(schema.org.id);
    for (const { id } of orgs)
      await tx.forOrg(id, (org) =>
        org.enqueue(
          orgTickTask,
          { tickAt },
          { jobKey: 'org_tick:' + id + ':' + tickAt },
        ),
      );
  },
});

export const notifyTick = defineCron({
  name: 'notify.tick',
  pattern: '* * * * *',
  async handler(_args, job) {
    const tickAt = job.clock
      .now()
      .round({ smallestUnit: 'minute', roundingMode: 'floor' })
      .toString();
    await job.run(fanOutTicksCommand, { tickAt });
  },
});

export type WorkerDeps = JobContext & Required<Pick<JobContext, 'read'>>;
export interface DueFinder {
  name: string;
  run(
    job: WorkerDeps,
    org: { orgId: string },
    window: TickWindow,
  ): Promise<void>;
}

export function createTick(finders: readonly DueFinder[]) {
  const orgTick = defineTaskHandler(orgTickTask, async ({ tickAt }, job) => {
    const { orgId, read } = job;
    if (!read) throw new CommandForbidden();
    if (!orgId) throw new CommandMisuseError('scope_needs_org');
    const upTo = Temporal.Instant.from(tickAt);
    // A backlog of org jobs must not replay stale windows after a long outage.
    const now = job.clock
      .now()
      .round({ smallestUnit: 'minute', roundingMode: 'floor' });
    const after = now.subtract({ minutes: 60 });
    if (
      Temporal.Instant.compare(upTo, after) <= 0 ||
      Temporal.Instant.compare(upTo, now) > 0
    )
      return;
    for (const finder of finders)
      await finder.run({ ...job, read }, { orgId }, { after, upTo });
  });
  return { tick: notifyTick, orgTick };
}

const { reportSchedule: s } = schema;

async function runOccurrence(
  job: WorkerDeps,
  schedule: ReportScheduleRow,
  instant: Temporal.Instant,
) {
  const { id: scheduleId, revision } = schedule;
  const firesAt = instant.toString();
  const input = { scheduleId, revision, firesAt };
  const { reports: registry, notifyConfig: config } = job;
  let excludedCount = 0;
  let commit;
  try {
    if (!registry || !registry.get(schedule.kind))
      throw new ReportPlanError('unknown_kind');
    if (!config) throw new ReportPlanError('plan_error');
    const planned = await job.read(instant, (tx, ctx) =>
      planReportRun(ctx, tx, schedule, instant, {
        registry,
        config,
        tokens: noTokenMinter,
        onExcluded: (count) => {
          excludedCount = count;
        },
      }),
    );
    commit = RunReportScheduleInput.parse({ ...input, planned, excludedCount });
  } catch (error) {
    const errorKind =
      error instanceof ReportPlanError ? error.code : 'plan_error';
    if (await job.run(recordReportFailureCommand, { ...input, errorKind }))
      job.log.warn(
        { scheduleId, firesAt, errorName: errorKind },
        'report planning failed',
      );
    return;
  }
  if ((await job.run(runReportScheduleCommand, commit)) && excludedCount)
    job.log.warn(
      { scheduleId, firesAt, excludedCount },
      'report recipients excluded',
    );
}

export const reportScheduleFinder: DueFinder = {
  name: 'report_schedules',
  async run(job, { orgId }, window) {
    const work = await job.read(window.upTo, async (tx) => {
      const { timeZone } = await getOrg(tx);
      const schedules = await tx
        .select()
        .from(s)
        .where(and(eq(s.orgId, orgId), eq(s.active, true)))
        .orderBy(s.id);
      const due: { schedule: ReportScheduleRow; instant: Temporal.Instant }[] =
        [];
      const missed: {
        scheduleId: string;
        revision: string;
        through: string;
      }[] = [];
      for (const schedule of schedules) {
        const { id: scheduleId, revision, cadence } = schedule;
        const after = await lastReportDecision(tx, schedule);
        const stale = cadenceOccurrences(cadence, timeZone, {
          after,
          upTo: window.after,
        });
        const end = stale.at(-1);
        if (end)
          missed.push({
            scheduleId,
            revision,
            through: end.toString(),
          });
        for (const instant of cadenceOccurrences(cadence, timeZone, window))
          if (Temporal.Instant.compare(instant, after) > 0)
            due.push({ schedule, instant });
      }
      return { due, missed };
    });
    for (const skip of work.missed) {
      const skipped = await job.run(skipReportOccurrencesCommand, skip);
      if (skipped)
        job.log.warn(
          { scheduleId: skip.scheduleId, skipped },
          'stale reports skipped',
        );
    }
    for (const { schedule, instant } of work.due.sort((a, b) =>
      Temporal.Instant.compare(a.instant, b.instant),
    ))
      await runOccurrence(job, schedule, instant);
  },
};
