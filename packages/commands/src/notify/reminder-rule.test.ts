import { FixedClock, Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { ReminderRuleInput } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  ORG_A_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
  asTenant,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { runCommand, withReadTransaction } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import { commands } from '../registry.ts';
import { installReminderPresetCommand } from './reminder-preset.ts';
import {
  createMessageTemplateCommand,
  updateMessageTemplateCommand,
} from './message-template.ts';
import {
  createReminderRuleCommand,
  updateReminderRuleCommand,
  deleteReminderRuleCommand,
} from './reminder-rule.ts';
import {
  pendingOccurrences,
  recordReminderFailureCommand,
  runReminderRuleCommand,
} from './reminder-run.ts';

dbTest(
  'reminder revisions invalidate in-flight plans, no-ops emit nothing and only the org tick may record a run',
  async ({ freshDb }) => {
    const db = await freshDb.migrator();
    await seedTaxonomy(db);
    const pool = freshDb.appPool();
    const admin = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_LINKED },
    });
    const worker = context({
      orgId: ORG_A,
      actor: systemActor('job.notify.org_tick'),
    });
    const { templateId } = await runCommand(
      pool,
      admin,
      createMessageTemplateCommand,
      {
        name: 'Synthetic',
        kind: 'recurring',
        subject: 'Hello',
        body: 'Example',
      },
    );
    const input = {
      name: 'Rule',
      templateId,
      trigger: {
        kind: 'recurring',
        cadence: { weekdays: [6], time: '22:00' },
        contextProduction: null,
      },
      audience: {
        version: 1,
        root: { kind: 'people', ids: [ORG_A_PEOPLE[0]?.id] },
      },
    };
    await expect(
      runCommand(
        pool,
        { ...admin, actor: { kind: 'person', id: PERSON_UNLINKED } },
        createReminderRuleCommand,
        input,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const row = await runCommand(pool, admin, createReminderRuleCommand, input);
    const ruleId = row.id;
    const edit = { ruleId, ...input };
    expect(
      await runCommand(pool, admin, updateReminderRuleCommand, edit),
    ).toEqual(row);
    await expect(
      runCommand(
        pool,
        { ...admin, orgId: ORG_B },
        updateReminderRuleCommand,
        edit,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    for (const [kind, trigger] of [
      ['task_due_relative', 'task_due_relative'],
      ['recurring', 'event_relative'],
    ] as const)
      await expect(
        asTenant(db, ORG_A, () =>
          db.query(
            'update reminder_rule set trigger_kind=$1,trigger=$2 where org_id=$3 and id=$4',
            [kind, { kind: trigger }, ORG_A, ruleId],
          ),
        ),
      ).rejects.toMatchObject({ code: '23514' });
    const current = await runCommand(pool, admin, updateReminderRuleCommand, {
      ...edit,
      name: 'Edited',
    });
    const target = {
      ruleId,
      revision: row.revision,
      occurrence: {
        firesAt: '2026-11-01T02:00:00Z',
        key: 'recurring:2026-10-31',
        subject: null,
      },
    };
    const commit = {
      ...target,
      plan: { planned: [], suppressed: { leave: 0, cap: 0 }, noAddress: 0 },
    };
    await expect(
      runCommand(pool, admin, runReminderRuleCommand, commit),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await runCommand(pool, worker, runReminderRuleCommand, commit)).toBe(
      false,
    );
    const failure = {
      ...target,
      revision: current.revision,
      errorKind: 'plan_error',
    };
    expect(
      await runCommand(pool, worker, recordReminderFailureCommand, failure),
    ).toBe(true);
    expect(
      await runCommand(pool, worker, recordReminderFailureCommand, failure),
    ).toBe(false);
    const [run] = await withReadTransaction(pool, admin, (tx) =>
      tx.select().from(schema.reminderRun),
    );
    expect(run?.errorKind).toBe('plan_error');
    await runCommand(pool, admin, deleteReminderRuleCommand, { ruleId });
    await withReadTransaction(pool, admin, async (tx) => {
      expect(await tx.select().from(schema.reminderRun)).toEqual([]);
      const events = await tx
        .select({
          type: schema.domainEvent.type,
          payload: schema.domainEvent.payload,
        })
        .from(schema.domainEvent);
      expect(events).toHaveLength(5);
      expect(events).toEqual(
        expect.arrayContaining([
          { type: 'reminder_rule.created', payload: { ruleId } },
          { type: 'reminder_rule.changed', payload: { ruleId } },
          {
            type: 'reminder_run.completed',
            payload: {
              ruleId,
              runId: run?.id,
              outcome: 'failed',
              recipientCount: 0,
            },
          },
          { type: 'reminder_rule.deleted', payload: { ruleId } },
        ]),
      );
    });
  },
);

dbTest(
  'install emits both creation events and the preset IDs, rolls back either collision and refuses time travel',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const admin = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_LINKED },
    });
    const preset = 'unanswered_rsvp_nag';
    const install = () =>
      runCommand(pool, admin, installReminderPresetCommand, { preset });
    expect(commands).toContain(installReminderPresetCommand);
    await expect(
      runCommand(
        pool,
        { ...admin, timeTravel: { instant: SYNTHETIC_NOW } },
        installReminderPresetCommand,
        { preset },
      ),
    ).rejects.toMatchObject({ code: 'time_travel_active' });
    const { rule, template } = await install();
    const ruleId = rule.id;
    const templateId = template.id;
    expect(rule).toMatchObject({
      active: true,
      capCount: 1,
      capDays: 6,
      replyToPositionId: null,
      trigger: {
        kind: 'recurring',
        cadence: { weekdays: [2], time: '07:30' },
        contextProduction: { kind: 'current' },
        contextEventTypeIds: null,
      },
    });
    await expect(install()).rejects.toMatchObject({ code: 'name_taken' });
    await runCommand(pool, admin, updateMessageTemplateCommand, {
      templateId,
      name: 'Renamed',
    });
    await expect(install()).rejects.toMatchObject({ code: 'name_taken' });
    await withReadTransaction(pool, admin, async (tx) => {
      expect(await tx.select().from(schema.messageTemplate)).toMatchObject([
        { id: templateId, name: 'Renamed' },
      ]);
      expect(await tx.select().from(schema.reminderRule)).toHaveLength(1);
      const e = schema.domainEvent;
      expect(
        await tx
          .select({ type: e.type, payload: e.payload })
          .from(e)
          .orderBy(e.xactId, e.seq),
      ).toEqual([
        {
          type: 'message_template.created',
          payload: { templateId, kind: 'recurring' },
        },
        { type: 'reminder_rule.created', payload: { ruleId } },
        {
          type: 'reminder_preset.installed',
          payload: { preset, ruleId, templateId },
        },
        { type: 'message_template.changed', payload: { templateId } },
      ]);
    });
  },
);

