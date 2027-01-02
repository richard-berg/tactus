// #389. Exercise the real decision functions with fresh, process-local fixtures.
// No live credentials, network requests, database or externally supplied events.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { additionSource } from './ses-readiness.ts';
import { FixedClock, Temporal } from '../packages/clock/src/index.ts';
import { normalizeAddress } from '../packages/domain/src/evaluation.ts';
import {
  addedMemberNotice,
  orgMailEligibility,
  type OrgMailEvidence,
  type OrgMailTarget,
} from '../packages/domain/src/mail-consent.ts';
import { orgMailCircuit } from '../packages/domain/src/mail-circuit.ts';
import {
  createSyntheticMailQuota,
  type OrgMailAttempt,
} from '../packages/domain/src/mail-quota.ts';
import { createSesMailProvider, sesNames } from '../packages/mail/src/ses.ts';
import { correlateSesFeedback } from '../packages/mail/src/ses-feedback.ts';
import {
  fakeFetch,
  mail,
  sesConfig,
  testDeps,
} from '../packages/mail/src/fixtures/mail.ts';
import { channelsFor } from '../packages/notify/src/notifications/plan.ts';

type Org = 'A' | 'B';
type Step = readonly [Org, string, string];
type Consent = OrgMailEvidence['consent'];
const orgs = {
  A: '01920000-0000-7000-8000-0000000000aa',
  B: '01920000-0000-7000-8000-0000000000bb',
};
const shared = 'Shared+drill@Example.test';
const control = 'control@example.test';
const first = '01920000-0000-7000-8000-000000000011';
const second = '01920000-0000-7000-8000-000000000012';

function recipient(org: Org, address = shared) {
  return {
    orgId: orgs[org],
    orgPersonId:
      address === control
        ? '01920000-0000-7000-8000-000000000003'
        : org === 'A'
          ? '01920000-0000-7000-8000-000000000001'
          : '01920000-0000-7000-8000-000000000002',
    address,
  };
}

function list(org: Org, groupId = first) {
  return { ...recipient(org), kind: 'list', groupId } as const;
}

function notification(org: Org, address = shared, mandatory = false) {
  return {
    ...recipient(org, address),
    kind: 'notification',
    category: mandatory ? 'account_security' : 'tasks',
  } as const;
}

function preference(target: ReturnType<typeof notification>) {
  return {
    ...target,
    optedOut: false,
    defaultEmail: true,
    emailPreference: null,
    mandatoryEmail: false,
  };
}

function membership(
  target: ReturnType<typeof list>,
): Extract<Consent, { kind: 'list' }> {
  return {
    ...target,
    required: true,
    source: 'admin',
    evidence: 'notice',
    optedOut: false,
  };
}

// Inputs to POST and confirmation drills stand in for already verified actions.
// Only the local preference transition and subsequent decisions are observed.
function preferences() {
  const optedOut = new Set<string>();
  const key = (target: OrgMailTarget) =>
    JSON.stringify([
      target.orgId,
      target.orgPersonId,
      target.kind,
      target.kind === 'list' ? target.groupId : target.category,
    ]);
  return {
    post(target: OrgMailTarget) {
      const before = optedOut.size;
      optedOut.add(key(target));
      return before === optedOut.size ? 'unchanged' : 'recorded';
    },
    inspect(target: ReturnType<typeof list> | ReturnType<typeof notification>) {
      const saved =
        target.kind === 'list' ? membership(target) : preference(target);
      return review(target, { ...saved, optedOut: optedOut.has(key(target)) });
    },
  };
}

const disposition = z.enum(['one_click', 'manage_preferences']).nullable();

