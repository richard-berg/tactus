import { FixedClock, Temporal } from '@tactus/clock';
import type { CommandTx, NotificationSender } from '@tactus/commands';
import { decodeInstant, getOrgLifecycle, schema, uuidv7 } from '@tactus/db';
import {
  CAPTURED_MAIL_ORIGINS,
  normalizeAddress,
  type CapturedMailOrigin,
  type CapturedMailReason,
} from '@tactus/domain';
import { AppError, type Logger } from '@tactus/observability';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { OutboundMailSchema, FILTERED_ENVELOPE } from '../schema.ts';
import {
  MailSendError,
  type MailAddress,
  type MailProvider,
  type OutboundMail,
  type SendResult,
} from '../types.ts';

export { normalizeAddress, type CapturedMailOrigin };

const Context = z.object({
  orgId: z.uuid(),
  origin: z.enum(CAPTURED_MAIL_ORIGINS),
  originId: z.uuid().nullable(),
  idempotencyKey: z.string().nullable(),
  replay: z.object({ asOf: z.instanceof(Temporal.Instant) }).nullable(),
});
export type OrgMailContext = z.infer<typeof Context>;

export interface OrgMailOutcome {
  sentTo: string[];
  capturedTo: string[];
  capturedMailId: string | null;
  send: SendResult | null;
}

export interface OrgMailer {
  /** Run inside the sending command. Roll a failed send back to its savepoint or abort the transaction. */
  send(
    tx: CommandTx,
    ctx: OrgMailContext,
    mail: OutboundMail,
    /** A caller can further restrict delivery after the gate has locked its inputs. */
    checkAccess?: () => Promise<boolean>,
  ): Promise<OrgMailOutcome>;
}

export class MailGateError extends AppError<'mail gate refused the message'> {
  constructor() {
    super('mail gate refused the message');
  }
}

/** The caller denied access before any capture or provider call. */
class RecipientExcluded extends AppError<'mail recipient excluded'> {
  constructor() {
    super('mail recipient excluded');
  }
}

function validated(input: OutboundMail): OutboundMail {
  try {
    return OutboundMailSchema.parse(input);
  } catch {
    throw new MailSendError('invalid_message');
  }
}

export function platformOnly(provider: MailProvider): MailProvider {
  return {
    kind: provider.kind,
    async send(input) {
      const mail = validated(input);
      if (mail.origin.kind !== 'platform') throw new MailGateError();
      return provider.send(mail);
    },
  };
}

export function partitionRecipients({
  status,
  allowlist,
  recipients,
  replay,
}: {
  status: string;
  allowlist: ReadonlySet<string>;
  recipients: string[];
  replay: boolean;
}): { send: string[]; capture: string[]; reason: CapturedMailReason | null } {
  const send: string[] = [];
  const capture: string[] = [];
  for (const address of new Set(recipients.map(normalizeAddress))) {
    if (
      !replay &&
      (status === 'live' || (status === 'evaluation' && allowlist.has(address)))
    ) {
      send.push(address);
    } else {
      capture.push(address);
    }
  }
  return {
    send,
    capture: capture.sort(),
    reason: !capture.length ? null : replay ? 'replay' : 'not_allowlisted',
  };
}

// Consume each address once, preferring To over Cc over Bcc. Never promote Bcc to a visible header.
function filtered(
  { to, cc, bcc, ...rest }: OutboundMail,
  sent: string[],
): OutboundMail {
  const remaining = new Set(sent);
  const take = (entries: MailAddress[] = []) =>
    entries.filter(({ address }) =>
      remaining.delete(normalizeAddress(address)),
    );
  const mail: OutboundMail = { ...rest, to: take(to) };
  const copies = take(cc);
  const blind = take(bcc);
  if (copies.length) mail.cc = copies;
  if (blind.length) mail.bcc = blind;
  if (!mail.to.length)
    Object.defineProperty(mail, FILTERED_ENVELOPE, { value: true });
  return mail;
}

function render({ name, address }: MailAddress) {
  return name ? `"${name.replace(/["\\]/g, '\\$&')}" <${address}>` : address;
}

