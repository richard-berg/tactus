import {
  makeGoLiveCommand,
  removeMailAllowlistEntryCommand,
  runCommand,
} from '@tactus/commands';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { member, operator, setupGate } from '../fixtures/evaluation.ts';
import {
  fakeFetch,
  mail,
  sesConfig,
  smtpConfig,
  testDeps,
} from '../fixtures/mail.ts';
import { startSmtpServer } from '../fixtures/smtp.ts';
import {
  createSesMailProvider,
  createSmtpMailProvider,
  MailGateError,
  MailSendError,
  normalizeAddress,
  partitionRecipients,
  platformOnly,
  type MailAddress,
} from '../index.ts';
import { createRecordingMailProvider, decodeMime } from '../testing.ts';

const op = { address: operator, name: 'Operator' };
const member2 = 'member2@cantori.example';
const mixed = {
  to: [op, { address: member }],
  cc: [{ address: member2 }],
  bcc: [{ address: 'OP@TEST.EXAMPLE ' }],
};

dbTest(
  'allowlist, empty list, display names, normalized duplicates, capture time and job audit',
  async ({ freshDb }) => {
    const { allow, send, captured, provider, client, logs } =
      await setupGate(freshDb);
    const blocked = await send();
    expect(blocked).toMatchObject({
      send: null,
      sentTo: [],
      capturedTo: [member],
    });
    expect(provider.sent).toEqual([]);
    expect(await captured()).toMatchObject([
      {
        id: blocked.capturedMailId,
        reason: 'not_allowlisted',
        asOf: null,
        intendedRecipients: [member],
      },
    ]);
    expect(String((await captured())[0]?.capturedAt)).toBe(
      String(SYNTHETIC_NOW),
    );
    await asTenant(client, ORG_A, async () => {
      const { rows } = await client.query(
        "select actor_kind, actor_purpose, recorded_at = public.tactus_now() as same_time from audit_log where org_id=$1 and table_name='captured_mail' and row_id=$2",
        [ORG_A, blocked.capturedMailId],
      );
      expect(rows).toEqual([
        {
          actor_kind: 'system',
          actor_purpose: 'job.synthetic_mail',
          same_time: true,
        },
      ]);
    });
    await allow();
    expect(await send({ to: [op] })).toMatchObject({
      capturedMailId: null,
      sentTo: [operator],
      capturedTo: [],
    });
    expect(await send(mixed)).toMatchObject({
      sentTo: [operator],
      capturedTo: [member, member2],
    });
    expect(provider.sent).toHaveLength(2);
    expect(provider.sent[1]?.mail).toEqual(
      mail({ origin: { kind: 'org', orgId: ORG_A }, to: [op] }),
    );
    const rows = await captured();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.intendedRecipients)).toContainEqual([
      member,
      member2,
    ]);
    expect(logs.records()).toHaveLength(3);
    expect(logs.records()[2]).toMatchObject({
      orgId: ORG_A,
      origin: 'report',
      reason: 'not_allowlisted',
      sentCount: 1,
      capturedCount: 2,
    });
  },
);

dbTest(
  'look-alikes never leave, live mail passes, and replays always capture',
  async ({ freshDb }) => {
    const { allow, send, provider, captured } = await setupGate(freshDb);
    await allow();
    const addresses = [
      'op@test.example.evil',
      'op+tag@test.example',
      'm@evil.example',
    ];
    const to = addresses.map((address) => ({ address, name: operator }));
    await send({ to });
    expect((await captured())[0]?.intendedRecipients).toEqual(
      [...addresses].sort(),
    );
    const asOf = SYNTHETIC_NOW.subtract({ hours: 12 });
    for (const orgId of [ORG_A, ORG_B]) {
      const result = await send(mixed, { orgId, replay: { asOf } });
      const row = (await captured(orgId)).find(
        (r) => r.id === result.capturedMailId,
      );
      expect(row).toMatchObject({
        reason: 'replay',
        intendedRecipients: [member, member2, operator],
      });
      expect(String(row?.asOf)).toBe(String(asOf));
    }
    expect(provider.sent).toEqual([]);
    const live = await send({ to }, { orgId: ORG_B });
    expect(live).toMatchObject({
      capturedMailId: null,
      capturedTo: [],
      sentTo: addresses,
    });
    expect(provider.sent).toHaveLength(1);
    expect(await captured(ORG_B)).toHaveLength(1);
  },
);

