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

export const MailOriginSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('platform'), purpose: z.literal('auth') }),
  // A UUID, because SES tenant and configuration-set names are built from it.
  z.strictObject({ kind: z.literal('org'), orgId: z.uuid() }),
]);

const tag = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const header = z.exactOptional(oneLine);

export const OutboundMailSchema = z
  .strictObject({
    origin: MailOriginSchema,
    stream: z.literal('transactional'),
    from: address,
    replyTo: z.exactOptional(z.array(address).max(5)),
    to: z.array(address).min(1).max(MAX_RECIPIENTS),
    cc: z.exactOptional(z.array(address)),
    bcc: z.exactOptional(z.array(address)),
    subject: literal.max(998),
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
    tags: z.exactOptional(
      z.record(tag, tag).refine((tags) => Object.keys(tags).length <= 10),
    ),
  })
  .refine(
    (mail) =>
      mail.to.length + (mail.cc?.length ?? 0) + (mail.bcc?.length ?? 0) <=
      MAX_RECIPIENTS,
  )
  .refine(
    (mail) =>
      Buffer.byteLength(mail.text) + Buffer.byteLength(mail.html ?? '') <=
      MAX_BODY_BYTES,
  );