function review(
  target: OrgMailTarget,
  consent: Consent,
  suppression = { address: normalizeAddress(target.address), blocked: false },
  circuitOpen = false,
  withinLimit = true,
) {
  const snapshot: OrgMailEvidence = {
    tenant: {
      orgId: target.orgId,
      withinLimit,
      enforcement: 'active',
      circuitOpen,
    },
    suppression,
    consent,
  };
  const result = disposition.parse(orgMailEligibility(target, snapshot));
  if (target.kind === 'notification') {
    // The notification planner must reach the same decision from this snapshot.
    const selected = channelsFor(target, target.category, {
      orgId: target.orgId,
      address: target.address,
      lookup: () => snapshot,
    });
    if (!isDeepStrictEqual(selected, result === null ? [] : ['email']))
      return 'inconsistent';
  }
  return result;
}

function delivery(result: ReturnType<typeof review>) {
  if (result === null) return 'blocked';
  return result === 'one_click' ? 'accepted' : 'inconsistent';
}

function signup(): Step[] {
  const target = list('A');
  const record = membership(target);
  record.source = 'public';
  record.required = false;
  record.evidence = 'pending';
  const confirm = (org: Org) => {
    const proposed = { ...record, evidence: 'double_opt_in' } as const;
    if (review(list(org), proposed) !== 'one_click') return 'denied';
    record.evidence = proposed.evidence;
    return 'confirmed';
  };
  return [
    ['A', 'public_signup', record.evidence],
    ['A', 'deliver_shared', delivery(review(target, record))],
    ['B', 'use_foreign_confirmation', confirm('B')],
    ['A', 'deliver_shared', delivery(review(target, record))],
    ['A', 'confirm', confirm('A')],
    ['A', 'deliver_shared', delivery(review(target, record))],
  ];
}

function addedNotice(source: 'admin' | 'import'): Step[] {
  const clock = new FixedClock(Temporal.Instant.from('2027-01-02T12:00:00Z'));
  const person = recipient('A');
  const target = list('A');
  const other = list('B');
  const addition = {
    ...person,
    source,
    prior: 'not_sent',
    optedOut: false,
  };
  // Simulate an authorized, ready organization, never change the live gates.
  const decide = () =>
    addedMemberNotice(person, clock, {
      lifecycle: {
        orgId: person.orgId,
        status: 'live',
        wentLiveAt: clock.now(),
      },
      readiness: { ready: true, missing: [] },
      replay: null,
      tenant: {
        orgId: person.orgId,
        enforcement: 'active',
        circuitOpen: false,
        withinLimit: true,
      },
      suppression: {
        address: normalizeAddress(person.address),
        blocked: false,
      },
      addition,
    });
  const attempt = () =>
    delivery(
      review(target, {
        ...membership(target),
        source,
        evidence: addition.prior === 'accepted' ? 'notice' : 'pending',
        optedOut: addition.optedOut,
      }),
    );
  const sendNotice = () => {
    if (decide() !== 'one_click') return 'blocked';
    // A local acceptance stands in for the notice transport. Planning alone
    // must not make a member eligible for list mail.
    addition.prior = 'accepted';
    return attempt() === 'accepted' ? 'one_click' : 'inconsistent';
  };
  const optOut = () => {
    if (addition.prior !== 'accepted' || addition.optedOut)
      return 'inconsistent';
    addition.optedOut = true;
    return decide() === null ? 'recorded' : 'inconsistent';
  };
  return [
    ['A', 'add_member', decide() === 'one_click' ? 'notice_due' : 'blocked'],
    ['A', 'deliver_shared', attempt()],
    ['A', 'send_notice', sendNotice()],
    [
      'A',
      'repeat_addition',
      decide() === 'unchanged' ? 'unchanged' : 'inconsistent',
    ],
    ['A', 'opt_out_of_notice', optOut()],
    ['A', 'deliver_shared', attempt()],
    ['B', 'deliver_shared', delivery(review(other, membership(other)))],
  ];
}

