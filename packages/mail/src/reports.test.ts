import { Temporal } from '@tactus/clock';
import {
  createGroupCommand,
  reportPermissions,
  runCommand,
  setPipelineSectionsCommand,
  updateCustomFieldCommand,
  withReadTransaction,
} from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_CUSTOM_FIELDS,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_EVENTS,
  ORG_A_POSITIONS,
  ORG_A_PRODUCTIONS,
  PERSON_UNLINKED,
  PERSON_LINKED,
  seedCustomFields,
  withNow,
  ORG_B_PEOPLE,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import { setupNotifications } from './fixtures/notifications.ts';
import { firesAt, setupReports } from './fixtures/reports.ts';
import { MailSendError } from './index.ts';

dbTest(
  'invariant 22: cron fan-out, pinned planning, concurrent runs, capture and a closed live gate',
  async ({ freshDb }) => {
    const a = await setupNotifications(freshDb);
    const b = await setupNotifications(freshDb, ORG_B);
    const { create, execute, tick, readRuns, replay, capture } =
      await setupReports(a);
    const schedule = await create('Synthetic');
    const other = await create('Synthetic', {}, ORG_B);
    expect(await replay(other)).toMatchObject([{ mail: null }]);
    await asTenant(a.client, ORG_B, () =>
      a.client.query(
        'update org_person set email=$1 where org_id=$2 and id=$3',
        ['linked@example.test', ORG_B, ORG_B_PEOPLE[0]?.id],
      ),
    );
    await asTenant(a.client, ORG_A, () =>
      a.client.query(
        "insert into rsvp(org_id,id,org_person_id,event_id,value,source,recorded_at) values ($1,$2,$3,$4,'yes','self',$5)",
        [
          ORG_A,
          uuidv7(a.ctx.clock),
          ORG_A_PEOPLE[0]?.id,
          ORG_A_EVENTS.winter.rehearsal1,
          firesAt.add({ seconds: 30 }).toString(),
        ],
      ),
    );
    await asTenant(a.client, ORG_A, () =>
      a.client.query(
        'insert into position_holder(org_id,id,org_person_id,position_id,valid_during) values($1,$2,$3,$4,tstzrange($5,null))',
        [
          ORG_A,
          uuidv7(a.ctx.clock),
          ORG_A_PEOPLE[0]?.id,
          ORG_A_POSITIONS.sectionLeader,
          firesAt.add({ seconds: 20 }).toString(),
        ],
      ),
    );
    expect(
      await replay({
        ...schedule,
        recipients: [
          { kind: 'position', positionId: ORG_A_POSITIONS.sectionLeader },
        ],
      }),
    ).toEqual([]);
    const plans = await replay(schedule);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.mail?.subject).toMatch(/RSVPs 7:00\sPM/);
    expect(plans[0]?.mail?.text).toContain('Lin pending');
    expect(plans[0]?.mail?.html).toContain('Lin pending');
    // The event still warrants a report when every visible row is filtered out.
    expect(
      await replay({ ...schedule, parameters: { includeMissing: false } }),
    ).toMatchObject([
      {
        mail: {
          text: 'No RSVPs to list.',
          html: '<pre>No RSVPs to list.</pre>',
        },
      },
    ]);
    expect(await a.jobs()).toEqual([]);
    await expect(
      replay({ ...schedule, kind: 'unknown' }),
    ).rejects.toMatchObject({ code: 'unknown_kind' });
    await expect(
      replay({ ...schedule, parameters: { invalid: true } }),
    ).rejects.toMatchObject({ code: 'invalid_parameters' });
    await expect(replay({ ...schedule, kind: 'writer' })).rejects.toMatchObject(
      { cause: { code: '25006' } },
    );
    const envelopes = await tick();
    expect(envelopes.map((e) => e.orgId)).toEqual([ORG_A, ORG_B]);
    const run = () => execute('notify.org_tick', envelopes[0]);
    await Promise.all([run(), run()]);
    await run();
    await execute('notify.org_tick', envelopes[1]);
    expect(await readRuns()).toMatchObject([
      { recipientCount: 1, excludedCount: 2, outcome: 'sent', firesAt },
    ]);
    expect(capture.text()).toContain('report recipients excluded');
    expect((await a.read()).notifications).toMatchObject([
      { category: 'admin_reports', email: plans[0]?.mail },
    ]);
    for (const org of [a, b]) {
      const jobs = await org.jobs();
      expect(jobs).toHaveLength(1);
      for (const job of jobs) await execute(job.task_identifier, job.payload);
    }
    expect(await a.captured()).toHaveLength(1);
    expect((await b.read()).deliveries).toMatchObject([
      { errorKind: 'live_not_ready' },
    ]);
    expect(a.provider.sent).toEqual([]);
  },
);