async function capture(
  tx: CommandTx,
  ctx: OrgMailContext,
  mail: OutboundMail,
  capturedAt: Temporal.Instant,
  intendedRecipients: string[],
  reason: CapturedMailReason,
) {
  const t = schema.capturedMail;
  const { orgId, origin, originId, idempotencyKey, replay } = ctx;
  const [inserted] = await tx
    .insert(t)
    .values({
      id: uuidv7(new FixedClock(capturedAt)),
      orgId,
      origin,
      originId,
      reason,
      asOf: replay?.asOf ?? null,
      intendedRecipients,
      fromHeader: render(mail.from),
      replyTo: (mail.replyTo ?? []).map(render),
      subject: mail.subject,
      textBody: mail.text,
      htmlBody: mail.html ?? null,
      headers: mail.headers ?? {},
      idempotencyKey,
      capturedAt,
    })
    .onConflictDoNothing({
      target: [t.orgId, t.idempotencyKey],
      where: isNotNull(t.idempotencyKey),
    })
    .returning({ id: t.id });
  if (inserted) return inserted.id;
  if (idempotencyKey === null) throw new MailGateError();
  const [existing] = await tx
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.orgId, orgId), eq(t.idempotencyKey, idempotencyKey)));
  if (!existing) throw new MailGateError();
  return existing.id;
}

async function prepare(
  tx: CommandTx,
  context: OrgMailContext,
  mail: OutboundMail,
  checkAccess?: () => Promise<boolean>,
) {
  const ctx = Context.parse(context);
  if (mail.origin.kind !== 'org' || mail.origin.orgId !== ctx.orgId)
    throw new MailGateError();
  const {
    rows: [session],
  } = await tx.execute<{ tenant: string; instant: string }>(sql`
    select current_setting('tactus.org_id', true) as tenant, current_setting('tactus.now', true) as instant`);
  if (session?.tenant !== ctx.orgId || !session.instant)
    throw new MailGateError();
  const now = decodeInstant(session.instant);
  const { status } = await getOrgLifecycle(tx, { lock: 'share' });
  const t = schema.mailAllowlistEntry;
  const rows = await tx
    .select({ address: t.address })
    .from(t)
    .where(eq(t.orgId, ctx.orgId))
    // Keep an admin's removal from committing between partition and delivery.
    .for('share');
  // A grant can expire while waiting for any allowlist row. Check access
  // under these locks before writing a capture or resolving the provider.
  if (checkAccess && !(await checkAccess())) return null;
  const {
    send: sentTo,
    capture: capturedTo,
    reason,
  } = partitionRecipients({
    status,
    allowlist: new Set(rows.map((r) => r.address)),
    recipients: [...mail.to, ...(mail.cc ?? []), ...(mail.bcc ?? [])].map(
      (r) => r.address,
    ),
    replay: ctx.replay !== null,
  });
  const capturedMailId =
    reason === null
      ? null
      : await capture(tx, ctx, mail, now, capturedTo, reason);
  return {
    orgId: ctx.orgId,
    origin: ctx.origin,
    reason,
    sentTo,
    capturedTo,
    capturedMailId,
  };
}

export function createOrgMailer({
  provider,
  logger,
}: {
  /** Resolve the transport only if the gate permits at least one recipient. */
  provider: MailProvider | (() => MailProvider);
  logger: Logger;
}): OrgMailer {
  const getProvider =
    typeof provider === 'function' ? provider : () => provider;
  return {
    async send(tx, ctx, input, checkAccess) {
      const mail = validated(input);
      // Zod diagnostics and database errors can quote the message or its addresses.
      const prepared = await prepare(tx, ctx, mail, checkAccess).catch(() => {
        throw new MailGateError();
      });
      if (!prepared) throw new RecipientExcluded();
      const { orgId, origin, reason, sentTo, capturedTo, capturedMailId } =
        prepared;
      const send = sentTo.length
        ? await getProvider().send(filtered(mail, sentTo))
        : null;
      logger.info(
        {
          orgId,
          origin,
          reason,
          sentCount: sentTo.length,
          capturedCount: capturedTo.length,
        },
        'org mail processed',
      );
      return { sentTo, capturedTo, capturedMailId, send };
    },
  };
}

/** The job layer receives only a gated sender and closed error codes. */
export function notificationSender(mailer: OrgMailer): NotificationSender {
  return async (tx, ctx, mail, checkReportAccess) => {
    if (ctx.origin === 'report' && !checkReportAccess)
      return { status: 'excluded' };
    try {
      const { sentTo, send, capturedMailId } = await mailer.send(
        tx,
        ctx,
        mail,
        checkReportAccess,
      );
      if (sentTo.length && send) return { status: 'sent', send };
      if (!sentTo.length && capturedMailId)
        return { status: 'captured', capturedMailId };
      throw new MailGateError();
    } catch (error) {
      if (error instanceof RecipientExcluded) return { status: 'excluded' };
      if (error instanceof MailGateError)
        return { status: 'failed', errorKind: 'gate_error', errorCode: null };
      if (error instanceof MailSendError)
        return {
          status: 'failed',
          errorKind: error.retryable
            ? 'provider_retryable'
            : 'provider_rejected',
          errorCode: error.code,
        };
      return {
        status: 'failed',
        errorKind: 'provider_rejected',
        errorCode: null,
      };
    }
  };
}
