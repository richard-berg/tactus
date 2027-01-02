import { AppError } from '@tactus/observability';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import { setupNotifications } from './fixtures/notifications.ts';
import { MailGateError, MailSendError } from './index.ts';
import { createRecordingMailProvider } from './testing.ts';

dbTest(
  'invariant 22: commit, rollback, envelope and counts are atomic, sorted and idempotent per run',
  async ({ freshDb }) => {
    const { plan, commit, jobs, read, runInfo } =
      await setupNotifications(freshDb);
    const items = await Promise.all(
      [0, 1, 2].map((index) => plan(index, 'reminders')),
    );
    const first = items[0];
    if (!first) throw new Error('No planned recipient');
    await expect(commit(items, true)).rejects.toThrow('Synthetic rollback');
    expect(await read()).toEqual({
      notifications: [],
      deliveries: [],
      events: [],
    });
    expect(await jobs()).toEqual([]);
    const { notificationIds, deliveryIds } = await commit([
      ...items.toReversed(),
      first,
    ]);
    expect(notificationIds).toHaveLength(3);
    expect(deliveryIds).toHaveLength(3);
    expect(await commit(items)).toEqual({
      notificationIds: [],
      deliveryIds: [],
    });
    const { notifications, deliveries, events } = await read();
    expect(notifications).toHaveLength(3);
    expect(deliveries).toHaveLength(3);
    const queued = await jobs();
    expect(queued).toHaveLength(3);
    for (const [i, item] of items.entries()) {
      const deliveryId = deliveryIds[i];
      if (!deliveryId) throw new Error('Missing delivery ID');
      expect(notifications[i]).toMatchObject({
        id: notificationIds[i],
        orgId: ORG_A,
        ...runInfo,
        recipientOrgPersonId: item.orgPersonId,
        payload: item.inbox,
        subjectType: 'event',
        subjectId: item.subjectRef?.id,
        createdAt: SYNTHETIC_NOW,
      });
      expect(notifications[i]?.email).toEqual(item.mail);
      expect(item.mail?.headers).toEqual({
        'Auto-Submitted': 'auto-generated',
      });
      expect(item.mail).toMatchObject({
        origin: { kind: 'org', orgId: ORG_A },
        stream: 'transactional',
        tags: { category: 'reminders' },
      });
      expect(deliveries[i]).toMatchObject({
        id: deliveryId,
        notificationId: notificationIds[i],
        channel: 'email',
        status: 'queued',
        attempts: 0,
        toAddress: `member${String(i)}@example.org`,
      });
      expect(queued[i]).toMatchObject({
        task_identifier: 'notify.deliver_email',
        key: 'deliver:' + deliveryId,
        max_attempts: 5,
      });
      expect(queued[i]?.payload).toEqual({
        orgId: ORG_A,
        actor: { kind: 'system', purpose: 'job.synthetic_mail' },
        requestId: SYNTHETIC_REQUEST_ID,
        source: 'system',
        payload: { deliveryId },
      });
    }
    expect(events).toHaveLength(2);
    for (const count of [3, 0])
      expect(events).toContainEqual({
        type: 'notifications.committed',
        payload: { ...runInfo, notificationCount: count, deliveryCount: count },
      });
  },
);

dbTest(
  'rejects invalid mail and inbox payloads atomically and keeps inbox-only recipients',
  async ({ freshDb }) => {
    const { plan, commit, read, jobs } = await setupNotifications(freshDb);
    const first = await plan(0);
    const second = await plan(1);
    const mail = second.mail;
    if (!mail) throw new Error('Missing test mail');
    for (const patch of [
      { to: [] },
      { to: [...mail.to, ...mail.to] },
      { cc: mail.to },
      { bcc: mail.to },
      { origin: { kind: 'org', orgId: ORG_B } as const },
      { tags: { category: 'tasks' } },
    ])
      await expect(
        commit([first, { ...second, mail: { ...mail, ...patch } }]),
      ).rejects.toBeInstanceOf(AppError);
    await expect(
      commit([{ ...first, inbox: { title: 'x'.repeat(201), summary: '' } }]),
    ).rejects.toBeInstanceOf(AppError);
    expect(await read()).toEqual({
      notifications: [],
      deliveries: [],
      events: [],
    });
    expect((await commit([{ ...first, mail: null }])).deliveryIds).toEqual([]);
    expect((await read()).notifications).toMatchObject([
      { email: null, payload: first.inbox },
    ]);
    expect((await read()).deliveries).toEqual([]);
    expect(await jobs()).toEqual([]);
  },
);

