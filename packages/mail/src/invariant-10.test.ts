import {
  runCommand,
  createMessageTemplateCommand,
  createReminderRuleCommand,
  installPipelinePresetsCommand,
  withReadTransaction,
} from '@tactus/commands';
import { buildPipelineView } from '@tactus/notify';
import { Temporal } from '@tactus/clock';
import { setupReports } from './fixtures/reports.ts';
import { schema, sensitiveColumns, uuidv7 } from '@tactus/db';
import { TEMPLATE_KINDS } from '@tactus/domain';
import { commitPlannedEmails } from '@tactus/notify';
import { AppError } from '@tactus/observability';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  setupNotifications,
  plantReminderCanaries,
} from './fixtures/notifications.ts';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_PEOPLE,
  seedAuditions,
  seedLeave,
  seedDebriefCanaries,
} from '@tactus/test-db/fixtures';
import { dbTest } from '@tactus/test-db';
import { setupGate } from './fixtures/evaluation.ts';
// Invariant 10 for the mail transports (#66): what a message carries reaches no log line and no
// error, whatever the remote server says back. packages/observability/README.md names this test.
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { describe, expect, test } from 'vitest';
import {
  ALLOWED,
  fakeFetch,
  mail,
  sesConfig,
  smtpConfig,
  testDeps,
} from './fixtures/mail.ts';
import { startSmtpServer, type TestServerOptions } from './fixtures/smtp.ts';
import {
  createSesMailProvider,
  createSmtpMailProvider,
  MailSendError,
  type OutboundMail,
} from './index.ts';
import { createRecordingMailProvider, decodeMime } from './testing.ts';

// Non-ASCII around a canary forces encoded words, quoted-printable, and base64.
const c = {
  toName: canary('to-name'),
  toLocal: canary('to-local'),
  cc: canary('cc'),
  bcc: canary('bcc'),
  replyTo: canary('reply-to'),
  subject: canary('subject'),
  text: canary('text'),
  html: canary('html'),
  unsubscribe: canary('unsubscribe'),
  tag: canary('tag'),
};
const canaries = Object.values(c);

const message: OutboundMail = mail({
  to: [{ address: `${c.toLocal}@example.test`, name: `Zoë ${c.toName}` }],
  cc: [{ address: `${c.cc}@example.test` }],
  bcc: [{ address: `${c.bcc}@example.test` }],
  replyTo: [{ address: `${c.replyTo}@example.test`, name: 'Répondre' }],
  subject: `Répétition ${'é'.repeat(40)} ${c.subject}`,
  text: `${'合'.repeat(100)} ${c.text}`, // base64
  html: `<p>Première ${c.html}</p>`, // quoted-printable
  headers: { 'List-Unsubscribe': `<https://example.test/u/${c.unsubscribe}>` },
  tags: { kind: c.tag },
});

const echo = canaries.join(' ');

/** Everything a mailbox would show, after decoding. */
async function shown(raw: Uint8Array): Promise<string> {
  const { headers, text, html } = await decodeMime(raw);
  return JSON.stringify([headers, text, html]);
}

function expectAll(text: string, expected: string[]) {
  for (const value of expected) expect(text).toContain(value);
}
/** Not in the message itself: Bcc travels in the envelope, and tags go to SES only. */
const inMessage = canaries.filter((v) => v !== c.bcc && v !== c.tag);

async function clean(
  send: Promise<unknown>,
  logs: ReturnType<typeof testDeps>['logs'],
) {
  const error: unknown = await send.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(MailSendError);
  expect(logs.records()).toHaveLength(1);
  expectNoCanaries([logs.text(), logs.records(), error], canaries);
}

