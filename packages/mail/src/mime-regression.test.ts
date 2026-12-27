import { expect, test } from 'vitest';
import { mail } from './fixtures/mail.ts';
import { buildMime, OutboundMailSchema } from './index.ts';
import { decodeMime } from './testing.ts';

const options = { messageIdDomain: 'mail.example.test' };

test.each([989, 990, 998])(
  'an unbroken ASCII subject of length %i fits the wire limit',
  async (length) => {
    const subject = 'a'.repeat(length);
    const message = mail({ subject });
    expect(OutboundMailSchema.safeParse(message).success).toBe(true);

    const { raw } = await buildMime(message, options);
    const wire = Buffer.from(raw).toString('latin1');
    const headers = wire.slice(0, wire.indexOf('\r\n\r\n'));

    expect(headers).toMatch(/^Subject:/im);
    for (const line of headers.split('\r\n')) {
      expect(line.length).toBeLessThanOrEqual(998);
    }
    expect((await decodeMime(raw)).headers.subject).toBe(subject);
  },
);

test('rejects encoded words before delivery, including ones hiding line breaks', () => {
  const value = '=?utf-8?B?SGVsbG8NCkJjYzogeA==?=';
  for (const subject of [
    value,
    'Before ' + value + ' after',
    '=?UTF-8?Q?Hello=0D=0A?=',
  ]) {
    expect(OutboundMailSchema.safeParse(mail({ subject })).success).toBe(false);
    const person = { address: 'friend@example.test', name: subject };
    for (const field of ['to', 'cc', 'bcc', 'replyTo']) {
      expect(
        OutboundMailSchema.safeParse(mail({ [field]: [person] })).success,
      ).toBe(false);
    }
    expect(OutboundMailSchema.safeParse(mail({ from: person })).success).toBe(
      false,
    );
  }
});

test('accepts ordinary punctuation and gives a safe ASCII address explanation', () => {
  const subject = '2 + 2 =?';
  expect(
    OutboundMailSchema.safeParse(
      mail({
        subject,
        to: [{ address: 'member@example.test', name: subject }],
      }),
    ).success,
  ).toBe(true);
  const result = OutboundMailSchema.safeParse(
    mail({ to: [{ address: 'hélène@example.test' }] }),
  );
  if (result.success) throw new Error('Expected ASCII address validation');
  expect(result.error.issues[0]?.message).toBe(
    'Enter a valid email address using ASCII characters only. Internationalized email addresses are not supported.',
  );
});

test.each([989, 990, 998])(
  'round-trips long Unicode subjects of length %i',
  async (length) => {
    const subject = 'ü'.repeat(length - 6) + ' choir';
    const { raw } = await buildMime(mail({ subject }), options);
    const headers = Buffer.from(raw).toString('latin1').split('\r\n\r\n')[0];
    if (!headers) throw new Error('Missing MIME headers');
    for (const line of headers.split('\r\n'))
      expect(line.length).toBeLessThanOrEqual(998);
    expect((await decodeMime(raw)).headers.subject).toBe(subject);
  },
);

test('allows plain URLs but rejects non-ASCII addresses before case folding', () => {
  const subject = 'https://example.test/?next=?/search?q?term?=1';
  expect(
    OutboundMailSchema.safeParse(
      mail({
        subject,
        to: [{ name: subject, address: 'person@example.test' }],
      }),
    ).success,
  ).toBe(true);
  expect(
    OutboundMailSchema.safeParse(
      mail({ to: [{ address: 'Kelvin@example.test' }] }),
    ).success,
  ).toBe(false);
});