test('unknown lifecycle fails closed and Cyrillic о never matches ASCII o', () => {
  const input = {
    recipients: [operator, 'оp@test.example'],
    replay: false,
    allowlist: new Set([operator]),
  };
  expect(
    partitionRecipients({ ...input, status: 'evaluation' }).capture,
  ).toEqual(['оp@test.example']);
  expect(partitionRecipients({ ...input, status: 'unknown' })).toEqual({
    send: [],
    capture: input.recipients,
    reason: 'not_allowlisted',
  });
});

dbTest(
  'go-live and allowlist removal wait for send commit, then the next message goes through',
  async ({ freshDb }) => {
    const { run, mailer, context, pool, admin, send, provider, allow } =
      await setupGate(freshDb);
    const { entry } = await allow();
    const { promise: held, resolve: lock } = Promise.withResolvers<undefined>();
    const { promise: ready, resolve: release } =
      Promise.withResolvers<undefined>();
    const sending = run(async (tx) => {
      const outcome = await mailer().send(
        tx,
        context,
        mail({ origin: { kind: 'org', orgId: ORG_A } }),
      );
      lock(undefined);
      await ready;
      return outcome;
    });
    const goLive = makeGoLiveCommand({ gates: [] });
    const input = { confirmSlug: 'org-a' };
    try {
      await Promise.race([held, sending]);
      const remove = {
        ...removeMailAllowlistEntryCommand,
        async handler(
          ...args: Parameters<typeof removeMailAllowlistEntryCommand.handler>
        ) {
          await args[0].execute(sql`set local lock_timeout = '200ms'`);
          return removeMailAllowlistEntryCommand.handler(...args);
        },
      };
      await expect(
        runCommand(pool, admin, remove, { entryId: entry.id }),
      ).rejects.toMatchObject({ cause: { code: '55P03' } });
      const command = {
        ...goLive,
        async handler(...args: Parameters<typeof goLive.handler>) {
          await args[0].execute(sql`set local lock_timeout = '200ms'`);
          return goLive.handler(...args);
        },
      };
      await expect(
        runCommand(pool, admin, command, input),
      ).rejects.toMatchObject({ cause: { code: '55P03' } });
    } finally {
      release(undefined);
    }
    expect((await sending).send).toBeNull();
    await runCommand(pool, admin, removeMailAllowlistEntryCommand, {
      entryId: entry.id,
    });
    await runCommand(pool, admin, goLive, input);
    await send();
    expect(provider.sent).toHaveLength(1);
  },
);

dbTest(
  'invalid mail, tenant, clock, org and origin failures leave no trace of personal values',
  async ({ freshDb }) => {
    const { send, run, context, mailer, provider, logs, captured } =
      await setupGate(freshDb);
    const values = ['address', 'name', 'subject', 'body', 'html', 'header'].map(
      canary,
    );
    const [
      address = '',
      name = '',
      subject = '',
      text = '',
      html = '',
      header = '',
    ] = values;
    const person = { address: address + '@test.example', name };
    const input = {
      to: [person],
      from: person,
      cc: [person],
      bcc: [person],
      replyTo: [person],
      subject,
      text,
      html,
      headers: { References: header },
    };
    const platform = { kind: 'platform', purpose: 'auth' } as const;
    const unknown = '01920000-0000-7000-8000-000000007f02';
    const clean = async (
      task: Promise<unknown>,
      expected: typeof MailGateError | typeof MailSendError = MailGateError,
    ) => {
      const error: unknown = await task.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(expected);
      expectNoCanaries(error, values);
    };
    await clean(send({ ...input, origin: platform }));
    await clean(send({ ...input, origin: { kind: 'org', orgId: ORG_B } }));
    await clean(send(input, {}, undefined, ORG_B));
    await clean(send(input, { orgId: unknown }));
    await clean(send({ ...input, subject: subject + '\n' }), MailSendError);
    await clean(
      send({ ...input, to: [{ address: 'оp@test.example' }] }),
      MailSendError,
    );
    await clean(
      run(async (tx) => {
        await tx.execute(sql`select set_config('tactus.now','invalid',true)`);
        return mailer().send(
          tx,
          context,
          mail({ ...input, origin: { kind: 'org', orgId: ORG_A } }),
        );
      }),
    );
    await clean(platformOnly(provider).send(mail(input)));
    expect(provider.sent).toEqual([]);
    expect(await captured()).toEqual([]);
    expect(await captured(ORG_B)).toEqual([]);
    await send(input);
    expect(logs.records()).toHaveLength(1);
    expectNoCanaries(logs.text(), values);
    await platformOnly(provider).send(mail({ ...input, origin: platform }));
    expect(provider.sent).toHaveLength(1);
  },
);

