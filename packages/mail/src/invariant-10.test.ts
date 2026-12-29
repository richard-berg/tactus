import { ORG_A } from '@tactus/test-db/fixtures';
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
