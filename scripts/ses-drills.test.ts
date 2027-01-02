import { afterEach, expect, test, vi } from 'vitest';
import * as consent from '../packages/domain/src/mail-consent.ts';
import * as circuit from '../packages/domain/src/mail-circuit.ts';
import * as planner from '../packages/notify/src/notifications/plan.ts';
import { reportSesDrills, runSesDrills } from './ses-drills.ts';

const revision = 'a'.repeat(40);

afterEach(() => {
  vi.restoreAllMocks();
});

// Independently verify the wire observations. No reference transcript or
// external SES implementation participates in generating this output.
function feedback(event: 'permanent_bounce' | 'complaint') {
  return [
    ['A', 'deliver_shared', 'accepted'],
    ['B', 'misattributed_feedback', 'ignored'],
    ['B', 'deliver_shared', 'accepted'],
    ['A', event, 'suppressed'],
    ['A', 'repeat_feedback', 'unchanged'],
    ['A', 'retry_shared', 'blocked'],
    ['B', 'deliver_shared', 'blocked'],
    ['B', 'deliver_control', 'accepted'],
    ['B', 'read_source_event', 'denied'],
  ];
}

test('seven fresh synthetic traces match #393 and leave unsupported controls absent', () => {
  const evidence = runSesDrills(revision);
  expect(evidence).toStrictEqual({
    revision,
    traces: {
      signup: [
        ['A', 'public_signup', 'pending'],
        ['A', 'deliver_shared', 'blocked'],
        ['B', 'use_foreign_confirmation', 'denied'],
        ['A', 'deliver_shared', 'blocked'],
        ['A', 'confirm', 'confirmed'],
        ['A', 'deliver_shared', 'accepted'],
      ],
      added_notice: [
        ['A', 'add_member', 'notice_due'],
        ['A', 'deliver_shared', 'blocked'],
        ['A', 'send_notice', 'one_click'],
        ['A', 'repeat_addition', 'unchanged'],
        ['A', 'opt_out_of_notice', 'recorded'],
        ['A', 'deliver_shared', 'blocked'],
        ['B', 'deliver_shared', 'accepted'],
      ],
      list_unsubscribe: [
        ['A', 'required_list', 'one_click'],
        ['A', 'post_unsubscribe', 'recorded'],
        ['A', 'repeat_unsubscribe', 'unchanged'],
        ['A', 'retry_shared', 'blocked'],
        ['A', 'other_list', 'one_click'],
        ['B', 'required_list', 'one_click'],
      ],
      category_unsubscribe: [
        ['A', 'optional_notification', 'one_click'],
        ['A', 'post_unsubscribe', 'recorded'],
        ['A', 'optional_notification', 'inbox_only'],
        ['B', 'optional_notification', 'one_click'],
        ['A', 'mandatory_notification', 'manage_preferences_only'],
      ],
      bounce: feedback('permanent_bounce'),
      complaint: feedback('complaint'),
      breaker: [
        ['A', 'bounce_threshold', 'tripped'],
        ['A', 'deliver_control', 'blocked'],
        ['B', 'deliver_control', 'accepted'],
        ['B', 'complaint_threshold', 'tripped'],
        ['B', 'deliver_control', 'blocked'],
      ],
    },
  });
  expect(runSesDrills(revision)).toStrictEqual(evidence);
  expect(JSON.stringify(evidence)).not.toMatch(/@|synthetic-|01920000|0\.0005/);
});

test('bypassing consent changes the actual observations including a foreign confirmation', () => {
  vi.spyOn(consent, 'orgMailEligibility').mockReturnValue('one_click');
  const { signup, added_notice, list_unsubscribe } =
    runSesDrills(revision).traces;
  expect(added_notice[1]?.[2]).toBe('accepted');
  expect(added_notice[5]?.[2]).toBe('accepted');
  expect(signup[1]).toEqual(['A', 'deliver_shared', 'accepted']);
  expect(signup[2]).toEqual(['B', 'use_foreign_confirmation', 'confirmed']);
  expect(list_unsubscribe[3]).toEqual(['A', 'retry_shared', 'accepted']);
});

