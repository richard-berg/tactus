import type { TimeContext } from '@tactus/clock';
import { activeAt, getOrg, schema, type DbExecutor } from '@tactus/db';
import {
  normalizeAddress,
  orgMailEligibility,
  type OrgMailTarget,
  type OrgMailEvidence,
  type Channel,
  type MailAddress,
  type NotificationCategory,
  type NotificationInbox,
  type NotificationOrigin,
  type NotificationSubject,
  type OutboundMail,
  type Urgency,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { and, eq, isNotNull } from 'drizzle-orm';
import { formatMessage, type RenderedMessage } from '../templates/engine.ts';
import { checkedNotificationMail } from './mail.ts';

export interface PlannedEmail {
  orgPersonId: string;
  origin: NotificationOrigin;
  originId: string;
  category: NotificationCategory;
  urgency: Urgency;
  subjectRef: { type: NotificationSubject; id: string } | null;
  inbox: NotificationInbox;
  mail: OutboundMail | null;
}

export interface TokenMinter {
  unsubscribe(a: {
    orgId: string;
    orgPersonId: string;
    category: NotificationCategory;
  }): string | null;
  openPixel(a: {
    orgId: string;
    orgPersonId: string;
    runId: string;
  }): string | null;
}
export const noTokenMinter: TokenMinter = {
  unsubscribe: () => null,
  openPixel: () => null,
};
export const inertTokenMinter: TokenMinter = {
  unsubscribe: () => 'replay-inert-token',
  openPixel: () => 'replay-inert-token',
};

export interface NotifyConfig {
  mailDomain: string;
  appOrigin: string;
}
interface Sender {
  from: MailAddress;
  replyTo: MailAddress[];
}

export async function senderIdentity(
  tx: DbExecutor,
  ctx: TimeContext & { orgId: string },
  cfg: NotifyConfig,
  { replyToPositionId }: { replyToPositionId: string | null },
): Promise<Sender> {
  const org = await getOrg(tx);
  if (org.id !== ctx.orgId.toLowerCase())
    throw new AppError('Notification tenant mismatch');
  const from = {
    name: formatMessage('notify.fromName', org.locale, {
      org: org.name,
    }).replace(/[\r\n]+/g, ' '),
    address: 'notify@' + org.slug + '.' + cfg.mailDomain,
  };
  if (replyToPositionId === null) return { from, replyTo: [] };
  const { orgPerson: p, positionHolder: h } = schema;
  const rows = await tx
    .select({ email: p.email })
    .from(h)
    .innerJoin(p, and(eq(p.orgId, org.id), eq(p.id, h.orgPersonId)))
    .where(
      and(
        eq(h.orgId, org.id),
        eq(h.positionId, replyToPositionId),
        activeAt(h.validDuring, ctx.clock.now()),
        isNotNull(p.email),
      ),
    );
  const addresses = new Set(
    rows.flatMap(({ email }) => (email ? [normalizeAddress(email)] : [])),
  );
  return {
    from,
    replyTo: [...addresses]
      .sort()
      .slice(0, 5)
      .map((address) => ({ address })),
  };
}

export function buildOutboundMail({
  orgId,
  category,
  sender,
  to,
  rendered,
}: {
  orgId: string;
  category: NotificationCategory;
  sender: Sender;
  to: MailAddress;
  rendered: RenderedMessage;
}): OutboundMail {
  return checkedNotificationMail(orgId, category, {
    origin: { kind: 'org', orgId },
    stream: 'transactional',
    from: sender.from,
    replyTo: sender.replyTo,
    to: [to],
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    headers: { 'Auto-Submitted': 'auto-generated' },
    tags: { category },
  });
}

// A trusted, request-local lookup over independently loaded consent and
// suppression records. No personal evidence belongs in an event or job.
export type NotificationMailLookup = (
  target: Readonly<Extract<OrgMailTarget, { kind: 'notification' }>>,
) => OrgMailEvidence | null;

export function channelsFor(
  recipient: { orgPersonId: string },
  category: NotificationCategory,
  review?: { orgId: string; address: string; lookup: NotificationMailLookup },
): readonly Channel[] {
  // Phase 0 callers have only the original email channel and readiness gate.
  if (!review) return ['email'];
  const target = Object.freeze({
    kind: 'notification' as const,
    orgId: review.orgId,
    orgPersonId: recipient.orgPersonId,
    address: normalizeAddress(review.address),
    category,
  });
  try {
    return orgMailEligibility(target, review.lookup(target)) ? ['email'] : [];
  } catch {
    // No fallback to default channels on unavailable or malformed evidence.
    return [];
  }
}

type MissingFeature = 'preferences' | 'unsubscribe' | 'open_tracking';
export function liveMailReadiness(): {
  ready: boolean;
  missing: MissingFeature[];
} {
  const missing: MissingFeature[] = [
    'preferences',
    'unsubscribe',
    'open_tracking',
  ];
  return { ready: missing.length === 0, missing };
}