dbTest(
  'live non-security mail fails closed, a foreign envelope does nothing, and repeated security jobs send once',
  async ({ freshDb }) => {
    const { enqueue, attempt, provider, read, client } =
      await setupNotifications(freshDb, ORG_B);
    const blocked = await enqueue('admin_reports');
    await attempt(blocked.job);
    expect((await read()).deliveries).toMatchObject([
      { status: 'failed', errorKind: 'live_not_ready', attempts: 1 },
    ]);
    const { job, item } = await enqueue();
    const { deliveryId } = job.payload.payload;
    await attempt({ ...job, payload: { ...job.payload, orgId: ORG_A } });
    expect(provider.sent).toEqual([]);
    await Promise.all([attempt(job), attempt(job)]);
    await attempt(job);
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]?.mail).toEqual(item.mail);
    const { deliveries, events } = await read();
    expect(deliveries.find((row) => row.id === deliveryId)).toMatchObject({
      status: 'sent',
      attempts: 1,
      sentAt: SYNTHETIC_NOW,
      ...provider.sent[0]?.result,
    });
    expect(
      events.filter((e) => e.type === 'notification_delivery.finished'),
    ).toHaveLength(2);
    expect(events).toContainEqual({
      type: 'notification_delivery.finished',
      payload: { deliveryId, status: 'sent' },
    });
    await asTenant(client, ORG_B, async () => {
      const { rows } = await client.query(
        "select actor_kind,actor_purpose from audit_log where org_id=$1 and table_name='notification_delivery' and row_id=$2 and op='update'",
        [ORG_B, deliveryId],
      );
      expect(rows).toEqual([
        { actor_kind: 'system', actor_purpose: 'job.notify.deliver_email' },
      ]);
    });
  },
);

dbTest(
  'invariant 14: delivery rechecks the evaluation allowlist and records exactly one capture or send',
  async ({ freshDb }) => {
    const { enqueue, attempt, provider, allow, captured, read } =
      await setupNotifications(freshDb);
    const first = await enqueue('reminders');
    await attempt(first.job);
    await attempt(first.job);
    const captures = await captured();
    expect(captures).toMatchObject([
      {
        origin: 'reminder',
        originId: first.item.originId,
        idempotencyKey: first.job.payload.payload.deliveryId,
        intendedRecipients: ['member0@example.org'],
        textBody: first.item.mail?.text,
      },
    ]);
    expect(provider.sent).toEqual([]);
    expect((await read()).deliveries).toMatchObject([
      {
        status: 'captured',
        attempts: 1,
        sentAt: null,
        capturedMailId: captures[0]?.id,
      },
    ]);
    const second = await enqueue('tasks');
    await allow('member0@example.org');
    await attempt(second.job);
    expect(provider.sent).toHaveLength(1);
    expect(
      (await read()).deliveries.find(
        (d) => d.id === second.job.payload.payload.deliveryId,
      ),
    ).toMatchObject({ status: 'sent', capturedMailId: null });
  },
);

