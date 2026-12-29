import { AppError } from '@tactus/observability';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { ORG_A } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import { NotificationContentError } from './mail.ts';
import { buildOutboundMail } from './plan.ts';

const sender = {
  from: { address: 'notify@org-a.example.org', name: 'Synthetic Org A' },
  replyTo: [{ address: 'operator@example.org' }],
};
const input = {
  orgId: ORG_A,
  category: 'reminders',
  to: { address: 'member@example.org' },
  sender,
  rendered: { subject: 'Reminder', text: 'Details', html: '<p>Details</p>' },
} satisfies Parameters<typeof buildOutboundMail>[0];

test('invariant 10: planning rejects extra address fields without exposing them in errors', () => {
  const privateNote = canary('private-note');
  const source = { ...input.to, privateNote };
  for (const patch of [
    { to: source },
    { sender: { ...sender, from: source } },
    { sender: { ...sender, replyTo: [source] } },
  ]) {
    let error: unknown;
    try {
      buildOutboundMail({ ...input, ...patch });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ message: 'Invalid notification plan' });
    expectNoCanaries(error, [privateNote]);
  }
});

test('planned addresses are validated copies independent of the source objects', () => {
  const mail = buildOutboundMail(input);
  expect(mail.to).toEqual([input.to]);
  expect(mail.from).toEqual(sender.from);
  expect(mail.replyTo).toEqual(sender.replyTo);
  expect(mail.to[0]).not.toBe(input.to);
  expect(mail.from).not.toBe(sender.from);
  expect(mail.replyTo?.[0]).not.toBe(sender.replyTo[0]);
});

test('only content failures produce template issues, even when several fields fail', () => {
  const secret = canary('rendered');
  const rendered = { ...input.rendered, subject: secret + '\n', text: '' };
  for (const to of [input.to, { address: secret }]) {
    let error: unknown;
    try {
      buildOutboundMail({ ...input, rendered, to });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expectNoCanaries(error, [secret]);
    if (to === input.to) {
      expect(error).toBeInstanceOf(NotificationContentError);
      expect(error).toMatchObject({
        issues: [
          { part: 'subject', code: 'syntax', line: 1, column: 1 },
          { part: 'body', code: 'syntax', line: 1, column: 1 },
        ],
      });
    } else {
      expect(error).not.toBeInstanceOf(NotificationContentError);
    }
  }
});

test('the shared mail schema limits the combined UTF-8 bodies to one MiB', () => {
  const rendered = {
    subject: 'Report',
    text: '𝄞'.repeat(131_072),
    html: 'é'.repeat(262_144),
  };
  expect(buildOutboundMail({ ...input, rendered })).toMatchObject(rendered);
  expect(() =>
    buildOutboundMail({
      ...input,
      rendered: { ...rendered, text: rendered.text + 'x' },
    }),
  ).toThrow('Invalid notification plan');
});