dbTest(
  'suppression, inactive schedules, failures and stale occurrences are terminal and safe',
  async ({ freshDb }) => {
    const fixture = await setupNotifications(freshDb);
    const { create, tick, execute, readRuns, capture } =
      await setupReports(fixture);
    await create('Disabled', { active: false });
    await create('Stale', { cadence: { weekdays: [6], time: '20:00' } });
    await create('Silent', { kind: 'silent' });
    await create('Broken', { kind: 'broken' });
    const [payload] = await tick();
    await execute('notify.org_tick', payload);
    await execute('notify.org_tick', payload);
    const rows = await readRuns();
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(
      expect.objectContaining({ outcome: 'failed', errorKind: 'plan_error' }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        outcome: 'nothing_to_send',
        recipientCount: 0,
      }),
    );
    expect(await fixture.jobs()).toEqual([]);
    expect(capture.text()).not.toContain('synthetic-private-error');
    expect(capture.text().match(/report planning failed/g)).toHaveLength(1);
    expect(capture.text().match(/stale reports skipped/g)).toHaveLength(1);
  },
);

dbTest(
  'a stale pipeline section records a failed occurrence without sending a partial report',
  async ({ freshDb }) => {
    const fixture = await setupNotifications(freshDb);
    const { pool, ctx, client } = fixture;
    const { create, tick, execute, readRuns, capture } =
      await setupReports(fixture);
    await seedCustomFields(client);
    const field = ORG_A_CUSTOM_FIELDS.voiceRange;
    const name = 'Synthetic high voices';
    const { groupId } = await runCommand(pool, ctx, createGroupCommand, {
      name,
      kind: 'expression',
      expression: {
        version: 1,
        root: { kind: 'customField', field, test: { op: 'eq', value: 'high' } },
      },
    });
    await runCommand(pool, ctx, setPipelineSectionsCommand, {
      sections: [
        { groupId: ORG_A_GROUPS.socialEmails, emphasis: 'info' },
        { groupId, emphasis: 'action' },
      ],
    });
    const schedule = await create('Synthetic pipeline', {
      kind: 'pipeline',
      cadence: { weekdays: [5], time: '09:00' },
    });
    await runCommand(pool, ctx, updateCustomFieldCommand, {
      fieldId: field,
      retireOptions: ['high'],
    });
    const now = Temporal.Instant.from('2026-11-20T14:01:00Z');
    const [payload] = await tick(now);
    await execute('notify.org_tick', payload, now);
    expect(await readRuns()).toMatchObject([
      {
        scheduleId: schedule.id,
        outcome: 'failed',
        errorKind: 'plan_error',
        recipientCount: 0,
      },
    ]);
    expect((await fixture.read()).notifications).toEqual([]);
    expect(await fixture.jobs()).toEqual([]);
    expect(capture.text()).toContain('report planning failed');
    expect(capture.text()).not.toContain(name);
  },
);

dbTest(
  'rechecks current report access before sending even when the destination is allowlisted',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, execute, readRuns } = await setupReports(f);
    await f.allow('linked@example.test');
    await create('Allowed');
    await create('Revoked');
    const [payload] = await tick();
    await execute('notify.org_tick', payload);
    const jobs = await f.jobs();
    expect(jobs).toHaveLength(2);
    await execute('notify.deliver_email', jobs[0]?.payload);
    expect(f.provider.sent).toHaveLength(1);
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        "update policy_binding set audience=$1 where org_id=$2 and policy='login_access'",
        [
          { version: 1, root: { kind: 'people', ids: [ORG_A_PEOPLE[1]?.id] } },
          ORG_A,
        ],
      ),
    );
    // Two workers see the same revoked recipient. Only one can record the exclusion.
    const deliver = () => execute('notify.deliver_email', jobs[1]?.payload);
    await Promise.all([deliver(), deliver()]);
    expect(f.provider.sent).toHaveLength(1);
    expect((await f.read()).deliveries.map((d) => d.status).sort()).toEqual([
      'failed',
      'sent',
    ]);
    expect((await readRuns()).map((r) => r.excludedCount).sort()).toEqual([
      2, 3,
    ]);
  },
);