test('the current live readiness gate blocks a synthetic notice without manufacturing acceptance', () => {
  const decide = consent.addedMemberNotice;
  vi.spyOn(consent, 'addedMemberNotice').mockImplementation(
    (person, clock, snapshot) => {
      if (!snapshot || typeof snapshot !== 'object')
        throw new Error('Missing fixture');
      return decide(person, clock, {
        ...snapshot,
        readiness: planner.liveMailReadiness(),
      });
    },
  );
  const { added_notice } = runSesDrills(revision).traces;
  expect(added_notice[0]?.[2]).toBe('blocked');
  expect(added_notice[2]?.[2]).toBe('blocked');
  expect(added_notice[3]?.[2]).toBe('inconsistent');
  expect(added_notice[4]?.[2]).toBe('inconsistent');
  expect(added_notice[6]?.[2]).toBe('accepted');
});

test('a notice decision that ignores retries or opt-outs cannot produce a passing trace', () => {
  vi.spyOn(consent, 'addedMemberNotice').mockReturnValue('one_click');
  const { added_notice } = runSesDrills(revision).traces;
  expect(added_notice[3]?.[2]).toBe('inconsistent');
  expect(added_notice[4]?.[2]).toBe('inconsistent');
});

test('failure to create suppression leaves both tenants able to attempt the same address', () => {
  vi.spyOn(consent, 'suppressionFromFeedback').mockReturnValue(null);
  const { bounce, complaint } = runSesDrills(revision).traces;
  for (const trace of [bounce, complaint]) {
    expect(trace[3]?.[2]).toBe('ignored');
    expect(trace[5]?.[2]).toBe('accepted');
    expect(trace[6]?.[2]).toBe('accepted');
    expect(trace[8]?.[2]).toBe('inconsistent');
  }
});

test('the channel planner cannot silently ignore suppression, opt-out or a tripped circuit', () => {
  vi.spyOn(planner, 'channelsFor').mockReturnValue(['email']);
  const { category_unsubscribe, complaint, breaker } =
    runSesDrills(revision).traces;
  expect(category_unsubscribe[2]?.[2]).toBe('inconsistent');
  expect(complaint[5]?.[2]).toBe('inconsistent');
  expect(breaker[1]?.[2]).toBe('inconsistent');
});

test('a breaker stuck closed changes both the transition and the downstream decisions', () => {
  vi.spyOn(circuit, 'orgMailCircuit').mockReturnValue({
    circuitOpen: false,
    reason: 'healthy',
  });
  const { breaker } = runSesDrills(revision).traces;
  expect(breaker.map((step) => step[2])).toEqual([
    'inconsistent',
    'accepted',
    'accepted',
    'inconsistent',
    'accepted',
  ]);
});

test('the CLI emits the same evidence and refuses malformed revisions without printing them', () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  expect(reportSesDrills(revision)).toBe(0);
  expect(output).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify(runSesDrills(revision)),
  );
  expect(errors).not.toHaveBeenCalled();
  for (const value of [
    null,
    undefined,
    '0'.repeat(40),
    revision + 'a',
    'synthetic-private-detail',
  ])
    expect(reportSesDrills(value)).toBe(1);
  vi.spyOn(planner, 'channelsFor').mockImplementation(() => {
    throw new Error('synthetic-private-detail');
  });
  expect(reportSesDrills(revision)).toBe(1);
  expect(output).toHaveBeenCalledOnce();
  vi.spyOn(consent, 'addedMemberNotice').mockImplementation(() => {
    throw new Error('synthetic-private-address@example.test');
  });
  expect(reportSesDrills(revision)).toBe(1);
  expect(output).toHaveBeenCalledOnce();
  expect(errors).toHaveBeenCalledTimes(7);
  for (const call of errors.mock.calls)
    expect(call).toEqual(['Synthetic mail drills failed.']);
});
