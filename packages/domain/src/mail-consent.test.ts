import { expect, test } from 'vitest';
import { orgMailEligibility, suppressionFromFeedback } from './mail-consent.ts';

const orgId = '01920000-0000-7000-8000-0000000000aa';
const other = '01920000-0000-7000-8000-0000000000bb';
const person = {
  orgId,
  orgPersonId: '01920000-0000-7000-8000-0000000000cc',
  address: 'Member+tag@Example.test',
};
const notification = {
  ...person,
  kind: 'notification',
  category: 'tasks',
} as const;
const list = {
  ...person,
  kind: 'list',
  groupId: '01920000-0000-7000-8000-0000000000dd',
} as const;
const checks = {
  tenant: {
    orgId,
    enforcement: 'active',
    withinLimit: true,
    circuitOpen: false,
  },
  suppression: { address: 'member+tag@example.test', blocked: false },
};
const preference = {
  ...notification,
  mandatoryEmail: false,
  optedOut: false,
  defaultEmail: true,
  emailPreference: null,
};
const notice = {
  ...list,
  required: false,
  source: 'admin',
  evidence: 'notice',
  optedOut: false,
};

test('list consent needs the appropriate notice or confirmation and honors opt-out per list', () => {
  for (const source of ['import', 'admin', 'public']) {
    const current = {
      ...notice,
      source,
      evidence: source === 'public' ? 'double_opt_in' : 'notice',
    };
    const evaluate = (patch: object) =>
      orgMailEligibility(list, {
        ...checks,
        consent: { ...current, ...patch },
      });
    expect(evaluate({})).toBe('one_click');
    expect(evaluate({ required: true })).toBe('one_click');
    for (const patch of [
      { evidence: 'pending' },
      { evidence: source === 'public' ? 'notice' : 'double_opt_in' },
      { optedOut: true },
      { orgId: other },
      { orgPersonId: other },
      { groupId: other },
      { address: 'member@example.test' },
      { required: true, optedOut: true },
    ])
      expect(evaluate(patch)).toBeNull();
  }
  expect(
    orgMailEligibility(list, { ...checks, consent: preference }),
  ).toBeNull();
});

test('personal overrides precede defaults and category opt-outs apply to optional mail only', () => {
  const evaluate = (patch: object) =>
    orgMailEligibility(notification, {
      ...checks,
      consent: { ...preference, ...patch },
    });
  expect(evaluate({})).toBe('one_click');
  expect(evaluate({ defaultEmail: false })).toBeNull();
  expect(evaluate({ defaultEmail: false, emailPreference: true })).toBe(
    'one_click',
  );
  expect(evaluate({ emailPreference: false })).toBeNull();
  expect(evaluate({ optedOut: true, emailPreference: true })).toBeNull();
  expect(evaluate({ mandatoryEmail: true, emailPreference: false })).toBe(
    'manage_preferences',
  );
  const security = { ...notification, category: 'account_security' } as const;
  expect(
    orgMailEligibility(security, {
      ...checks,
      consent: { ...preference, ...security, emailPreference: false },
    }),
  ).toBe('manage_preferences');
  expect(
    orgMailEligibility(notification, { ...checks, consent: notice }),
  ).toBeNull();
  for (const patch of [
    { orgId: other },
    { orgPersonId: other },
    { category: 'account_security' },
    { emailPreference: 'yes' },
    { address: 'member@example.test' },
  ])
    expect(evaluate(patch)).toBeNull();
});

test('missing or foreign evidence, tenant restrictions and global suppression override mandatory and list delivery', () => {
  for (const [target, consent] of [
    [notification, { ...preference, mandatoryEmail: true }],
    [list, notice],
  ] as const) {
    const current = { ...checks, consent };
    for (const snapshot of [
      null,
      {},
      { ...current, suppression: null },
      { ...current, suppression: { ...checks.suppression, blocked: true } },
      {
        ...current,
        suppression: { ...checks.suppression, address: 'member@example.test' },
      },
      ...[
        { orgId: other },
        { enforcement: 'restricted' },
        { enforcement: 'suspended' },
        { withinLimit: false },
        { circuitOpen: true },
        { circuitOpen: undefined },
      ].map((patch) => ({
        ...current,
        tenant: { ...checks.tenant, ...patch },
      })),
    ])
      expect(orgMailEligibility(target, snapshot)).toBeNull();
    expect(orgMailEligibility(target, current)).not.toBeNull();
  }
});

test.each(['bounce', 'complaint'])(
  'a matched %s suppresses the exact address across orgs, without sharing its source',
  (reason) => {
    const sent = {
      orgId,
      address: person.address,
      providerMessageId: 'fixture',
    };
    const feedback = {
      ...sent,
      sourceEventId: 'synthetic-event',
      reason,
      address: checks.suppression.address,
    };
    const stored = suppressionFromFeedback(sent, feedback);
    expect(stored).toEqual({
      address: checks.suppression.address,
      reason,
      sourceEventId: 'synthetic-event',
    });
    expect(suppressionFromFeedback(sent, feedback)).toEqual(stored);
    for (const patch of [
      { orgId: other },
      { address: 'member@example.test' },
      { reason: 'unknown' },
      { providerMessageId: 'another' },
      { sourceEventId: '' },
    ])
      expect(
        suppressionFromFeedback(sent, { ...feedback, ...patch }),
      ).toBeNull();
    for (const id of [orgId, other]) {
      const target = { ...notification, orgId: id };
      expect(
        orgMailEligibility(target, {
          tenant: { ...checks.tenant, orgId: id },
          consent: { ...preference, ...target },
          suppression: {
            address: checks.suppression.address,
            blocked: stored?.address === checks.suppression.address,
          },
        }),
      ).toBeNull();
    }
  },
);