dbTest(
  'a failed permission query excludes only that candidate in the planning snapshot',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, execute, readRuns, reports, capture } =
      await setupReports(f);
    // The winter production manager is checked after the linked administrator.
    const manager = ORG_A_PEOPLE[2];
    if (!manager) throw new Error('Missing fixture recipient');
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        'update org_person set person_id=$1, email=$2 where org_id=$3 and id=$4',
        [PERSON_UNLINKED, 'manager@example.test', ORG_A, manager.id],
      ),
    );
    await create('Permission query failure');
    const [payload] = await tick();
    const lookup = vi
      .spyOn(reports, 'permissions')
      .mockImplementationOnce(async (tx) => {
        await tx.execute(sql`select 1 / 0`);
        return null;
      });
    await execute('notify.org_tick', payload);
    expect(lookup.mock.settledResults[0]).toMatchObject({
      type: 'rejected',
      value: { cause: { code: '22012' } },
    });
    expect(await readRuns()).toMatchObject([
      { outcome: 'sent', recipientCount: 1, excludedCount: 2 },
    ]);
    expect((await f.read()).notifications).toMatchObject([
      { recipientOrgPersonId: manager.id },
    ]);
    expect(await f.jobs()).toHaveLength(1);
    expect(capture.text().match(/report recipients excluded/g)).toHaveLength(1);
  },
);

for (const behavior of ['throws', 'returns false', 'returns true'] as const)
  dbTest(
    'a delivery permission query fails and the checker ' + behavior,
    async ({ freshDb }) => {
      const f = await setupNotifications(freshDb);
      const { create, tick, execute, readRuns, reports } =
        await setupReports(f);
      if (behavior !== 'returns false') await f.allow('linked@example.test');
      await create('Queued permission failure');
      const [payload] = await tick();
      await execute('notify.org_tick', payload);
      expect(await readRuns()).toMatchObject([{ excludedCount: 2 }]);
      const [job] = await f.jobs();
      if (!job) throw new Error('Missing queued delivery');

      let failure: unknown;
      const lookup = vi
        .spyOn(reports, 'permissions')
        .mockImplementationOnce((tx) =>
          Promise.resolve({
            async can() {
              try {
                await tx.execute(sql`select 1 / 0`);
                return true;
              } catch (error) {
                failure = error;
                if (behavior === 'throws') throw error;
                return behavior === 'returns true';
              }
            },
          }),
        );
      const deliver = () => execute('notify.deliver_email', job.payload);
      await Promise.all([deliver(), deliver()]);
      expect(failure).toMatchObject({ cause: { code: '22012' } });
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(f.provider.sent).toEqual([]);
      expect(await f.captured()).toEqual([]);
      expect(await readRuns()).toMatchObject([{ excludedCount: 3 }]);
      const { deliveries, events } = await f.read();
      expect(deliveries).toMatchObject([
        { status: 'failed', errorKind: 'gate_error', attempts: 1 },
      ]);
      expect(
        events.filter((e) => e.type === 'notification_delivery.finished'),
      ).toEqual([
        {
          type: 'notification_delivery.finished',
          payload: {
            deliveryId: job.payload.payload.deliveryId,
            status: 'failed',
          },
        },
      ]);
    },
  );

dbTest(
  'a rejection after report authorization can still roll back the send savepoint',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, execute, readRuns } = await setupReports(f);
    await f.allow('linked@example.test');
    await create('Authorized report');
    const [payload] = await tick();
    await execute('notify.org_tick', payload);
    const [job] = await f.jobs();
    if (!job) throw new Error('Missing queued delivery');
    const send = vi
      .spyOn(f.provider, 'send')
      .mockRejectedValueOnce(new MailSendError('rejected'));
    await execute('notify.deliver_email', job.payload);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await f.read()).deliveries).toMatchObject([
      {
        status: 'failed',
        errorKind: 'provider_rejected',
        errorCode: 'rejected',
      },
    ]);
    expect(await readRuns()).toMatchObject([{ excludedCount: 2 }]);
  },
);