dbTest(
  'retryable failures roll back the capture and rethrow until success or final failure',
  async ({ freshDb }) => {
    const {
      enqueue,
      attempt,
      mailer,
      captured,
      read,
      client,
      allow,
      workerLogs,
    } = await setupNotifications(freshDb);
    const staged = await enqueue();
    await expect(
      attempt(staged.job, 1, {
        async send(...args) {
          await mailer().send(...args);
          throw new MailSendError('unavailable');
        },
      }),
    ).rejects.toThrow('job failed');
    expect(await captured()).toEqual([]);
    expect((await read()).deliveries).toMatchObject([
      { status: 'queued', attempts: 0 },
    ]);
    await allow('member0@example.org');
    const throttled = mailer(
      createRecordingMailProvider({ fail: new MailSendError('throttled') }),
    );
    await expect(attempt(staged.job, 2, throttled)).rejects.toThrow(
      'job failed',
    );
    await attempt(staged.job, 3);
    expect((await read()).deliveries).toMatchObject([
      { status: 'sent', attempts: 3 },
    ]);
    const { job } = await enqueue();
    const { deliveryId } = job.payload.payload;
    for (let i = 1; i < 5; i++)
      await expect(attempt(job, i, throttled)).rejects.toThrow('job failed');
    await attempt(job, 5, {
      async send(tx, ctx, mail) {
        await mailer().send(
          tx,
          { ...ctx, replay: { asOf: SYNTHETIC_NOW } },
          mail,
        );
        return throttled.send(tx, ctx, mail);
      },
    });
    expect(await captured()).toEqual([]);
    expect(
      (await read()).deliveries.find((d) => d.id === deliveryId),
    ).toMatchObject({
      status: 'failed',
      attempts: 5,
      errorKind: 'provider_retryable',
      errorCode: 'throttled',
    });
    expect(
      workerLogs
        .records()
        .filter((r) => JSON.stringify(r).includes(deliveryId)),
    ).toHaveLength(5);
    await asTenant(client, ORG_A, async () => {
      const events = await client.query(
        `select command from domain_event where org_id = $1
           and type = 'notification_delivery.finished' and payload->>'deliveryId' = $2`,
        [ORG_A, deliveryId],
      );
      expect(events.rows).toEqual([{ command: 'notification_delivery.fail' }]);
      const { rows } = await client.query(
        "select actor_kind,actor_purpose from audit_log where org_id=$1 and table_name='notification_delivery' and row_id=$2 and op='update'",
        [ORG_A, deliveryId],
      );
      expect(rows).toEqual([
        { actor_kind: 'system', actor_purpose: 'job.notify.deliver_email' },
      ]);
    });
  },
);

for (const [errorKind, errorCode] of [
  ['provider_rejected', 'rejected'],
  ['gate_error', null],
] as const)
  dbTest(
    `a duplicate waiting on ${errorKind} sees failure without sending or leaking the capture`,
    async ({ freshDb }) => {
      const {
        enqueue,
        attempt,
        provider,
        mailer,
        allow,
        client,
        read,
        captured,
      } = await setupNotifications(freshDb);
      await allow('member0@example.org');
      const { job } = await enqueue();
      const { deliveryId } = job.payload.payload;
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const send = vi.spyOn(provider, 'send');
      if (errorCode) send.mockRejectedValueOnce(new MailSendError(errorCode));
      let staged = false;
      const first = attempt(job, 1, {
        async send(tx, ctx, mail) {
          // Stage a real capture in this transaction before failing the send.
          const gate = mailer();
          const replay = await gate.send(
            tx,
            { ...ctx, replay: { asOf: SYNTHETIC_NOW } },
            mail,
          );
          staged = replay.capturedMailId !== null;
          entered.resolve(undefined);
          await release.promise;
          if (errorKind === 'gate_error') {
            // A database error translated by the gate leaves the transaction aborted.
            await tx.execute(sql`select 1 / 0`).catch(() => {
              throw new MailGateError();
            });
          }
          return gate.send(tx, ctx, mail);
        },
      });
      await Promise.race([entered.promise, first]);
      const duplicate = attempt(job);
      try {
        await expect
          .poll(
            async () =>
              (
                await client.query(`
                select 1 from pg_locks
                where database = (select oid from pg_database where datname = current_database())
                  and locktype = 'advisory' and not granted
              `)
              ).rowCount,
            { timeout: 5000 },
          )
          .toBe(1);
      } finally {
        release.resolve(undefined);
        await Promise.all([first, duplicate]);
      }
      expect(staged).toBe(true);
      expect(send).toHaveBeenCalledTimes(errorCode ? 1 : 0);
      expect(provider.sent).toEqual([]);
      expect(await captured()).toEqual([]);
      const { deliveries, events } = await read();
      expect(deliveries).toMatchObject([
        { id: deliveryId, status: 'failed', attempts: 1, errorKind, errorCode },
      ]);
      expect(
        events.filter((e) => e.type === 'notification_delivery.finished'),
      ).toEqual([
        {
          type: 'notification_delivery.finished',
          payload: { deliveryId, status: 'failed' },
        },
      ]);
    },
  );

