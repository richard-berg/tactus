// What every provider does around its transport: validate, build the message, log one record, and
// let nothing but a MailSendError out.
import type { Logger } from '@tactus/observability';
import { buildMime } from './mime.ts';
import {
  MailOriginSchema,
  EnvelopeSchema,
  OutboundMailSchema,
  FILTERED_ENVELOPE,
} from './schema.ts';
import {
  MailSendError,
  type MailOrigin,
  type MailProvider,
  type OutboundMail,
  type SendResult,
} from './types.ts';

export interface Built {
  raw: Uint8Array;
  messageId: string;
}

export interface Delivered {
  /** The provider's ID for the message. */
  id: string;
  /** How many recipients the server refused, when it accepted others. */
  refused?: number;
}

export interface Transport<K extends MailProvider['kind']> {
  kind: K;
  /** Any `from` domain when omitted. */
  allowedFromDomains?: readonly string[] | undefined;
  logger?: Logger;
  /** It doesn't retry. */
  deliver(mail: OutboundMail, built: Built): Promise<Delivered>;
}

const domainOf = (address: string) =>
  address.slice(address.lastIndexOf('@') + 1);

function isAllowed(address: string, allowed: readonly string[]): boolean {
  const domain = domainOf(address).toLowerCase();
  return allowed.some((listed) => {
    const parent = listed.toLowerCase();
    return domain === parent || domain.endsWith(`.${parent}`);
  });
}

/** Validate the envelope, enforce sender domains and build MIME before any transport I/O. */
export async function prepareMail(
  input: unknown,
  allowed: readonly string[] | undefined,
): Promise<{ mail: OutboundMail; built: Built }> {
  // A thrown error here can quote the message, so none of it is kept.
  try {
    const filtered =
      typeof input === 'object' && input !== null && FILTERED_ENVELOPE in input;
    const mail = (filtered ? EnvelopeSchema : OutboundMailSchema).parse(input);
    if (allowed === undefined || isAllowed(mail.from.address, allowed)) {
      const messageIdDomain = domainOf(mail.from.address);
      return { mail, built: await buildMime(mail, { messageIdDomain }) };
    }
  } catch {
    // Reported below.
  }
  throw new MailSendError('invalid_message');
}

/** The origin fields of a log record, only if they are what they claim to be. */
function originFields(origin: unknown): { origin?: string; orgId?: string } {
  const parsed = MailOriginSchema.safeParse(origin);
  if (!parsed.success) return {};
  const value: MailOrigin = parsed.data;
  return value.kind === 'org'
    ? { origin: value.kind, orgId: value.orgId }
    : { origin: value.kind };
}

export function createProvider<K extends MailProvider['kind']>(
  transport: Transport<K>,
): MailProvider & { readonly kind: K } {
  const { kind, logger } = transport;

  async function send(input: OutboundMail): Promise<SendResult> {
    try {
      const { mail, built } = await prepareMail(
        input,
        transport.allowedFromDomains,
      );
      const { id: providerMessageId, refused = 0 } = await transport.deliver(
        mail,
        built,
      );
      logger?.info(
        {
          provider: kind,
          ...originFields(mail.origin),
          stream: mail.stream,
          recipients:
            mail.to.length + (mail.cc?.length ?? 0) + (mail.bcc?.length ?? 0),
          ...(refused > 0 ? { refused } : {}),
          providerMessageId,
        },
        'mail sent',
      );
      return { providerMessageId, messageId: built.messageId };
    } catch (caught) {
      const error =
        caught instanceof MailSendError
          ? caught
          : new MailSendError('unavailable');
      logger?.warn(
        {
          provider: kind,
          ...originFields((input as Partial<OutboundMail> | undefined)?.origin),
          ...error.details,
        },
        'mail send failed',
      );
      throw error;
    }
  }

  return { kind, send };
}