for (const first of ['run', 'skip', 'skip before failure'] as const)
  dbTest(
    'overlapping ticks at the one-hour cutoff decide an occurrence once: ' +
      first,
    async ({ freshDb }) => {
      const f = await setupNotifications(freshDb);
      const { create, tick, execute, readRuns, capture } =
        await setupReports(f);
      const schedule = await create(
        'Boundary',
        first === 'skip before failure' ? { kind: 'broken' } : {},
      );
      const early = firesAt.add({ minutes: 59 });
      const late = firesAt.add({ minutes: 60 });
      const [due] = await tick(early);
      const [stale] = await tick(late);
      if (first === 'run')
        await execute('notify.org_tick', stale, late, () =>
          execute('notify.org_tick', due, early),
        );
      else
        await execute('notify.org_tick', due, early, () =>
          execute('notify.org_tick', stale, late),
        );

      const { events, notifications } = await f.read();
      const skipped = events.filter(
        (e) => e.type === 'report_schedule.skipped',
      );
      const warnings = capture.text().match(/stale reports skipped/g) ?? [];
      expect(capture.text()).not.toContain('report planning failed');
      if (first === 'run') {
        expect(skipped).toEqual([]);
        expect(warnings).toEqual([]);
        expect(await readRuns()).toMatchObject([{ firesAt, outcome: 'sent' }]);
        expect(await f.jobs()).toHaveLength(1);
      } else {
        expect(skipped).toMatchObject([
          { payload: { scheduleId: schedule.id, skipped: 1 } },
        ]);
        expect(warnings).toHaveLength(1);
        expect(await readRuns()).toEqual([]);
        expect(notifications).toEqual([]);
        expect(await f.jobs()).toEqual([]);
      }
    },
  );

dbTest(
  'a linked member retains login but needs the event production at planning and delivery',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, execute, readRuns, replay } = await setupReports(f);
    const alto = ORG_A_PEOPLE[1];
    if (!alto?.email) throw new Error('Missing fixture recipient');
    const orgPersonId = alto.id;
    const recipients = [
      {
        kind: 'audience',
        expression: {
          version: 1,
          root: { kind: 'people', ids: [orgPersonId] },
        },
      },
    ];
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        'update org_person set person_id=$1 where org_id=$2 and id=$3',
        [PERSON_UNLINKED, ORG_A, orgPersonId],
      ),
    );
    const manage = (productionId: string, until: string | null) =>
      asTenant(f.client, ORG_A, () =>
        f.client.query(
          "insert into role_assignment(org_id,id,org_person_id,role,production_id,valid_during) values($1,$2,$3,'production_manager',$4,tstzrange($5,$6))",
          [
            ORG_A,
            uuidv7(f.ctx.clock),
            orgPersonId,
            productionId,
            firesAt.toString(),
            until,
          ],
        ),
      );
    await manage(ORG_A_PRODUCTIONS.spring, null);
    const checkScope = (at: typeof firesAt) =>
      withReadTransaction(f.pool, f.admin, async (tx) => {
        const permissions = await reportPermissions(tx, {
          orgId: ORG_A,
          orgPersonId,
          at,
        });
        expect(
          await permissions?.can('attendance:read', {
            kind: 'event',
            eventId: ORG_A_EVENTS.spring.rehearsal1,
          }),
        ).toBe(true);
        expect(
          await permissions?.can('attendance:read', {
            kind: 'event',
            eventId: ORG_A_EVENTS.winter.rehearsal1,
          }),
        ).toBe(false);
      });
    await checkScope(firesAt.add({ minutes: 1 }));
    const mismatch = await create('Different production', { recipients });
    expect(await replay(mismatch)).toEqual([]);
    const [payload] = await tick();
    await execute('notify.org_tick', payload);
    expect(await readRuns()).toMatchObject([
      { scheduleId: mismatch.id, recipientCount: 0, excludedCount: 1 },
    ]);
    expect(await f.jobs()).toEqual([]);
    expect((await f.read()).notifications).toEqual([]);

    await manage(
      ORG_A_PRODUCTIONS.winter,
      firesAt.add({ minutes: 2 }).toString(),
    );
    const expires = await create('Expiring scope', { recipients });
    await execute('notify.org_tick', payload);
    const jobs = await f.jobs();
    expect(jobs).toHaveLength(1);
    expect(await readRuns()).toContainEqual(
      expect.objectContaining({
        scheduleId: expires.id,
        recipientCount: 1,
        excludedCount: 0,
      }),
    );
    const later = firesAt.add({ minutes: 3 });
    await checkScope(later);
    await execute('notify.deliver_email', jobs[0]?.payload, later);
    expect(f.provider.sent).toEqual([]);
    expect(await f.captured()).toEqual([]);
    expect((await f.read()).deliveries).toMatchObject([{ status: 'failed' }]);
    expect(await readRuns()).toContainEqual(
      expect.objectContaining({ scheduleId: expires.id, excludedCount: 1 }),
    );
  },
);