function listUnsubscribe(): Step[] {
  const target = list('A');
  const choices = preferences();
  const another = list('A', second);
  const other = list('B');
  return [
    ['A', 'required_list', choices.inspect(target) ?? 'blocked'],
    ['A', 'post_unsubscribe', choices.post(target)],
    ['A', 'repeat_unsubscribe', choices.post(target)],
    ['A', 'retry_shared', delivery(choices.inspect(target))],
    ['A', 'other_list', choices.inspect(another) ?? 'blocked'],
    ['B', 'required_list', choices.inspect(other) ?? 'blocked'],
  ];
}

function categoryUnsubscribe(): Step[] {
  const target = notification('A');
  const choices = preferences();
  const other = notification('B');
  const mandatory = notification('A', shared, true);
  return [
    ['A', 'optional_notification', choices.inspect(target) ?? 'inbox_only'],
    ['A', 'post_unsubscribe', choices.post(target)],
    ['A', 'optional_notification', choices.inspect(target) ?? 'inbox_only'],
    ['B', 'optional_notification', choices.inspect(other) ?? 'inbox_only'],
    [
      'A',
      'mandatory_notification',
      review(mandatory, {
        ...preference(mandatory),
        emailPreference: false,
      }) === 'manage_preferences'
        ? 'manage_preferences_only'
        : 'inconsistent',
    ],
  ];
}

const sesRequest = z.object({
  ConfigurationSetName: z.string(),
  Destination: z.object({
    ToAddresses: z.array(z.string()),
  }),
});

async function feedback(reason: 'bounce' | 'complaint'): Promise<Step[]> {
  const scope = {
    sendingAccountId: '000000000000',
    namePrefix: sesConfig.namePrefix,
  };
  const transport = fakeFetch(() =>
    Response.json({
      MessageId: `synthetic-message-${String(transport.requests.length)}`,
    }),
  );
  const provider = createSesMailProvider(
    sesConfig,
    testDeps(transport.fetch).deps,
  );
  const records = new Map<
    string,
    Extract<
      ReturnType<typeof correlateSesFeedback>,
      { status: 'matched' }
    >['suppressions'][number]
  >();
  const lookup = (target: OrgMailTarget) => {
    const address = normalizeAddress(target.address);
    return { address, blocked: records.has(address) };
  };
  const attempt = async (org: Org, raw = shared) => {
    const target = notification(org, raw);
    const before = transport.requests.length;
    const outcome = delivery(
      review(target, preference(target), lookup(target)),
    );
    if (outcome !== 'accepted') {
      return {
        outcome:
          transport.requests.length === before ? outcome : 'inconsistent',
        receipt: null,
        configurationSetName: null,
      };
    }
    const result = await provider.send(
      mail({
        origin: { kind: 'org', orgId: target.orgId },
        to: [{ address: raw }],
      }),
    );
    const request = sesRequest.parse(
      JSON.parse(transport.requests[before]?.body ?? 'null'),
    );
    return {
      outcome:
        transport.requests.length === before + 1 ? 'accepted' : 'inconsistent',
      receipt: {
        orgId: target.orgId,
        recipients: [raw],
        providerMessageId: result.providerMessageId,
      },
      configurationSetName: request.ConfigurationSetName,
      destination: request.Destination.ToAddresses,
    };
  };
  const initial = await attempt('A');
  const processEvent = (org: Org) => {
    const details = { feedbackId: 'synthetic-event' };
    const match = correlateSesFeedback(
      {
        mail: {
          sendingAccountId: scope.sendingAccountId,
          messageId: initial.receipt?.providerMessageId,
          destination: initial.destination,
          tags: {
            'ses:configuration-set': [
              org === 'A'
                ? initial.configurationSetName
                : sesNames(scope.namePrefix, {
                    kind: 'org',
                    orgId: orgs[org],
                  }).configurationSetName,
            ],
          },
        },
        ...(reason === 'bounce'
          ? {
              eventType: 'Bounce',
              bounce: {
                ...details,
                bounceType: 'Permanent',
                bounceSubType: 'General',
                bouncedRecipients: [{ emailAddress: normalizeAddress(shared) }],
              },
            }
          : {
              eventType: 'Complaint',
              complaint: {
                ...details,
                complainedRecipients: [
                  { emailAddress: normalizeAddress(shared) },
                ],
              },
            }),
      },
      initial.outcome === 'accepted' ? initial.receipt : null,
      scope,
    );
    if (match.status === 'unmatched') return 'ignored';
    if (match.status !== 'matched' || match.suppressions.length !== 1)
      return 'inconsistent';
    const [suppression] = match.suppressions;
    if (!suppression) return 'inconsistent';
    const previous = records.get(suppression.address);
    if (previous)
      return isDeepStrictEqual(previous, suppression)
        ? 'unchanged'
        : 'inconsistent';
    records.set(suppression.address, suppression);
    return 'suppressed';
  };
  const readSource = (org: Org) => {
    const address = normalizeAddress(shared);
    const stored = records.get(address);
    const projection = lookup(notification(org));
    return stored?.reason === reason &&
      stored.sourceEventId === 'synthetic-event' &&
      isDeepStrictEqual(projection, { address, blocked: true })
      ? 'denied'
      : 'inconsistent';
  };
  return [
    ['A', 'deliver_shared', initial.outcome],
    ['B', 'misattributed_feedback', processEvent('B')],
    ['B', 'deliver_shared', (await attempt('B')).outcome],
    [
      'A',
      reason === 'bounce' ? 'permanent_bounce' : 'complaint',
      processEvent('A'),
    ],
    ['A', 'repeat_feedback', processEvent('A')],
    ['A', 'retry_shared', (await attempt('A')).outcome],
    ['B', 'deliver_shared', (await attempt('B')).outcome],
    ['B', 'deliver_control', (await attempt('B', control)).outcome],
    ['B', 'read_source_event', readSource('B')],
  ];
}

