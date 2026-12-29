import { FixedClock, Temporal, timeContext, type Clock } from '@tactus/clock';
import {
  createReportScheduleCommand,
  cronHandlers,
  reportPermissions,
  runCommand,
  taskHandlers,
  type TaskHandler,
  withReadTransaction,
} from '@tactus/commands';
import { createJobRunner } from '@tactus/commands/jobs';
import { schema, sensitiveColumns } from '@tactus/db';
import {
  createReportKindRegistry,
  inertTokenMinter,
  planReportRun,
  preRehearsalReportKind,
  pipelineReportKind,
  rehearsalDebriefReportKind,
  type ReportScheduleRow,
} from '@tactus/notify';
import { rsvpListReportKind } from '@tactus/notify/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import {
  ORG_A,
  ORG_B,
  ORG_A_POSITIONS,
  ORG_B_POSITIONS,
  ORG_A_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedRosters,
  withNow,
} from '@tactus/test-db/fixtures';
import { notificationSender } from '../index.ts';
import type { setupNotifications } from './notifications.ts';

export const firesAt = Temporal.Instant.from('2026-11-01T02:00:00Z');
const config = {
  mailDomain: 'mail.example.org',
  appOrigin: 'https://app.example.org',
};

export async function setupReports(
  fixture: Awaited<ReturnType<typeof setupNotifications>>,
) {
  const { pool, client, admin, mailer } = fixture;
  await seedRosters(client);
  await withNow(client, () =>
    client.query(
      'update person set login_email=email, email_verified=true where id in ($1,$2)',
      [PERSON_LINKED, PERSON_UNLINKED],
    ),
  );
  const capture = captureLogs();
  const kind = rsvpListReportKind;
  const reports = createReportKindRegistry(
    [
      kind,
      preRehearsalReportKind,
      pipelineReportKind,
      rehearsalDebriefReportKind,
      {
        ...kind,
        kind: 'silent',
        plan: () => Promise.resolve({ send: false as const }),
      },
      {
        ...kind,
        kind: 'broken',
        plan: () => Promise.reject(new Error('synthetic-private-error')),
      },
      {
        ...kind,
        kind: 'writer',
        async plan(_ctx, tx) {
          await tx.delete(schema.reportSchedule);
          return { send: false as const };
        },
      },
    ],
    reportPermissions,
  );
  const audience = {
    kind: 'audience',
    expression: {
      version: 1,
      root: { kind: 'people', ids: [ORG_A_PEOPLE[0]?.id] },
    },
  };
  async function create(
    name: string,
    patch: Record<string, unknown> = {},
    orgId = ORG_A,
  ) {
    return runCommand(
      pool,
      { ...admin, orgId },
      createReportScheduleCommand,
      {
        name,
        kind: kind.kind,
        cadence: {
          weekdays: [1, 2, 3, 4, 5, 6, 7],
          time: orgId === ORG_B ? '02:00' : '22:00',
        },
        recipients:
          orgId === ORG_A
            ? [
                audience,
                audience,
                { kind: 'position', positionId: ORG_A_POSITIONS.sectionLeader },
              ]
            : [{ kind: 'position', positionId: ORG_B_POSITIONS.sectionLeader }],
        ...patch,
      },
      { reports },
    );
  }
  function replay(schedule: ReportScheduleRow) {
    const ctx = {
      ...admin,
      orgId: schedule.orgId,
      ...timeContext(new FixedClock(firesAt.add({ minutes: 1 })), {
        instant: firesAt,
      }),
    };
    return withReadTransaction(pool, ctx, (tx) =>
      planReportRun(ctx, tx, schedule, firesAt, {
        registry: reports,
        tokens: inertTokenMinter,
        config,
      }),
    );
  }
  async function execute(
    taskName: string,
    payload: unknown,
    now: Temporal.Instant | Clock = firesAt.add({ minutes: 1 }),
    beforeCommit?: () => Promise<void>,
  ) {
    const clock = 'now' in now ? now : new FixedClock(now);
    const log = createLogger({
      clock,
      policy: redactionPolicy(sensitiveColumns(schema)),
      destination: capture.destination,
    });
    const jobs = createJobRunner({
      clock,
      log,
      pool,
      // Interleave a competing tick after discovery or planning, before the command locks.
      taskHandlers: beforeCommit
        ? taskHandlers.map<TaskHandler>((entry) => {
            if (entry.task.name !== 'notify.org_tick') return entry;
            return {
              task: entry.task,
              handler(args, job) {
                return entry.handler(args, {
                  ...job,
                  async run(command, input, options) {
                    await beforeCommit();
                    return job.run(command, input, options);
                  },
                });
              },
            };
          })
        : taskHandlers,
      cronHandlers,
      reports,
      notifyConfig: config,
      sendNotification: notificationSender(mailer()),
    });
    const task = jobs.options.taskList[taskName];
    if (!task) throw new Error('Missing task');
    await task(payload, {
      job: { id: '123', attempts: 1, max_attempts: 5 },
    } as Parameters<typeof task>[1]);
  }
  async function tick(now = firesAt.add({ minutes: 1 })) {
    await execute(
      'notify.tick',
      { _cron: { ts: now.toString(), backfilled: false } },
      now,
    );
    return (
      await client.query<{
        payload: { orgId: string; payload: { tickAt: string } };
      }>(
        "select p.payload from graphile_worker.jobs j join graphile_worker._private_jobs p using(id) where j.task_identifier='notify.org_tick' and p.payload->'payload'->>'tickAt'=$1 order by p.payload->>'orgId'",
        [now.toString()],
      )
    ).rows.map((row) => row.payload);
  }
  const readRuns = (orgId = ORG_A) =>
    withReadTransaction(pool, { ...admin, orgId }, (tx) =>
      tx.select().from(schema.reportRun),
    );
  return { capture, create, execute, tick, replay, readRuns, reports };
}
