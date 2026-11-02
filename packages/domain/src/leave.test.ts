import { describe, expect, test } from 'vitest';
import {
  LEAVE_STATUSES,
  leaveTransition,
  RequestLeaveInput,
  type LeaveStatus,
} from './leave.ts';

const ID = '01920000-0000-7000-8000-000000003001';

describe('leaveTransition() (decision 7)', () => {
  const allowed = new Set([
    'requested→approved',
    'requested→denied',
    'requested→withdrawn',
    'approved→withdrawn',
    'approved→denied',
  ]);
  test.each(
    LEAVE_STATUSES.flatMap((from) =>
      LEAVE_STATUSES.map((to): [LeaveStatus, LeaveStatus] => [from, to]),
    ),
  )('%s → %s', (from, to) => {
    expect(leaveTransition(from, to)).toBe(allowed.has(`${from}→${to}`));
  });
});

describe('RequestLeaveInput', () => {
  test('takes ISO dates and an optional reason', () => {
    expect(
      RequestLeaveInput.safeParse({
        orgPersonId: ID,
        startsOn: '2026-11-09',
        endsOn: '2026-11-16',
        leaveReason: 'Synthetic reason',
      }).success,
    ).toBe(true);
    for (const bad of [
      { orgPersonId: ID, startsOn: '2026-02-30', endsOn: '2026-03-01' },
      {
        orgPersonId: ID,
        startsOn: '2026-11-09T00:00:00Z',
        endsOn: '2026-11-10',
      },
      { orgPersonId: 'x', startsOn: '2026-11-09', endsOn: '2026-11-10' },
    ]) {
      expect(RequestLeaveInput.safeParse(bad).success).toBe(false);
    }
  });

  test('a rejected reason is never quoted', () => {
    const result = RequestLeaveInput.safeParse({
      orgPersonId: ID,
      startsOn: '2026-11-09',
      endsOn: '2026-11-16',
      leaveReason: `secret-${'x'.repeat(2000)}`,
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('secret-');
  });
});