describe('invariant 10: mail', () => {
  test('SES success', async () => {
    const { fetch, requests } = fakeFetch();
    const { deps, logs } = testDeps(fetch);
    await createSesMailProvider(sesConfig, deps).send(message);
    expectNoCanaries([logs.text(), logs.records()], canaries);
    const body = JSON.parse(requests[0]?.body ?? '') as {
      Content: { Raw: { Data: string } };
    };
    expectAll(
      await shown(Buffer.from(body.Content.Raw.Data, 'base64')),
      inMessage,
    );
    expectAll(JSON.stringify({ ...body, Content: undefined }), [
      c.bcc,
      c.tag,
      c.toLocal,
    ]);
  });

  test.each([
    [
      'a 400 that quotes the input',
      () =>
        new Response(JSON.stringify({ message: echo }), {
          status: 400,
          statusText: canaries[0] ?? '',
          headers: {
            'x-amzn-ErrorType': `MessageRejected:${echo}`,
            'x-echo': echo,
          },
        }),
    ],
    [
      'an unknown error type made of the input',
      () =>
        new Response(echo, {
          status: 418,
          headers: { 'x-amzn-ErrorType': echo },
        }),
    ],
    ['a 500', () => new Response(echo, { status: 500 })],
    ['a 2xx without a MessageId', () => new Response(echo)],
    [
      'a fetch that throws',
      () => Promise.reject(new Error(echo, { cause: new Error(echo) })),
    ],
  ])('SES: %s', async (_name, respond) => {
    const { deps, logs } = testDeps(fakeFetch(respond).fetch);
    await clean(createSesMailProvider(sesConfig, deps).send(message), logs);
  });

  async function smtp(options: TestServerOptions) {
    const server = await startSmtpServer(options);
    const { deps, logs } = testDeps();
    const provider = createSmtpMailProvider(smtpConfig(server.port), deps);
    const close = async () => {
      provider.close();
      await server.close();
    };
    return { server, logs, provider, close };
  }

  test('SMTP success', async () => {
    const { server, logs, provider, close } = await smtp({});
    try {
      await provider.send(message);
      expectNoCanaries([logs.text(), logs.records()], canaries);
      const [received] = server.received;
      expectAll(await shown(received?.data ?? Buffer.of()), inMessage);
      expectAll(JSON.stringify(received?.to), [c.bcc, c.toLocal]);
    } finally {
      await close();
    }
  });

  test('SMTP: some recipients refused logs only their count', async () => {
    const { logs, provider, close } = await smtp({
      refuse: (address) => (address.startsWith(c.cc) ? 550 : undefined),
    });
    try {
      await provider.send(message);
      expect(logs.records()).toMatchObject([
        { msg: 'mail sent', recipients: 3, refused: 1 },
      ]);
      expectNoCanaries([logs.text(), logs.records()], canaries);
    } finally {
      await close();
    }
  });

  const quoting: TestServerOptions = {
    reply: { code: 550, text: () => `rejected ${echo}` },
  };
  test.each([
    ['a 550 that quotes the input', quoting],
    ['a dropped connection', { drop: true }],
    ['a refused recipient', { refuse: () => 550 }],
  ] satisfies [string, TestServerOptions][])(
    'SMTP: %s',
    async (_name, options) => {
      const { logs, provider, close } = await smtp(options);
      try {
        await clean(provider.send(message), logs);
      } finally {
        await close();
      }
    },
  );

  test('the recording double', async () => {
    const provider = createRecordingMailProvider({
      allowedFromDomains: ALLOWED,
    });
    await provider.send(message);
    const [sent] = provider.sent;
    expectAll(await shown(sent?.raw ?? Buffer.of()), inMessage);
    expectAll(JSON.stringify(sent?.mail), canaries);

    const failing = createRecordingMailProvider({
      fail: new MailSendError('rejected'),
    });
    const error: unknown = await failing.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MailSendError);
    expect(failing.sent).toEqual([]);
    expectNoCanaries(error, canaries);
  });

  test('an invalid message', async () => {
    const { deps, logs } = testDeps();
    await clean(
      createSesMailProvider(sesConfig, deps).send({
        ...message,
        subject: `${echo}\r\n`,
      }),
      logs,
    );
  });
});