dbTest(
  'provider failure rolls back capture and committed retries reuse the tenant key',
  async ({ freshDb }) => {
    const { allow, send, captured } = await setupGate(freshDb);
    await allow();
    const error = new MailSendError('unavailable');
    const key = { idempotencyKey: 'synthetic-delivery' };
    await expect(
      send(mixed, key, createRecordingMailProvider({ fail: error })),
    ).rejects.toBe(error);
    expect(await captured()).toEqual([]);
    const first = await send(mixed, key);
    const again = await send(mixed, key);
    expect(first.capturedMailId).toBeTruthy();
    expect(again.capturedMailId).toBe(first.capturedMailId);
    expect(await captured()).toHaveLength(1);
    const other = await send(mixed, {
      ...key,
      orgId: ORG_B,
      replay: { asOf: SYNTHETIC_NOW },
    });
    expect(other.capturedMailId).not.toBe(first.capturedMailId);
  },
);

dbTest(
  'when every To is captured, SMTP and SES send only permitted copies without exposing Bcc',
  async ({ freshDb }) => {
    const { allow, send } = await setupGate(freshDb);
    await allow();
    const { fetch, requests } = fakeFetch();
    const { deps } = testDeps(fetch);
    const server = await startSmtpServer();
    const smtp = createSmtpMailProvider(smtpConfig(server.port), deps);
    const ses = createSesMailProvider(sesConfig, deps);
    try {
      for (const field of ['cc', 'bcc'] as const) {
        const input = { [field]: [op, { address: member2 }] };
        for (const transport of [smtp, ses]) await send(input, {}, transport);
        const body = JSON.parse(requests.at(-1)?.body ?? '') as {
          Destination: unknown;
          Content: { Raw: { Data: string } };
        };
        expect(body.Destination).toEqual({
          ToAddresses: [],
          CcAddresses: field === 'cc' ? [operator] : [],
          BccAddresses: field === 'bcc' ? [operator] : [],
        });
        const received = server.received.at(-1);
        expect(received?.to).toEqual([operator]);
        for (const raw of [
          received?.data ?? Buffer.of(),
          Buffer.from(body.Content.Raw.Data, 'base64'),
        ]) {
          const { headers } = await decodeMime(raw);
          expect(JSON.stringify(headers)).not.toContain('cantori.example');
          expect(headers['bcc']).toBeUndefined();
          if (field === 'bcc')
            expect(JSON.stringify(headers)).not.toContain(operator);
          else expect(headers['cc']).toContain(operator);
        }
      }
    } finally {
      smtp.close();
      await server.close();
    }
  },
);

dbTest(
  'invariant 14: 500 seeded envelopes send only allowed addresses and capture the exact complement once',
  async ({ freshDb }) => {
    const { allow, send, captured, provider } = await setupGate(freshDb);
    const allowed = [operator, 'second@test.example'];
    for (const address of allowed) await allow(address);
    const pool = [
      ...allowed,
      'OP@TEST.EXAMPLE ',
      member,
      member2,
      'op+tag@test.example',
      'op@test.example.evil',
      'm@evil.example',
    ];
    let state = 60014;
    function random(n: number) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * n);
    }
    const entries = (min = 0): MailAddress[] =>
      Array.from({ length: min + random(5) }, () => ({
        address: pool[random(pool.length)] ?? member,
        name: operator,
      }));
    const expected = new Map<string, string[]>();
    for (let i = 0; i < 500; i++) {
      const subject = 'Synthetic ' + String(i);
      const to = entries(1),
        cc = entries(),
        bcc = entries();
      const envelope = [
        ...new Set(
          [...to, ...cc, ...bcc].map((r) => r.address.trim().toLowerCase()),
        ),
      ];
      const sent = envelope.filter((a) => allowed.includes(a));
      const blocked = envelope.filter((a) => !allowed.includes(a)).sort();
      const before = provider.sent.length;
      await send({ to, cc, bcc, subject });
      const actual = provider.sent
        .slice(before)
        .flatMap(({ mail }) =>
          [...mail.to, ...(mail.cc ?? []), ...(mail.bcc ?? [])].map((r) =>
            normalizeAddress(r.address),
          ),
        );
      expect(actual).toEqual(sent);
      if (blocked.length) expected.set(subject, blocked);
    }
    const rows = await captured();
    expect(rows).toHaveLength(expected.size);
    for (const row of rows) {
      expect(row.intendedRecipients).toEqual(expected.get(row.subject));
      expected.delete(row.subject);
    }
    expect(expected.size).toBe(0);
  },
);
