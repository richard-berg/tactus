import { expect, test } from 'vitest';
import { correlateSesFeedback } from './ses-feedback.ts';

const orgId = '01920000-0000-7000-8000-000000007f02';
const otherOrgId = '01920000-0000-7000-8000-000000007f03';
const recipient = 'member+list@example.test';
const other = 'control@example.test';
const messageId = 'synthetic-accepted-id';
const feedbackId = 'synthetic-feedback-id';
const configurationSet = `tactus-test-org-${orgId}-tx`;
const scope = { sendingAccountId: '000000000000', namePrefix: 'tactus-test' };
const accepted = {
  orgId,
  providerMessageId: messageId,
  recipients: [recipient],
};

function eventMail(destinations = [recipient]) {
  return {
    sendingAccountId: scope.sendingAccountId,
    messageId,
    destination: destinations,
    tags: { 'ses:configuration-set': [configurationSet] },
    commonHeaders: { subject: 'synthetic-private-header' },
  };
}

function bounce(addresses = [recipient], mail = eventMail()) {
  return {
    eventType: 'Bounce',
    mail,
    bounce: {
      bounceType: 'Permanent',
      bounceSubType: 'General',
      feedbackId,
      bouncedRecipients: addresses.map((emailAddress) => ({
        emailAddress,
        diagnosticCode: 'synthetic-private-diagnostic',
      })),
    },
  };
}

function complaint(addresses = [recipient], mail = eventMail()) {
  return {
    eventType: 'Complaint',
    mail,
    complaint: {
      feedbackId,
      complainedRecipients: addresses.map((emailAddress) => ({ emailAddress })),
    },
  };
}

test('a hard bounce proposes one suppression per affected mailbox in the accepted envelope', () => {
  const receipt = {
    ...accepted,
    recipients: [recipient, other, 'third@example.test'],
  };
  const event = bounce(
    [other, recipient.toUpperCase(), recipient],
    eventMail(['third@example.test', other, recipient.toUpperCase()]),
  );
  const result = correlateSesFeedback(event, receipt, scope);
  expect(result).toStrictEqual({
    status: 'matched',
    suppressions: [other, recipient].map((address) => ({
      address,
      reason: 'bounce',
      sourceEventId: feedbackId,
    })),
  });
  expect(correlateSesFeedback(event, receipt, scope)).toStrictEqual(result);
});

test('a single-recipient complaint correlates using the SES message ID and configuration set', () => {
  const event = complaint([recipient.toUpperCase()]);
  expect(correlateSesFeedback(event, accepted, scope)).toStrictEqual({
    status: 'matched',
    suppressions: [
      { address: recipient, reason: 'complaint', sourceEventId: feedbackId },
    ],
  });
});

test('rejects foreign account, tenant, environment, message ID and recipient evidence', () => {
  const event = bounce();
  const wrongMails = [
    { ...event.mail, sendingAccountId: '000000000001' },
    { ...event.mail, messageId: 'synthetic-different-message' },
    { ...event.mail, destination: [recipient, other] },
    {
      ...event.mail,
      tags: { 'ses:configuration-set': [`tactus-test-org-${otherOrgId}-tx`] },
    },
    {
      ...event.mail,
      tags: { 'ses:configuration-set': [`tactus-staging-org-${orgId}-tx`] },
    },
    {
      ...event.mail,
      tags: { 'ses:configuration-set': ['tactus-test-platform-tx'] },
    },
  ];
  for (const mail of wrongMails)
    expect(
      correlateSesFeedback({ ...event, mail }, accepted, scope),
    ).toStrictEqual({ status: 'unmatched' });

  expect(
    correlateSesFeedback(event, { ...accepted, orgId: otherOrgId }, scope),
  ).toStrictEqual({ status: 'unmatched' });
  expect(correlateSesFeedback(event, null, scope)).toStrictEqual({
    status: 'unmatched',
  });
  // A foreign recipient must never produce a partial suppression.
  expect(
    correlateSesFeedback(bounce([recipient, other]), accepted, scope),
  ).toStrictEqual({ status: 'unmatched' });
  expect(
    correlateSesFeedback(complaint([other]), accepted, scope),
  ).toStrictEqual({ status: 'unmatched' });
});

test('refuses ambiguous complaints even if SES names a single candidate', () => {
  const receipt = { ...accepted, recipients: [recipient, other] };
  expect(
    correlateSesFeedback(
      complaint([recipient], eventMail([recipient, other])),
      receipt,
      scope,
    ),
  ).toStrictEqual({ status: 'ambiguous' });
});

test('soft bounces, scoped suppression and provider-side notices produce no suppression proposal', () => {
  const event = bounce();
  for (const patch of [
    { bounceType: 'Transient', bounceSubType: 'MailboxFull' },
    { bounceType: 'Undetermined', bounceSubType: 'Undetermined' },
    { bounceSubType: 'OnTenantSuppressionList' },
    { bounceSubType: 'OnAccountSuppressionList' },
    { bounceSubType: 'UnsubscribedRecipient' },
    { bounceSubType: 'Unknown' },
  ]) {
    expect(
      correlateSesFeedback(
        { ...event, bounce: { ...event.bounce, ...patch } },
        accepted,
        scope,
      ),
    ).toStrictEqual({ status: 'ignored' });
  }
  const signal = complaint();
  for (const patch of [
    { complaintSubType: 'OnTenantSuppressionList' },
    { complaintFeedbackType: 'not-spam' },
    { complaintFeedbackType: 'auth-failure' },
  ]) {
    expect(
      correlateSesFeedback(
        { ...signal, complaint: { ...signal.complaint, ...patch } },
        accepted,
        scope,
      ),
    ).toStrictEqual({ status: 'ignored' });
  }
  expect(
    correlateSesFeedback({ eventType: 'DeliveryDelay' }, accepted, scope),
  ).toStrictEqual({ status: 'ignored' });
});

test('malformed events return fixed outcomes without private provider diagnostics', () => {
  const event = bounce();
  for (const payload of [
    null,
    { notificationType: 'Bounce', mail: event.mail, bounce: event.bounce },
    { ...event, mail: { ...event.mail, tags: {} } },
    {
      ...event,
      mail: {
        ...event.mail,
        tags: { 'ses:configuration-set': [configurationSet, 'private'] },
      },
    },
    { ...event, bounce: { ...event.bounce, feedbackId: 'private error text' } },
    { ...event, bounce: { ...event.bounce, bouncedRecipients: [] } },
    bounce(['private malformed address']),
    bounce(Array<string>(51).fill(recipient)),
  ])
    expect(correlateSesFeedback(payload, accepted, scope)).toStrictEqual({
      status: 'invalid',
    });
});