for (const login of ['missing', 'unverified'] as const)
  dbTest(
    'excludes a linked contact whose login is ' +
      login +
      ' at planning and delivery',
    async ({ freshDb }) => {
      const f = await setupNotifications(freshDb);
      const { create, tick, execute, readRuns, replay } = await setupReports(f);
      const queued = await create('Verified at planning');
      const [payload] = await tick();
      await execute('notify.org_tick', payload);
      const jobs = await f.jobs();
      expect(jobs).toHaveLength(1);
      await withNow(f.client, () =>
        f.client.query(
          'update person set login_email=$1, email_verified=false where id=$2',
          [login === 'missing' ? null : 'linked@example.test', PERSON_LINKED],
        ),
      );
      const blocked = await create('No verified login');
      expect(await replay(blocked)).toEqual([]);
      await execute('notify.org_tick', payload);
      expect(await f.jobs()).toHaveLength(1);
      await execute('notify.deliver_email', jobs[0]?.payload);
      expect(f.provider.sent).toEqual([]);
      expect(await f.captured()).toEqual([]);
      expect((await f.read()).deliveries).toMatchObject([
        { status: 'failed', errorKind: 'gate_error' },
      ]);
      expect(await readRuns()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            scheduleId: queued.id,
            recipientCount: 1,
            excludedCount: 3,
          }),
          expect.objectContaining({
            scheduleId: blocked.id,
            recipientCount: 0,
            excludedCount: 3,
          }),
        ]),
      );
    },
  );

