// For tests only: a provider that records instead of sending, and a decoder that shows what a
// mailbox would, so a canary can be found through encoded words, quoted-printable, and base64.
import { simpleParser } from 'mailparser';
import { createProvider } from './provider.ts';
import type {
  MailProvider,
  MailSendError,
  OutboundMail,
  SendResult,
} from './types.ts';

export interface RecordedMail {
  mail: OutboundMail;
  raw: Uint8Array;
  result: SendResult;
}

export interface RecordingMailProvider extends MailProvider {
  readonly kind: 'recording';
  readonly sent: RecordedMail[];
}

export function createRecordingMailProvider(
  options: {
    /** Thrown by every send of a valid message, which is then not recorded. */
    fail?: MailSendError;
    /** As the real providers'; any `from` domain when omitted. */
    allowedFromDomains?: string[];
  } = {},
): RecordingMailProvider {
  const sent: RecordedMail[] = [];
  const provider = createProvider({
    kind: 'recording',
    allowedFromDomains: options.allowedFromDomains,
    deliver(mail, { raw, messageId }) {
      if (options.fail) return Promise.reject(options.fail);
      const result = { providerMessageId: messageId, messageId };
      sent.push({ mail, raw, result });
      return Promise.resolve(messageId);
    },
  });
  return { ...provider, sent };
}

/** RFC 2047 encoded words. Adjacent ones are joined, and the space between them dropped. */
function decodeWords(value: string): string {
  const word = /=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g;
  const joined = value.replace(/(\?=)\s+(?==\?)/g, '$1');
  return joined.replace(/(?:=\?[^?]+\?[bqBQ]\?[^?]*\?=)+/g, (run: string) => {
    let charset = 'utf-8';
    // Joined before decoding, so a character split between two words survives.
    const bytes = [...run.matchAll(word)].map(
      ([, label = '', encoding = '', text = '']) => {
        charset = label;
        if (encoding.toLowerCase() === 'b') {
          return Buffer.from(text, 'base64');
        }
        const plain = text
          .replaceAll('_', ' ')
          .replace(/=([0-9a-f]{2})/gi, (_match, hex: string) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        return Buffer.from(plain, 'latin1');
      },
    );
    return new TextDecoder(charset).decode(Buffer.concat(bytes));
  });
}

/** Headers by lowercase name, unfolded and decoded, and the decoded bodies. */
export async function decodeMime(raw: Uint8Array | string): Promise<{
  headers: Record<string, string>;
  text: string;
  html: string | null;
}> {
  const parsed = await simpleParser(Buffer.from(raw), {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  const headers: Record<string, string> = {};
  for (const { key, line } of parsed.headerLines) {
    const unfolded = line.replace(/\r?\n(?=[ \t])/g, '');
    const value = decodeWords(unfolded.slice(unfolded.indexOf(':') + 1).trim());
    const before = headers[key];
    headers[key] = before === undefined ? value : `${before}\n${value}`;
  }
  return {
    headers,
    text: parsed.text ?? '',
    html: typeof parsed.html === 'string' ? parsed.html : null,
  };
}
