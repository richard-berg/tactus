// Every message is validated before any I/O. Header-bound values can't hold CR, LF, or NUL, so a
// caller's value can't add a header (header injection).
import { z } from 'zod';

const MAX_RECIPIENTS = 50;
const MAX_BODY_BYTES = 1024 * 1024;

const oneLine = z.string().regex(/^[^\r\n\0]*$/);

// An RFC 2047 reader would decode an encoded word after our one-line check.
const literal = oneLine.refine(
  (value) =>
    !/=\?[A-Za-z0-9!#$%&'*+.^_`{|}~-]+\?[bBqQ]\?[^\s?]+\?=/u.test(value),
  'Use plain text instead of encoded words.',
);

const address = z.strictObject({
  address: z
    .email({
      error:
        'Enter a valid email address using ASCII characters only. Internationalized email addresses are not supported.',
    })
    .max(254),
  name: z.exactOptional(literal),
});

export type MailAddress = z.infer<typeof address>;

/** #60 gates every org message. Platform mail belongs to no org. */
export const MailOriginSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('platform'), purpose: z.literal('auth') }),
  // A UUID, because SES tenant and configuration-set names are built from it.
  z.strictObject({ kind: z.literal('org'), orgId: z.uuid() }),
]);

export type MailOrigin = z.infer<typeof MailOriginSchema>;

const tag = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const header = z.exactOptional(oneLine);

// Strip surrounding spaces before email validation. Never trim CR, LF, or other controls.
const recipient = address.extend({
  address: z
    .string()
    .max(254)
    .transform((value) => value.replace(/^ +| +$/g, ''))
    .pipe(address.shape.address),
});

// Filtering may leave only Cc or Bcc. The transport still requires a nonempty envelope.
export const MailEnvelopeSchema = z
  .strictObject({
    origin: MailOriginSchema,
    stream: z.literal('transactional'), // 'list' arrives with Phase 1 lists (ADR-023)
    from: address,
    /** At most 5. */
    replyTo: z.exactOptional(z.array(address).max(5)),
    to: z.array(recipient).max(MAX_RECIPIENTS),
    cc: z.exactOptional(z.array(recipient)),
    bcc: z.exactOptional(z.array(recipient)),
    /** At most 998 characters. */
    subject: literal.max(998),
    /** Every message has a plain-text part. */
    text: z.string().min(1),
    html: z.exactOptional(z.string()),
    headers: z.exactOptional(
      z.strictObject({
        'List-Unsubscribe': header,
        'List-Unsubscribe-Post': header,
        'Auto-Submitted': header,
        'In-Reply-To': header,
        References: header,
      }),
    ),
    /** At most 10 ASCII tags. */
    tags: z.exactOptional(
      z.record(tag, tag).refine((tags) => Object.keys(tags).length <= 10),
    ),
  })
  .refine((mail) => mail.to.length || mail.cc?.length || mail.bcc?.length)
  .refine(
    (mail) =>
      mail.to.length + (mail.cc?.length ?? 0) + (mail.bcc?.length ?? 0) <=
      MAX_RECIPIENTS,
  )
  .refine(
    ({ text, html = '' }) => {
      // Bound allocations before measuring UTF-8 bytes in this client-safe package.
      if (text.length + html.length > MAX_BODY_BYTES) return false;
      const utf8 = new TextEncoder();
      return (
        utf8.encode(text).byteLength + utf8.encode(html).byteLength <=
        MAX_BODY_BYTES
      );
    },
    // Identify a size failure separately from the envelope's recipient checks.
    { path: ['text'] },
  );

export const OutboundMailSchema = MailEnvelopeSchema.safeExtend({
  /** At least one To, and at most 50 recipients across To, Cc, and Bcc. */
  to: z.array(recipient).min(1).max(MAX_RECIPIENTS),
});
export type OutboundMail = z.infer<typeof OutboundMailSchema>;
export type AllowedHeader = keyof NonNullable<OutboundMail['headers']>;

export interface SendResult {
  /** SES's MessageId, or the SMTP Message-ID. */
  providerMessageId: string;
  /** The Message-ID header we generated, such as `<uuid@domain>`. */
  messageId: string;
}

export const MAIL_ERROR_CODES = [
  'invalid_message',
  'rejected',
  'throttled',
  'unavailable',
  'auth_failed',
  'config',
] as const;
export type MailErrorCode = (typeof MAIL_ERROR_CODES)[number];