dbTest(
  'provider rejection, unexpected exceptions and gate errors fail immediately with safe codes only',
  async ({ freshDb }) => {
    const { enqueue, attempt, read, mailer, logs, workerLogs } =
      await setupNotifications(freshDb, ORG_B);
    const secret = canary('provider');
    for (const [sender, errorKind, errorCode] of [
      [
        mailer(
          createRecordingMailProvider({ fail: new MailSendError('rejected') }),
        ),
        'provider_rejected',
        'rejected',
      ],
      [
        { send: () => Promise.reject(new Error(secret)) },
        'provider_rejected',
        null,
      ],
      [{ send: () => Promise.reject(new MailGateError()) }, 'gate_error', null],
    ] as const) {
      const { job, item } = await enqueue();
      await attempt(job, 1, sender);
      const row = (await read()).deliveries.find(
        (d) => d.id === job.payload.payload.deliveryId,
      );
      expect(row).toMatchObject({
        status: 'failed',
        attempts: 1,
        errorKind,
        errorCode,
      });
      expectNoCanaries([row, logs.text(), workerLogs.text()], [secret]);
      for (const value of [
        'Member0@Example.org',
        item.inbox.title,
        item.mail?.text ?? '',
      ])
        expect(workerLogs.text()).not.toContain(value);
    }
  },
);

dbTest(
  'consent restrictions keep the inbox, exclude unavailable evidence and never requeue an existing run',
  async ({ freshDb }) => {
    const { plan, commit, read, jobs, provider } =
      await setupNotifications(freshDb);
    const items = await Promise.all(
      [0, 1, 2, 3].map((index) => plan(index, 'reminders')),
    );
    const marker = canary('private-consent');
    const first = await commit(items, false, undefined, (target) => {
      const index = items.findIndex(
        (item) => item.orgPersonId === target.orgPersonId,
      );
      if (index === 3) throw new Error(marker);
      return {
        tenant: {
          orgId: ORG_A,
          enforcement: 'active',
          withinLimit: true,
          circuitOpen: false,
        },
        suppression: { address: target.address, blocked: index === 2 },
        consent: {
          ...target,
          orgId: ORG_A,
          defaultEmail: true,
          emailPreference: null,
          mandatoryEmail: false,
          optedOut: index === 1,
        },
      };
    });
    expect(first.notificationIds).toHaveLength(4);
    expect(first.deliveryIds).toHaveLength(1);
    expect(await commit(items)).toEqual({
      notificationIds: [],
      deliveryIds: [],
    });
    const { notifications, deliveries, events } = await read();
    expect(notifications).toHaveLength(4);
    for (const item of items)
      expect(notifications).toContainEqual(
        expect.objectContaining({
          recipientOrgPersonId: item.orgPersonId,
          payload: item.inbox,
          email: item === items[0] ? item.mail : null,
        }),
      );
    expect(deliveries).toMatchObject([{ toAddress: 'member0@example.org' }]);
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expectNoCanaries([events, queued], [marker, 'member0@example.org']);
    expect(provider.sent).toEqual([]);
  },
);
