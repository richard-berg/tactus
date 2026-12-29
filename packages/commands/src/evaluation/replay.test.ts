import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import {
  createMessageTemplateCommand,
  createReminderRuleCommand,
} from '../notify/index.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import { replayScheduledRunCommand as replay } from './replay.ts';

dbTest(
  'replay requires a current admin, refuses system actors and records an empty run without queuing a refresh',
  async ({ freshDb }) => {
    expect(commands).toContain(replay);
    const db = await freshDb.migrator();
    await seedTaxonomy(db);
    const pool = freshDb.appPool();
    const admin = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_LINKED },
    });
    const { templateId } = await runCommand(
      pool,
      admin,
      createMessageTemplateCommand,
      {
        name: 'Synthetic',
        kind: 'recurring',
        subject: 'Example',
        body: 'Example',
      },
    );
    const { id } = await runCommand(pool, admin, createReminderRuleCommand, {
      name: 'Synthetic',
      templateId,
      trigger: {
        kind: 'recurring',
        cadence: { weekdays: [2], time: '18:30' },
        contextProduction: null,
      },
      audience: {
        version: 1,
        root: { kind: 'people', ids: [ORG_A_PEOPLE[0]?.id] },
      },
    });
    const input = {
      target: { kind: 'reminder_rule', id },
      asOf: SYNTHETIC_NOW,
      planned: [],
    };
    const options = {
      replayMailer: {
        send: () => Promise.reject(new Error('Unexpected capture')),
      },
    };
    await expect(
      runCommand(
        pool,
        { ...admin, actor: systemActor('job.notify.org_tick') },
        replay,
        input,
        options,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      runCommand(pool, { ...admin, orgId: ORG_B }, replay, input, options),
    ).rejects.toMatchObject({ code: 'not_found' });
    const queue = async () =>
      (
        await db.query<Record<string, unknown>>(
          'select * from graphile_worker.jobs order by id',
        )
      ).rows;
    const before = await queue();
    await expect(
      runCommand(pool, admin, replay, input, options),
    ).resolves.toEqual([]);
    expect(await queue()).toEqual(before);
    await asTenant(db, ORG_A, async () => {
      const { rows } = await db.query(
        "select payload from domain_event where org_id=$1 and type='scheduled_run.replayed'",
        [ORG_A],
      );
      expect(rows).toEqual([
        {
          payload: {
            targetKind: 'reminder_rule',
            targetId: id,
            asOf: SYNTHETIC_NOW.toString(),
            capturedCount: 0,
          },
        },
      ]);
      await db.query(
        'update org_person set person_id=$1 where org_id=$2 and id=$3',
        [PERSON_UNLINKED, ORG_A, ORG_A_PEOPLE[1]?.id],
      );
    });
    const member = {
      ...admin,
      actor: { kind: 'person' as const, id: PERSON_UNLINKED },
    };
    await expect(
      runCommand(pool, member, replay, input, options),
    ).rejects.toMatchObject({ code: 'forbidden' });
  },
);