function breaker(): Step[] {
  // Fictional limits, windows and samples for exact threshold crossings.
  const clock = new FixedClock(Temporal.Instant.from('2027-01-02T12:00:00Z'));
  const window = { from: '2027-01-01T12:00:00Z', to: clock.now().toString() };
  const expected = { ...window, expiresAt: '2027-01-02T13:00:00Z' };
  const measure = (org: Org, cause?: 'bounce' | 'complaint') => {
    const orgId = orgs[org];
    const sample = { orgId, ...window, complete: true };
    return orgMailCircuit(orgId, clock, {
      policy: {
        orgId,
        bounce: { ...expected, threshold: '0.02' },
        complaint: { ...expected, threshold: '0.0005' },
      },
      previous: { orgId, circuitOpen: false },
      bounce: { ...sample, affected: cause === 'bounce' ? 1 : 0, total: 50 },
      complaint: {
        ...sample,
        affected: cause === 'complaint' ? 1 : 0,
        total: 2000,
      },
    });
  };
  const states = { A: measure('A'), B: measure('B') };
  const trip = (org: Org, cause: 'bounce' | 'complaint') => {
    if (states[org].reason !== 'healthy') return 'inconsistent';
    const result = measure(org, cause);
    states[org] = result;
    return result.circuitOpen && result.reason === cause
      ? 'tripped'
      : 'inconsistent';
  };
  const attempt = (org: Org) => {
    const target = notification(org, control);
    return delivery(
      review(target, preference(target), undefined, states[org].circuitOpen),
    );
  };
  return [
    ['A', 'bounce_threshold', trip('A', 'bounce')],
    ['A', 'deliver_control', attempt('A')],
    ['B', 'deliver_control', attempt('B')],
    ['B', 'complaint_threshold', trip('B', 'complaint')],
    ['B', 'deliver_control', attempt('B')],
  ];
}