for (const change of [
  'address',
  'roles',
  'role revocation',
  'role expiry before send',
  'role expiry before capture',
] as const)
  dbTest(
    'delivery rechecks ' + change + ' after waiting for locks',
    async ({ freshDb }) => {
      const f = await setupNotifications(freshDb);
      const { create, tick, execute, readRuns } = await setupReports(f);
      if (change !== 'role expiry before capture')
        await f.allow('linked@example.test');
      await create('Concurrent change');
      const [payload] = await tick();
      await execute('notify.org_tick', payload);
      const [job] = await f.jobs();
      if (!job) throw new Error('Missing queued delivery');
      const startedAt = firesAt.add({ minutes: 1 });
      let now = startedAt;
      const clock = { now: () => now };
      const orgPersonId = ORG_A_PEOPLE[0]?.id;
      const endRoles = (until: typeof firesAt) =>
        f.client.query(
          "update role_assignment set valid_during=tstzrange(lower(valid_during),$1) where org_id=$2 and org_person_id=$3 and role <> 'member'",
          [until.toString(), ORG_A, orgPersonId],
        );
      const waitOnAllowlist =
        change === 'role expiry before send' ||
        change === 'role expiry before capture';
      const unrelated = 'unrelated@example.test';
      if (waitOnAllowlist) {
        await f.allow(unrelated);
        // No role edit is needed during the wait. Its validity ends on its own.
        await asTenant(f.client, ORG_A, () =>
          endRoles(startedAt.add({ seconds: 30 })),
        );
      }
      const locked = Promise.withResolvers<undefined>();
      const edit = asTenant(f.client, ORG_A, async () => {
        if (waitOnAllowlist)
          await f.client.query(
            'select id from mail_allowlist_entry where org_id=$1 and address=$2 for update',
            [ORG_A, unrelated],
          );
        else if (change === 'role revocation')
          await f.client.query(
            "select id from role_assignment where org_id=$1 and org_person_id=$2 and role <> 'member' for update",
            [ORG_A, orgPersonId],
          );
        else
          await f.client.query('select id from org where id=$1 for update', [
            ORG_A,
          ]);
        locked.resolve(undefined);
        // Advance time only once the worker is waiting on this transaction.
        await expect
          .poll(
            async () =>
              (
                await f.client.query<{ waiting: number }>(
                  'select 1 as waiting from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))',
                )
              ).rows,
            { timeout: 5000 },
          )
          .toHaveLength(1);
        now = startedAt.add({ minutes: 1 });
        if (waitOnAllowlist) return;
        if (change === 'address')
          await f.client.query(
            'update org_person set email=$1 where org_id=$2 and id=$3',
            ['changed@example.test', ORG_A, orgPersonId],
          );
        else await endRoles(change === 'roles' ? firesAt : now);
      });
      await Promise.all([
        edit,
        locked.promise.then(() =>
          execute('notify.deliver_email', job.payload, clock),
        ),
      ]);
      expect(f.provider.sent).toEqual([]);
      expect(await f.captured()).toEqual([]);
      const { deliveries } = await f.read();
      expect(deliveries).toMatchObject([
        { status: 'failed', errorKind: 'gate_error' },
      ]);
      expect(deliveries[0]?.updatedAt.equals(startedAt)).toBe(true);
      const { rows } = await asTenant(f.client, ORG_A, () =>
        f.client.query(
          `select a.recorded_at=$2 as audit_frozen, e.occurred_at=$2 as event_frozen
             from audit_log a join domain_event e using(org_id, xact_id)
             join audit_log warning using(org_id, xact_id)
            where a.org_id=$1 and a.table_name='notification_delivery' and a.op='update'
              and warning.table_name='report_run' and warning.op='update'
              and e.command='notification_delivery.send' and e.type='notification_delivery.finished'`,
          [ORG_A, startedAt.toString()],
        ),
      );
      expect(rows).toEqual([{ audit_frozen: true, event_frozen: true }]);
      expect(await readRuns()).toMatchObject([{ excludedCount: 3 }]);
    },
  );

dbTest(
  'report delivery holds shared locks on the schedule, recipient and access rows through the provider call',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, execute } = await setupReports(f);
    await f.allow('linked@example.test');
    const schedule = await create('Locks');
    const [payload] = await tick();
    await execute('notify.org_tick', payload);
    const [job] = await f.jobs();
    if (!job) throw new Error('Missing queued delivery');
    const orgPersonId = ORG_A_PEOPLE[0]?.id;
    // Probe the actual rows from a second connection while the recording provider runs.
    const send = f.provider.send.bind(f.provider);
    vi.spyOn(f.provider, 'send').mockImplementationOnce(async (mail) => {
      for (const [query, values] of [
        [
          'select id from report_schedule where org_id=$1 and id=$2 for update nowait',
          [ORG_A, schedule.id],
        ],
        [
          'select id from person where id=$1 for update nowait',
          [PERSON_LINKED],
        ],
        [
          'select id from org_person where org_id=$1 and id=$2 for update nowait',
          [ORG_A, orgPersonId],
        ],
        [
          "select id from policy_binding where org_id=$1 and policy='login_access' for update nowait",
          [ORG_A],
        ],
        [
          "select id from role_assignment where org_id=$1 and org_person_id=$2 and role='org_admin' for update nowait",
          [ORG_A, orgPersonId],
        ],
        [
          'select id from event where org_id=$1 and id=$2 for update nowait',
          [ORG_A, ORG_A_EVENTS.winter.rehearsal1],
        ],
      ] as const)
        await expect(
          asTenant(f.client, ORG_A, () => f.client.query(query, [...values])),
        ).rejects.toMatchObject({ code: '55P03' });
      return send(mail);
    });
    await execute('notify.deliver_email', job.payload);
    expect(f.provider.sent).toHaveLength(1);
  },
);
