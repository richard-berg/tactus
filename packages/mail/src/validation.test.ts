import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  ALLOWED,
  fakeFetch,
  mail,
  sesConfig,
  smtpConfig,
  testDeps,
} from './fixtures/mail.ts';
import { startSmtpServer, type TestServer } from './fixtures/smtp.ts';
import {
  createSesMailProvider,
  createSmtpMailProvider,
  MailSendError,
  OutboundMailSchema,
  type OutboundMail,
} from './index.ts';
import { createRecordingMailProvider } from './testing.ts';

let server: TestServer;
beforeAll(async () => {
  server = await startSmtpServer();
});
afterAll(async () => {
  await server.close();
});

const person = (address: string, name?: string) =>
  name === undefined ? { address } : { address, name };
const people = (count: number) =>
  Array.from({ length: count }, (_, i) => person(`m${String(i)}@example.test`));

const BAD: [string, Partial<OutboundMail> | Record<string, unknown>][] = [
  ...['\r', '\n', '\0'].flatMap((char): [string, Partial<OutboundMail>][] => {
    const value = `a${char}Bcc: x@example.test`;
    const code = JSON.stringify(char);
    return [
      [`${code} in the subject`, { subject: value }],
      [
        `${code} in the from name`,
        { from: person('n@mail.example.test', value) },
      ],
      [`${code} in a to name`, { to: [person('m@example.test', value)] }],
      [`${code} in a cc name`, { cc: [person('m@example.test', value)] }],
      [`${code} in a bcc name`, { bcc: [person('m@example.test', value)] }],
      [
        `${code} in a reply-to name`,
        { replyTo: [person('m@example.test', value)] },
      ],
      [`${code} in a header value`, { headers: { 'List-Unsubscribe': value } }],
      [`${code} in a tag value`, { tags: { kind: value } }],
      [`${code} in a tag key`, { tags: { [value]: 'x' } }],
    ];
  }),
  ['a to that is not an email', { to: [person('not-an-email')] }],
  ['a from that is not an email', { from: person('mail.example.test') }],
  ['a cc that is not an email', { cc: [person('a@b@example.test')] }],
  ['a bcc that is not an email', { bcc: [person('a, b@example.test')] }],
  ['a reply-to that is not an email', { replyTo: [person('x')] }],
  [
    'an address over 254 characters',
    {
      to: [
        person(
          `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.test`,
        ),
      ],
    },
  ],
  ['no to', { to: [] }],
  ['no initial to even with bcc', { to: [], bcc: people(1) }],
  ['51 recipients in to', { to: people(51) }],
  [
    '51 recipients across to, cc, and bcc',
    { to: people(49), cc: people(1), bcc: people(1) },
  ],
  ['6 reply-to addresses', { replyTo: people(6) }],
  ['a from domain that is not allowed', { from: person('n@other.test') }],
  [
    'a look-alike from domain',
    { from: person('n@mail.example.test.evil.test') },
  ],
  [
    'a from domain that only ends like an allowed one',
    { from: person('n@evilmail.example.test') },
  ],
  ['a subject over 998 characters', { subject: 'a'.repeat(999) }],
  [
    'bodies over 1 MiB of UTF-8',
    { text: 'é'.repeat(262_144), html: 'é'.repeat(262_145) },
  ],
  ['an empty text', { text: '' }],
  [
    'a header outside the allowlist',
    { headers: { Bcc: 'x@example.test' } as Record<string, string> },
  ],
  [
    '11 tags',
    {
      tags: Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => [`t${String(i)}`, 'x']),
      ),
    },
  ],
  ['a tag value with a space', { tags: { kind: 'a b' } }],
  ['a tag key over 64 characters', { tags: { ['k'.repeat(65)]: 'x' } }],
  [
    'an org id that is not a UUID',
    { origin: { kind: 'org', orgId: 'x/../y' } },
  ],
  ['the list stream', { stream: 'list' }],
  ['an attachment', { attachments: [{ path: '/etc/passwd' }] }],
];

describe('validation', () => {
  test.each(BAD)('%s is invalid_message before any I/O', async (_name, bad) => {
    const { fetch, requests } = fakeFetch();
    const { deps } = testDeps(fetch);
    const smtp = createSmtpMailProvider(smtpConfig(server.port), deps);
    const providers = [
      createSesMailProvider(sesConfig, deps),
      smtp,
      createRecordingMailProvider({ allowedFromDomains: ALLOWED }),
    ];
    const message = { ...mail(), ...bad } as OutboundMail;
    for (const provider of providers) {
      const error: unknown = await provider
        .send(message)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MailSendError);
      expect(error).toMatchObject({
        code: 'invalid_message',
        retryable: false,
      });
    }
    expect(requests).toHaveLength(0);
    expect(server.connections()).toBe(0);
    smtp.close();
  });

  test('the limits themselves are accepted', async () => {
    const provider = createRecordingMailProvider({
      allowedFromDomains: ALLOWED,
    });
    await provider.send(
      mail({
        to: people(48),
        cc: [person('c@example.test')],
        bcc: [person('b@example.test')],
      }),
    );
    await provider.send(mail({ replyTo: people(5), subject: 'a'.repeat(998) }));
    await provider.send(
      mail({ text: 'é'.repeat(262_144), html: 'é'.repeat(262_144) }),
    );
    await provider.send(
      mail({
        tags: Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [
            `t${String(i)}`,
            'v'.repeat(64),
          ]),
        ),
      }),
    );
    expect(provider.sent).toHaveLength(4);
  });

  test('a subdomain of a listed domain, in any case, is accepted', async () => {
    const provider = createRecordingMailProvider({
      allowedFromDomains: ['Example.Test'],
    });
    await provider.send(mail({ from: person('n@Choir.Mail.EXAMPLE.test') }));
    expect(provider.sent).toHaveLength(1);
  });

  test('OutboundMailSchema accepts a plain message and a platform one', () => {
    expect(OutboundMailSchema.safeParse(mail()).success).toBe(true);
    expect(
      OutboundMailSchema.safeParse(
        mail({ origin: { kind: 'platform', purpose: 'auth' } }),
      ).success,
    ).toBe(true);
  });
});