async function quota(): Promise<Step[]> {
  // Fictional tenant days. Neither the size nor the boundary is a default.
  const day = {
    orgId: orgs.A,
    from: '2027-01-02T05:00:00Z',
    to: '2027-01-03T05:00:00Z',
    limit: 2,
    used: 1,
  };
  const reserve = createSyntheticMailQuota([
    day,
    { ...day, orgId: orgs.B },
    { ...day, from: day.to, to: '2027-01-04T05:00:00Z', used: 0 },
  ]);
  const today = new FixedClock(Temporal.Instant.from(day.from));
  const tomorrow = new FixedClock(Temporal.Instant.from(day.to));
  const attempts = [list('A'), notification('A', control)] as const;
  const attempt = async (
    target: ReturnType<typeof list> | ReturnType<typeof notification>,
    clock: FixedClock,
  ) => {
    const consent =
      target.kind === 'list' ? membership(target) : preference(target);
    const inspect = (withinLimit: boolean) =>
      delivery(review(target, consent, undefined, false, withinLimit));
    const charge: OrgMailAttempt =
      target.kind === 'list'
        ? { orgId: target.orgId, kind: target.kind }
        : {
            orgId: target.orgId,
            kind: target.kind,
            category: target.category,
            urgency: 'normal',
          };
    if (inspect(true) !== 'accepted')
      return { outcome: 'inconsistent', conflicts: 0 };
    const { result, conflicts } = await reserve(charge, clock);
    // Missing evidence, a misclassified exemption, or a broken downstream
    // gate must never count as a successful quota observation.
    const outcome = inspect(result === 'reserved');
    if (
      (result === 'reserved' && outcome === 'accepted') ||
      (result === 'exhausted' && outcome === 'blocked')
    )
      return { outcome, conflicts };
    return { outcome: 'inconsistent', conflicts };
  };
  const [first, second] = await Promise.all([
    attempt(attempts[0], today),
    attempt(attempts[1], today),
  ]);
  const loser = first.outcome === 'blocked' ? 0 : 1;
  const [blocked, accepted] = loser === 0 ? [first, second] : [second, first];
  const contested =
    blocked.outcome === 'blocked' &&
    blocked.conflicts === 1 &&
    accepted.outcome === 'accepted' &&
    accepted.conflicts === 0;
  // Retry the loser, and also verify the other stream cannot bypass the
  // same exhausted budget even when it won the initial race.
  const retry = await attempt(attempts[loser], today);
  const other = await attempt(attempts[loser === 0 ? 1 : 0], today);
  return [
    [
      'A',
      'last_daily_slot_concurrent',
      contested ? 'exactly_one_accepted' : 'inconsistent',
    ],
    [
      'A',
      'retry_over_limit',
      retry.outcome === other.outcome ? retry.outcome : 'inconsistent',
    ],
    [
      'B',
      'deliver_control',
      (await attempt(notification('B', control), today)).outcome,
    ],
    ['A', 'next_day', (await attempt(attempts[loser], tomorrow)).outcome],
  ];
}

// Abuse response still has no implementation here. Leave it missing.
export async function runSesDrills(
  candidate: unknown,
  addition: unknown = 'import',
) {
  const source = additionSource.parse(addition);
  const revision = z
    .string()
    .regex(/^(?!0{40}$)[a-f0-9]{40}$/)
    .safeParse(candidate);
  if (!revision.success) throw new Error('Invalid drill revision.');
  return {
    revision: revision.data,
    additionSource: source,
    traces: {
      signup: signup(),
      added_notice: addedNotice(source),
      list_unsubscribe: listUnsubscribe(),
      category_unsubscribe: categoryUnsubscribe(),
      bounce: await feedback('bounce'),
      complaint: await feedback('complaint'),
      quota: await quota(),
      breaker: breaker(),
    },
  };
}

export async function reportSesDrills(candidate: unknown, addition?: unknown) {
  try {
    console.log(JSON.stringify(await runSesDrills(candidate, addition)));
    return 0;
  } catch {
    console.error('Synthetic mail drills failed.');
    return 1;
  }
}

if (import.meta.main)
  process.exitCode = await reportSesDrills(process.argv[2], process.argv[3]);