dbTest(
  'invariant 10: the gate refuses unexpected recipient data before capture or delivery',
  async ({ freshDb }) => {
    const { send, provider, captured, logs } = await setupGate(freshDb);
    const privateNote = canary('private-note');
    const source = {
      name: 'Synthetic Member',
      address: 'member@test.example',
      privateNote,
    };
    const error: unknown = await send({ to: [source] }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({ code: 'invalid_message' });
    expect(provider.sent).toEqual([]);
    expect(await captured()).toEqual([]);
    expectNoCanaries([error, logs.text()], [privateNote]);
  },
);

dbTest(
  'invariant 10: capture stores rendered personal fields without recipient display names or transport tags',
  async ({ freshDb }) => {
    const { send, provider, captured, logs } = await setupGate(freshDb);
    const personal: OutboundMail = {
      ...message,
      origin: { kind: 'org', orgId: ORG_A },
      from: { address: 'notify@test.example', name: 'Synthetic Choir' },
    };
    expectAll(JSON.stringify(personal), canaries);
    await send(personal);
    expect(provider.sent).toEqual([]);
    const rows = await captured();
    expect(rows).toMatchObject([
      {
        intendedRecipients: [
          c.toLocal + '@example.test',
          c.cc + '@example.test',
          c.bcc + '@example.test',
        ].sort(),
        fromHeader: '"Synthetic Choir" <notify@test.example>',
        replyTo: ['"Répondre" <' + c.replyTo + '@example.test>'],
        headers: message.headers,
        subject: message.subject,
        textBody: message.text,
        htmlBody: message.html,
      },
    ]);
    expectNoCanaries(rows, [c.toName, c.tag]);
    expectNoCanaries(logs.text(), canaries);
  },
);

// The gate depends on commands, which depend on observability. Keep this
// scenario with the other mail sinks to avoid reversing that dependency.
dbTest(
  'invariant 10: unexpected notification fields reject the entire batch before its first write',
  async ({ freshDb }) => {
    const {
      plan,
      run,
      ctx,
      runInfo,
      read,
      jobs,
      captured,
      provider,
      logs,
      workerLogs,
    } = await setupNotifications(freshDb);
    const first = await plan(0);
    const second = await plan(1);
    const mail = second.mail;
    if (!mail) throw new Error('Missing synthetic email');
    const privateNote = canary('private-note');
    const source = { address: 'member@example.org', privateNote };
    // Catch inside the command so a rollback cannot hide a write for the valid first item.
    await run(async (tx) => {
      for (const invalid of [
        { ...mail, to: [source] },
        { ...mail, from: source },
        { ...mail, replyTo: [source] },
        { ...mail, [privateNote]: privateNote },
        { ...mail, headers: { ...mail.headers, [privateNote]: privateNote } },
      ]) {
        const error: unknown = await commitPlannedEmails(tx, ctx, runInfo, [
          first,
          { ...second, mail: invalid },
        ]).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ message: 'Invalid notification plan' });
        expectNoCanaries(error, [privateNote]);
      }
    });
    expect(await read()).toEqual({
      notifications: [],
      deliveries: [],
      events: [],
    });
    expect(await jobs()).toEqual([]);
    expect(await captured()).toEqual([]);
    expect(provider.sent).toEqual([]);
    expectNoCanaries([logs.text(), workerLogs.text()], [privateNote]);
  },
);