dbTest(
  'saving a legacy recurring rule unchanged preserves its revision, cutoff and pending occurrence',
  async ({ freshDb }) => {
    const db = await freshDb.migrator();
    await seedTaxonomy(db);
    const pool = freshDb.appPool();
    const admin = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_LINKED },
    });
    const { rule } = await runCommand(
      pool,
      admin,
      installReminderPresetCommand,
      {
        preset: 'unanswered_rsvp_nag',
      },
    );
    const updatedAt = Temporal.Instant.from('2026-10-20T12:00:00Z');
    const skippedThrough = Temporal.Instant.from('2026-10-27T11:30:00Z');
    await asTenant(db, ORG_A, () =>
      db.query(
        `update reminder_rule set trigger = trigger - 'contextEventTypeIds',
          updated_at = $1, skipped_through = $2 where org_id = $3 and id = $4`,
        [updatedAt.toString(), skippedThrough.toString(), ORG_A, rule.id],
      ),
    );
    // Save one minute after Tuesday's fire time, before the worker has run.
    const now = Temporal.Instant.from('2026-11-03T12:31:00Z');
    const saved = await runCommand(
      pool,
      context({ orgId: ORG_A, actor: admin.actor, clock: new FixedClock(now) }),
      updateReminderRuleCommand,
      { ...ReminderRuleInput.strip().parse(rule), ruleId: rule.id },
    );
    expect(saved.revision).toBe(rule.revision);
    expect(saved.trigger).toEqual(rule.trigger);
    await withReadTransaction(pool, admin, async (tx) => {
      const [stored] = await tx.select().from(schema.reminderRule);
      if (!stored) throw new Error('Missing reminder rule');
      expect(stored.trigger).not.toHaveProperty('contextEventTypeIds');
      expect(stored.revision).toBe(rule.revision);
      expect(stored.updatedAt.equals(updatedAt)).toBe(true);
      expect(stored.skippedThrough?.equals(skippedThrough)).toBe(true);
      expect(await tx.select().from(schema.domainEvent)).toHaveLength(3);
      expect(
        await pendingOccurrences(tx, stored, {
          after: now.subtract({ hours: 1 }),
          upTo: now,
        }),
      ).toMatchObject([{ key: 'recurring:2026-11-03' }]);
    });
  },
);
