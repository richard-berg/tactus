import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import {
  addedMemberNotice,
  orgMailEligibility,
  suppressionFromFeedback,
} from './mail-consent.ts';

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

const wallClock = new FixedClock(Temporal.Instant.from('2027-01-02T12:00:00Z'));
const addition = {
  ...checks,
  lifecycle: { orgId, status: 'live', wentLiveAt: wallClock.now() },
  readiness: { ready: true, missing: [] },
  replay: null,
  addition: { ...person, source: 'import', prior: 'not_sent', optedOut: false },
};

test.each(['admin', 'import'])(
  'an %s addition needs one notice at go-live, with no list permission from planning',
  (source) => {
    const snapshot = {
      ...addition,
      addition: { ...addition.addition, source },
    };
    const planned = addedMemberNotice(person, wallClock, snapshot);
    expect(planned).toBe('one_click');
    expect(snapshot.addition.prior).toBe('not_sent');
    for (const groupId of [list.groupId, other]) {
      const target = { ...list, groupId };
      const consent = { ...notice, groupId, source };
      expect(
        orgMailEligibility(target, {
          ...checks,
          consent: { ...consent, evidence: 'pending' },
        }),
      ).toBeNull();
      expect(orgMailEligibility(target, { ...checks, consent })).toBe(
        'one_click',
      );
      expect(
        orgMailEligibility(target, {
          ...checks,
          consent: { ...consent, optedOut: true },
        }),
      ).toBeNull();
    }
    const received = { ...snapshot.addition, prior: 'accepted' };
    for (const repeated of [source, 'import', 'admin'])
      expect(
        addedMemberNotice(person, wallClock, {
          ...snapshot,
          addition: { ...received, source: repeated },
        }),
      ).toBe('unchanged');
    for (const prior of ['not_sent', 'accepted'])
      expect(
        addedMemberNotice(person, wallClock, {
          ...snapshot,
          addition: { ...received, prior, optedOut: true },
        }),
      ).toBeNull();
  },
);

test('go-live time, readiness, replay and uncertain delivery all fail closed', () => {
  const { lifecycle } = addition;
  const before = new FixedClock(
    lifecycle.wentLiveAt.subtract({ nanoseconds: 1 }),
  );
  expect(addedMemberNotice(person, before, addition)).toBeNull();
  expect(addedMemberNotice(person, wallClock, addition)).toBe('one_click');
  for (const snapshot of [
    null,
    {},
    { ...addition, lifecycle: null },
    { ...addition, lifecycle: { ...lifecycle, status: 'evaluation' } },
    { ...addition, lifecycle: { ...lifecycle, wentLiveAt: null } },
    { ...addition, replay: undefined },
    { ...addition, replay: { asOf: wallClock.now() } },
    { ...addition, readiness: undefined },
    { ...addition, readiness: { ready: false, missing: [] } },
    { ...addition, readiness: { ready: true, missing: ['unsubscribe'] } },
    { ...addition, readiness: { ready: true } },
    { ...addition, send: true },
    ...[
      { prior: null },
      { prior: undefined },
      { prior: 'queued' },
      { prior: 'uncertain' },
      { optedOut: undefined },
      { source: 'public' },
      { source: 'unknown' },
      { groupId: list.groupId },
    ].map((patch) => ({
      ...addition,
      addition: { ...addition.addition, ...patch },
    })),
  ])
    expect(addedMemberNotice(person, wallClock, snapshot)).toBeNull();
});

test('the notice binds the org and member at a normalized address and retains all mail restrictions', () => {
  const same = {
    ...person,
    orgId: orgId.toUpperCase(),
    address: checks.suppression.address,
  };
  expect(addedMemberNotice(same, wallClock, addition)).toBe('one_click');
  expect(addedMemberNotice(list, wallClock, addition)).toBeNull();
  const otherPerson = { ...person, orgId: other };
  const foreign = {
    ...addition,
    tenant: { ...checks.tenant, orgId: other },
    lifecycle: { ...addition.lifecycle, orgId: other },
    addition: { ...addition.addition, orgId: other },
  };
  expect(addedMemberNotice(otherPerson, wallClock, foreign)).toBe('one_click');
  expect(addedMemberNotice(otherPerson, wallClock, addition)).toBeNull();
  for (const patch of [
    { lifecycle: foreign.lifecycle },
    { addition: foreign.addition },
    { addition: { ...addition.addition, orgPersonId: other } },
    { addition: { ...addition.addition, address: 'member@example.test' } },
    { suppression: undefined },
    { suppression: { ...checks.suppression, blocked: true } },
    { suppression: { ...checks.suppression, address: 'member@example.test' } },
    { tenant: null },
    ...[
      { orgId: other },
      { withinLimit: false },
      { circuitOpen: true },
      { enforcement: 'restricted' },
      { enforcement: 'suspended' },
    ].map((change) => ({ tenant: { ...checks.tenant, ...change } })),
  ])
    expect(
      addedMemberNotice(person, wallClock, { ...addition, ...patch }),
    ).toBeNull();
});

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
