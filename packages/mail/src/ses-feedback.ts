// SNS configuration-set event payloads, after authentication at the ingress.
// The accepted receipt comes from the private send ledger in the same SES scope.
import {
  MailEnvelopeSchema,
  normalizeAddress,
  suppressionFromFeedback,
} from '@tactus/domain';
import { z } from 'zod';
import { sesNames } from './ses.ts';

const address =
  MailEnvelopeSchema.shape.to.element.shape.address.transform(normalizeAddress);
const recipients = z.array(address).min(1).max(50);
const affected = z
  .array(z.object({ emailAddress: address }))
  .min(1)
  .max(50);
const providerId = z.string().regex(/^[A-Za-z0-9_-]{1,255}$/);
const accountId = z.string().regex(/^\d{12}$/);

const receipt = z.strictObject({
  orgId: z.uuid().toLowerCase(),
  providerMessageId: providerId,
  recipients,
});

// Pick only the fields used for attribution. Headers, diagnostics and
// provider-specific extras must never leave this boundary.
const mail = z.object({
  sendingAccountId: accountId,
  messageId: providerId,
  destination: recipients,
  tags: z.object({
    'ses:configuration-set': z.tuple([
      z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    ]),
  }),
});
const event = z.discriminatedUnion('eventType', [
  z.object({
    eventType: z.literal('Bounce'),
    mail,
    bounce: z.object({
      bounceType: z.string(),
      bounceSubType: z.string(),
      feedbackId: providerId,
      bouncedRecipients: affected,
    }),
  }),
  z.object({
    eventType: z.literal('Complaint'),
    mail,
    complaint: z.object({
      complaintSubType: z.string().nullish(),
      complaintFeedbackType: z.string().optional(),
      feedbackId: providerId,
      complainedRecipients: affected,
    }),
  }),
]);
const eventKind = z.object({ eventType: z.string() });

type Suppression = NonNullable<ReturnType<typeof suppressionFromFeedback>>;

type SesFeedback =
  | { status: 'invalid' | 'ignored' | 'unmatched' | 'ambiguous' }
  | { status: 'matched'; suppressions: Suppression[] };

/**
 * Correlate feedback to the tenant's original accepted recipient envelope.
 * The caller authenticates the SNS notification and scopes the receipt lookup
 * to the expected account and Region. Results are platform-private proposals.
 */
export function correlateSesFeedback(
  payload: unknown,
  accepted: unknown,
  scope: { sendingAccountId: string; namePrefix: string },
): SesFeedback {
  const kind = eventKind.safeParse(payload);
  if (!kind.success) return { status: 'invalid' };
  if (kind.data.eventType !== 'Bounce' && kind.data.eventType !== 'Complaint')
    return { status: 'ignored' };

  const parsed = event.safeParse(payload);
  if (!parsed.success) return { status: 'invalid' };
  const expected = receipt.safeParse(accepted);
  if (!expected.success) return { status: 'unmatched' };

  const { orgId, providerMessageId, recipients: envelope } = expected.data;
  const received = parsed.data;
  const { configurationSetName } = sesNames(scope.namePrefix, {
    kind: 'org',
    orgId,
  });
  const sent = new Set(envelope);
  const destinations = new Set(received.mail.destination);
  if (
    received.mail.sendingAccountId !== scope.sendingAccountId ||
    received.mail.messageId !== providerMessageId ||
    received.mail.tags['ses:configuration-set'][0] !== configurationSetName ||
    sent.size !== destinations.size ||
    ![...destinations].every((address) => sent.has(address))
  )
    return { status: 'unmatched' };

  const bounce = received.eventType === 'Bounce' ? received.bounce : null;
  const complaint =
    received.eventType === 'Complaint' ? received.complaint : null;
  // Only fresh hard bounces are eligible. Provider-side suppressions and
  // unsubscribe signals have separate scope and create no suppression here.
  if (
    bounce &&
    (bounce.bounceType !== 'Permanent' ||
      !['General', 'NoEmail'].includes(bounce.bounceSubType))
  )
    return { status: 'ignored' };
  if (
    complaint &&
    (complaint.complaintSubType != null ||
      (complaint.complaintFeedbackType !== undefined &&
        complaint.complaintFeedbackType !== 'abuse'))
  )
    return { status: 'ignored' };

  // A provider can list every candidate on the reporting mail domain.
  // A single-recipient envelope avoids suppressing someone else's mailbox.
  if (complaint && envelope.length !== 1) return { status: 'ambiguous' };

  const { addresses, reason, sourceEventId } =
    received.eventType === 'Bounce'
      ? {
          addresses: received.bounce.bouncedRecipients,
          reason: 'bounce',
          sourceEventId: received.bounce.feedbackId,
        }
      : {
          addresses: received.complaint.complainedRecipients,
          reason: 'complaint',
          sourceEventId: received.complaint.feedbackId,
        };
  const suppressions: Suppression[] = [];
  for (const address of new Set(addresses.map((entry) => entry.emailAddress))) {
    if (!sent.has(address)) return { status: 'unmatched' };
    const suppression = suppressionFromFeedback(
      { orgId, providerMessageId, address },
      {
        orgId,
        providerMessageId: received.mail.messageId,
        address,
        reason,
        sourceEventId,
      },
    );
    if (!suppression) return { status: 'unmatched' };
    suppressions.push(suppression);
  }
  return { status: 'matched', suppressions };
}
