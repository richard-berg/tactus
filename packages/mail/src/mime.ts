// One RFC 5322 message for both transports.
import MailComposer from 'nodemailer/lib/mail-composer';
import type { MailAddress, OutboundMail } from './types.ts';

// Copies: the composer rewrites the address objects it is given.
const copy = ({ address, name }: MailAddress) => ({
  address,
  name: name ?? '',
});

// Each encoded word must fit within 75 characters.
// 39 UTF-8 bytes leave room for Subject and the encoded-word delimiters.
function encodedWords(value: string): string {
  const words: string[] = [];
  let chunk = '';

  const encode = (text: string) =>
    `=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`;

  for (const character of value) {
    if (Buffer.byteLength(chunk + character) > 39) {
      words.push(encode(chunk));
      chunk = '';
    }
    chunk += character;
  }
  if (chunk) words.push(encode(chunk));
  return words.join(' ');
}

/** `mail` must already have passed `OutboundMailSchema`. Bcc is left out of the message. */
export async function buildMime(
  mail: OutboundMail,
  { messageIdDomain }: { messageIdDomain: string },
): Promise<{ raw: Uint8Array; messageId: string }> {
  const messageId = `<${crypto.randomUUID()}@${messageIdDomain}>`;
  const composer = new MailComposer({
    from: copy(mail.from),
    to: mail.to.map(copy),
    cc: (mail.cc ?? []).map(copy),
    bcc: (mail.bcc ?? []).map(copy),
    replyTo: (mail.replyTo ?? []).map(copy),
    subject: mail.subject,
    text: mail.text,
    ...(mail.html === undefined ? {} : { html: mail.html }),
    headers: { ...mail.headers },
    messageId,
    newline: '\r\n',
    // No content can make the composer read a file or fetch a URL (SSRF, ADR-021).
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const message = composer.compile();

  if (mail.subject.length >= 990) {
    message.setHeader('Subject', {
      prepared: true,
      foldLines: true,
      value: encodedWords(mail.subject),
    });
  }

  const built = await message.build();
  // SMTP ends the data with a line break; end with one so the server gets exactly these bytes.
  const raw =
    built.at(-1) === 0x0a ? built : Buffer.concat([built, Buffer.from('\r\n')]);
  return { raw, messageId };
}