dbTest(
  'invariant 10: notification email, stored inbox and delivery, capture, provider and logs omit sensitive columns',
  async ({ freshDb }) => {
    for (const orgId of [ORG_A, ORG_B]) {
      const fixture = await setupNotifications(freshDb, orgId);
      const {
        plan,
        commit,
        attempt,
        jobs,
        read,
        provider,
        client,
        ctx,
        captured,
        logs,
        workerLogs,
      } = fixture;
      const db = drizzle({ client });
      const planted: string[] = [];
      const tables = [schema.orgPerson, schema.event, schema.production];
      expect(
        sensitiveColumns({
          orgPerson: schema.orgPerson,
          event: schema.event,
          production: schema.production,
        }).map((c) => c.name),
      ).toEqual(['custom', 'custom', 'custom']);
      await asTenant(client, orgId, async () => {
        for (const table of tables) {
          const secret = canary('custom');
          planted.push(secret);
          const source = await db
            .update(table)
            .set({ custom: { note: secret } })
            .where(eq(table.orgId, orgId))
            .returning({ custom: table.custom });
          expect(source.length).toBeGreaterThan(0);
          for (const row of source)
            expect(row.custom).toEqual({ note: secret });
        }
      });
      for (const kind of TEMPLATE_KINDS) {
        const item = await plan(0, 'account_security', kind);
        expect(item.mail?.text).toContain('Lin');
        expect(item.mail?.text).toContain('Synthetic');
        await commit([item], false, uuidv7(ctx.clock));
      }
      for (const job of await jobs()) await attempt(job);
      const rows = await read();
      const captures = await captured(orgId);
      expect(rows.notifications).toHaveLength(TEMPLATE_KINDS.length);
      expect(rows.deliveries.map((d) => d.status)).toEqual(
        TEMPLATE_KINDS.map(() => (orgId === ORG_A ? 'captured' : 'sent')),
      );
      expect(captures).toHaveLength(
        orgId === ORG_A ? TEMPLATE_KINDS.length : 0,
      );
      expect(provider.sent).toHaveLength(
        orgId === ORG_B ? TEMPLATE_KINDS.length : 0,
      );
      expect(workerLogs.records()).toHaveLength(TEMPLATE_KINDS.length);
      if (orgId === ORG_A) {
        const reports = await setupReports(fixture);
        await reports.create('Canary report');
        const [payload] = await reports.tick();
        await reports.execute('notify.org_tick', payload);
        for (const job of await jobs())
          await reports.execute(job.task_identifier, job.payload);
        const runs = await reports.readRuns();
        expect(runs).toMatchObject([{ outcome: 'sent', recipientCount: 1 }]);
        const all = await captured(orgId);
        expect(all).toHaveLength(TEMPLATE_KINDS.length + 1);
        expectNoCanaries(
          [runs, await read(), all, reports.capture.text(), logs.text()],
          planted,
        );
      }
      expect(logs.records()).toHaveLength(
        TEMPLATE_KINDS.length + (orgId === ORG_A ? 1 : 0),
      );
      expectNoCanaries(
        [
          rows,
          captures,
          provider.sent.map((s) => s.mail),
          workerLogs.text(),
          logs.text(),
        ],
        planted,
      );
    }
  },
);

dbTest(
  'invariant 10: pre-rehearsal planning, inbox, evaluation capture and logs omit RSVP and attendance notes and leave reasons',
  async ({ freshDb }) => {
    const fixture = await setupNotifications(freshDb);
    const { client, jobs, read, captured, logs, provider } = fixture;
    const reports = await setupReports(fixture);
    await seedLeave(client);
    const planted = [
      canary('rsvp-note'),
      canary('attendance-note'),
      canary('leave-reason'),
    ];
    await asTenant(client, ORG_A, async () => {
      await client.query('update rsvp set note=$1 where org_id=$2', [
        planted[0],
        ORG_A,
      ]);
      await client.query(
        'update attendance set attendance_note=$1 where org_id=$2',
        [planted[1], ORG_A],
      );
      await client.query('update leave set leave_reason=$1 where org_id=$2', [
        planted[2],
        ORG_A,
      ]);
    });
    await reports.create('Expected attendance', {
      kind: 'pre_rehearsal',
      cadence: { weekdays: [1], time: '14:00' },
    });
    const now = Temporal.Instant.from('2026-11-16T19:01:00Z');
    const [payload] = await reports.tick(now);
    await reports.execute('notify.org_tick', payload, now);
    for (const job of await jobs())
      await reports.execute(job.task_identifier, job.payload, now);
    const runs = await reports.readRuns();
    expect(runs).toMatchObject([{ outcome: 'sent', recipientCount: 1 }]);
    const all = await captured(ORG_A);
    expect(all).toHaveLength(1);
    expect(JSON.stringify(all)).toContain('Lin Linked');
    expect(JSON.stringify(all)).toContain('Excused');
    expect(provider.sent).toHaveLength(0);
    expectNoCanaries(
      [runs, await read(), all, reports.capture.text(), logs.text()],
      planted,
    );
  },
);

