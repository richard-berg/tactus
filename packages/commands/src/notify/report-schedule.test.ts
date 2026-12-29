import { schema } from '@tactus/db';
import { createReportKindRegistry } from '@tactus/notify';
import { rsvpListReportKind } from '@tactus/notify/testing';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  ORG_A_POSITIONS,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { runCommand, withReadTransaction } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  createReportScheduleCommand,
  updateReportScheduleCommand,
  deleteReportScheduleCommand,
  reportPermissions,
} from './report-schedule.ts';
import {
  recordReportFailureCommand,
  runReportScheduleCommand,
} from './report-run.ts';

dbTest(
  'no-op edits preserve a revision, real edits invalidate in-flight plans, and deletion removes runs',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const admin = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_LINKED },
    });
    const worker = context({
      orgId: ORG_A,
      actor: systemActor('job.notify.org_tick'),
    });
    const options = {
      reports: createReportKindRegistry(
        [rsvpListReportKind],
        reportPermissions,
      ),
    };
    const input = {
      name: 'Synthetic report',
      kind: rsvpListReportKind.kind,
      cadence: { weekdays: [1], time: '22:00' },
      recipients: [
        { kind: 'position', positionId: ORG_A_POSITIONS.sectionCoordinator },
      ],
    };
    await expect(
      runCommand(
        pool,
        { ...admin, actor: { kind: 'person', id: PERSON_UNLINKED } },
        createReportScheduleCommand,
        input,
        options,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      runCommand(
        pool,
        admin,
        createReportScheduleCommand,
        {
          ...input,
          recipients: [
            {
              kind: 'audience',
              expression: {
                version: 1,
                root: {
                  kind: 'auditionStage',
                  category: 'accepted',
                  season: { kind: 'subject' },
                },
              },
            },
          ],
        },
        options,
      ),
    ).rejects.toMatchObject({
      code: 'invalid_audience',
      problemDetails: { issues: [{ code: 'subjectRefOutsideRule' }] },
    });
    const row = await runCommand(
      pool,
      admin,
      createReportScheduleCommand,
      input,
      options,
    );
    const scheduleId = row.id;
    const update = { ...input, scheduleId };
    expect(
      await runCommand(
        pool,
        admin,
        updateReportScheduleCommand,
        update,
        options,
      ),
    ).toEqual(row);
    await expect(
      runCommand(
        pool,
        { ...admin, orgId: ORG_B },
        updateReportScheduleCommand,
        update,
        options,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    const current = await runCommand(
      pool,
      admin,
      updateReportScheduleCommand,
      { ...update, name: 'Updated' },
      options,
    );
    const occurrence = {
      scheduleId,
      revision: row.revision,
      firesAt: SYNTHETIC_NOW.toString(),
      excludedCount: 0,
      planned: [],
    };
    await expect(
      runCommand(pool, admin, runReportScheduleCommand, occurrence),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(
      await runCommand(pool, worker, runReportScheduleCommand, occurrence),
    ).toBe(false);
    const failure = {
      scheduleId,
      revision: current.revision,
      firesAt: occurrence.firesAt,
      errorKind: 'plan_error',
    };
    expect(
      await runCommand(pool, worker, recordReportFailureCommand, failure),
    ).toBe(true);
    expect(
      await runCommand(pool, worker, recordReportFailureCommand, failure),
    ).toBe(false);
    const [run] = await withReadTransaction(pool, admin, (tx) =>
      tx.select().from(schema.reportRun),
    );
    expect(run?.errorKind).toBe('plan_error');
    await runCommand(pool, admin, deleteReportScheduleCommand, { scheduleId });
    await withReadTransaction(pool, admin, async (tx) => {
      expect(await tx.select().from(schema.reportRun)).toEqual([]);
      const events = await tx
        .select({
          type: schema.domainEvent.type,
          payload: schema.domainEvent.payload,
        })
        .from(schema.domainEvent);
      expect(events).toHaveLength(4);
      expect(events).toEqual(
        expect.arrayContaining([
          {
            type: 'report_schedule.created',
            payload: { scheduleId, kind: input.kind },
          },
          { type: 'report_schedule.changed', payload: { scheduleId } },
          { type: 'report_schedule.deleted', payload: { scheduleId } },
          {
            type: 'report_run.completed',
            payload: {
              scheduleId,
              runId: run?.id,
              outcome: 'failed',
              recipientCount: 0,
              firesAt: failure.firesAt,
            },
          },
        ]),
      );
    });
  },
);
