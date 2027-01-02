import { Temporal, type Clock } from '@tactus/clock';
import { z } from 'zod';
import { normalizeAddress } from './evaluation.ts';
import { MailEnvelopeSchema } from './mail.ts';
import { NOTIFICATION_CATEGORIES } from './notifications.ts';

const id = z.uuid().toLowerCase();
const address =
  MailEnvelopeSchema.shape.to.element.shape.address.transform(normalizeAddress);
const delivered = z.strictObject({
  orgId: id,
  address,
  providerMessageId: z.string().min(1),
});
const feedback = delivered.extend({
  sourceEventId: z.string().min(1),
  reason: z.enum(['bounce', 'complaint']),
});

/**
 * Internal, after provider authentication and bounce classification. Bind
 * each recipient independently to an accepted delivery. Never trust a tenant
 * or address supplied by a webhook alone. A null result needs investigation.
 */
export function suppressionFromFeedback(delivery: unknown, event: unknown) {
  const sent = delivered.safeParse(delivery);
  const received = feedback.safeParse(event);
  if (
    !sent.success ||
    !received.success ||
    sent.data.orgId !== received.data.orgId ||
    sent.data.address !== received.data.address ||
    sent.data.providerMessageId !== received.data.providerMessageId
  )
    return null;
  const { address, reason, sourceEventId } = received.data;
  // Platform-private. Reprocessing the event yields the same suppression.
  return { address, reason, sourceEventId };
}

const recipient = { orgId: id, orgPersonId: id, address };
const member = z.strictObject(recipient);
const category = z.enum(NOTIFICATION_CATEGORIES);
const target = z.discriminatedUnion('kind', [
  z.strictObject({ ...recipient, kind: z.literal('list'), groupId: id }),
  z.strictObject({ ...recipient, kind: z.literal('notification'), category }),
]);
export type OrgMailTarget = z.input<typeof target>;

const evidence = z.strictObject({
  // These checks are per organization. Quota reservation and breaker
  // thresholds belong to the trusted caller, never to the recipient.
  tenant: z.strictObject({
    orgId: id,
    enforcement: z.enum(['active', 'restricted', 'suspended']),
    circuitOpen: z.boolean(),
    withinLimit: z.boolean(),
  }),
  // Suppressions are global to an address. Require a positive lookup, including
  // a checked address when the store has no matching suppression.
  suppression: z.strictObject({ address, blocked: z.boolean() }),
  consent: z.discriminatedUnion('kind', [
    z.strictObject({
      ...recipient,
      kind: z.literal('list'),
      groupId: id,
      required: z.boolean(),
      source: z.enum(['admin', 'import', 'public']),
      evidence: z.enum(['pending', 'notice', 'double_opt_in']),
      optedOut: z.boolean(),
    }),
    z.strictObject({
      ...recipient,
      kind: z.literal('notification'),
      category,
      mandatoryEmail: z.boolean(),
      defaultEmail: z.boolean(),
      // null means the person has no override of the org's default.
      emailPreference: z.boolean().nullable(),
      optedOut: z.boolean(),
    }),
  ]),
});

export type OrgMailEvidence = z.input<typeof evidence>;

type Member = z.output<typeof member>;
function passesMailChecks(
  person: Member,
  record: Member,
  { tenant, suppression }: Pick<OrgMailEvidence, 'tenant' | 'suppression'>,
) {
  return (
    tenant.orgId === person.orgId &&
    tenant.enforcement === 'active' &&
    !tenant.circuitOpen &&
    tenant.withinLimit &&
    suppression.address === person.address &&
    !suppression.blocked &&
    record.orgId === person.orgId &&
    record.orgPersonId === person.orgPersonId &&
    record.address === person.address
  );
}

const noticeReview = z.strictObject({
  tenant: evidence.shape.tenant,
  suppression: evidence.shape.suppression,
  lifecycle: z.strictObject({
    orgId: id,
    status: z.literal('live'),
    wentLiveAt: z.instanceof(Temporal.Instant),
  }),
  readiness: z.strictObject({ ready: z.literal(true), missing: z.tuple([]) }),
  replay: z.null(),
  // One trusted lookup per org and OrgPerson, independent of list and source.
  // Unknown, pending and uncertain delivery attempts cannot start another.
  addition: member.extend({
    source: z.enum(['admin', 'import']),
    prior: z.enum(['not_sent', 'accepted']),
    optedOut: z.literal(false),
  }),
});

/**
 * ADR-029. Require one-click opt-out on the separate addition notice.
 * This is only a decision over trusted records, never evidence of delivery.
 * Reserve the one attempt atomically and recheck all gates before sending.
 */
export function addedMemberNotice(
  intended: Member,
  wallClock: Clock,
  snapshot: unknown,
): 'one_click' | 'unchanged' | null {
  const request = member.safeParse(intended);
  const current = noticeReview.safeParse(snapshot);
  if (!request.success || !current.success) return null;
  const { lifecycle, addition } = current.data;
  if (
    lifecycle.orgId !== request.data.orgId ||
    Temporal.Instant.compare(lifecycle.wentLiveAt, wallClock.now()) > 0 ||
    !passesMailChecks(request.data, addition, current.data)
  )
    return null;
  return addition.prior === 'accepted' ? 'unchanged' : 'one_click';
}

/**
 * Resolve one recipient and one list or notification category at a time.
 * This is a restriction on already-authorized mail. It grants no membership,
 * access to an archive, or permission to contact a provider.
 */
export function orgMailEligibility(
  intended: OrgMailTarget,
  snapshot: unknown,
): 'one_click' | 'manage_preferences' | null {
  const request = target.safeParse(intended);
  const current = evidence.safeParse(snapshot);
  if (!request.success || !current.success) return null;
  const { consent } = current.data;
  const person = request.data;
  if (!passesMailChecks(person, consent, current.data)) return null;

  if (person.kind === 'list') {
    // Required lists also honor opt-outs. A notice does not confirm public signup.
    return consent.kind === 'list' &&
      person.groupId === consent.groupId &&
      !consent.optedOut &&
      consent.evidence ===
        (consent.source === 'public' ? 'double_opt_in' : 'notice')
      ? 'one_click'
      : null;
  }
  if (consent.kind !== 'notification' || person.category !== consent.category)
    return null;
  if (person.category === 'account_security' || consent.mandatoryEmail)
    return 'manage_preferences';
  return !consent.optedOut && (consent.emailPreference ?? consent.defaultEmail)
    ? 'one_click'
    : null;
}