dbTest(
  'invariant 10: pipeline, reminder runs, inbox, sent and captured mail and logs omit sensitive fields',
  async ({ freshDb }) => {
    const fixture = await setupNotifications(freshDb);
    const { client, pool, ctx, logs, jobs, read, captured, provider } = fixture;
    const reports = await setupReports(fixture);
    await seedLeave(client);
    await seedAuditions(client);
    const planted = await plantReminderCanaries(client);
    await runCommand(pool, ctx, installPipelinePresetsCommand, {});
    const view = await withReadTransaction(pool, ctx, (tx) =>
      buildPipelineView(tx, ctx),
    );
    expect(view.sections).toHaveLength(5);
    const { templateId } = await runCommand(
      pool,
      ctx,
      createMessageTemplateCommand,
      {
        name: 'Synthetic reminder',
        kind: 'recurring',
        subject: 'Hello {{ recipient.first_name }}',
        body: '{{ context_production.name }}',
      },
    );
    await runCommand(pool, ctx, createReminderRuleCommand, {
      name: 'Synthetic reminder',
      templateId,
      trigger: {
        kind: 'recurring',
        cadence: { weekdays: [5], time: '09:00' },
        contextProduction: { kind: 'current' },
      },
      audience: {
        version: 1,
        root: {
          kind: 'people',
          ids: ORG_A_PEOPLE.slice(0, 2).map((p) => p.id),
        },
      },
    });
    await fixture.allow('alto@example.test');
    await reports.create('Synthetic pipeline', {
      kind: 'pipeline',
      cadence: { weekdays: [5], time: '09:00' },
    });
    const now = Temporal.Instant.from('2026-11-20T14:01:00Z');
    const [payload] = await reports.tick(now);
    await reports.execute('notify.org_tick', payload, now);
    for (const job of await jobs())
      await reports.execute(job.task_identifier, job.payload, now);
    const runs = await reports.readRuns();
    expect(runs).toMatchObject([{ outcome: 'sent', recipientCount: 1 }]);
    const all = await captured(ORG_A);
    const reminders = await withReadTransaction(pool, ctx, (tx) =>
      tx.select().from(schema.reminderRun),
    );
    expect(reminders).toMatchObject([{ outcome: 'sent', recipientCount: 2 }]);
    expect(all).toHaveLength(2);
    expect(all.find((row) => row.origin === 'reminder')?.subject).toBe(
      'Hello Lin',
    );
    expect(JSON.stringify(all)).toContain('Tenor Synthetic');
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]?.mail.subject).toBe('Hello Al');
    expectNoCanaries(
      [
        view,
        runs,
        reminders,
        provider.sent[0]?.mail,
        await read(),
        all,
        reports.capture.text(),
        logs.text(),
      ],
      planted,
    );
  },
);

dbTest(
  'invariant 10: rehearsal debrief inbox, captured mail and logs exclude mark, RSVP, leave and audition text',
  async ({ freshDb }) => {
    const fixture = await setupNotifications(freshDb);
    const { client, jobs, read, captured, logs, provider } = fixture;
    const reports = await setupReports(fixture);
    const planted = [
      canary('rsvp'),
      canary('mark'),
      canary('reason'),
      canary('audition'),
    ] as const;
    await seedDebriefCanaries(client, planted);
    await reports.create('Synthetic debrief', { kind: 'rehearsal_debrief' });
    const now = Temporal.Instant.from('2026-11-10T03:01:00Z');
    const [payload] = await reports.tick(now);
    await reports.execute('notify.org_tick', payload, now);
    for (const job of await jobs())
      await reports.execute(job.task_identifier, job.payload, now);
    const runs = await reports.readRuns();
    expect(runs).toMatchObject([{ outcome: 'sent', recipientCount: 1 }]);
    const all = await captured(ORG_A);
    expect(all).toHaveLength(1);
    expect(JSON.stringify(all)).toContain('Lin Linked');
    expect(JSON.stringify(all)).toContain('Rehearsal debrief');
    expect(provider.sent).toHaveLength(0);
    expectNoCanaries(
      [runs, await read(), all, reports.capture.text(), logs.text()],
      planted,
    );
  },
);
