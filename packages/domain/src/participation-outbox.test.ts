import { expect, test, vi } from 'vitest';
import {
  participationQueue,
  replayParticipation,
} from './participation-outbox.ts';

const orgId = '01920000-0000-7000-8000-000000007f01';
const credentialId = '01920000-0000-7000-8000-000000007f02';
const orgPersonId = '01920000-0000-7000-8000-000000007f03';
const eventId = '01920000-0000-7000-8000-000000007f04';
const recordedAt = '2027-01-02T12:00:00Z';
const current = () => ({ orgId, credentialId });
const answer = {
  ...current(),
  idempotencyKey: '01920000-0000-7000-8000-000000007f05',
  type: 'rsvp.record',
  input: {
    orgPersonId,
    eventId,
    recordedAt,
    value: 'yes',
    source: 'self',
    note: 'synthetic-personal',
  },
};
const mark = {
  ...current(),
  idempotencyKey: '01920000-0000-7000-8000-000000007f06',
  type: 'attendance.record',
  input: {
    orgPersonId,
    eventId,
    recordedAt,
    source: 'admin',
    attendanceValueDefId: '01920000-0000-7000-8000-000000007f07',
  },
};

test('restore checks the full partition, command source, clock and key reuse before sending', () => {
  expect(participationQueue([mark, mark])).toEqual([mark]);
  for (const entry of [
    { ...answer, idempotencyKey: mark.idempotencyKey },
    { ...answer, orgId: eventId },
    { ...answer, credentialId: eventId },
    { ...answer, input: { ...answer.input, recordedAt: undefined } },
    { ...answer, input: { ...answer.input, source: 'automation' } },
    { ...mark, input: { ...mark.input, source: 'import' } },
    {
      ...mark,
      input: { ...mark.input, attendanceNote: 'synthetic-sensitive' },
    },
  ])
    expect(() => participationQueue([mark, entry])).toThrow(
      /^Invalid offline participation queue\.$/,
    );
});

test('a lost acknowledgment retries the identical write and surfaces a server conflict by key', async () => {
  const dispatch = vi
    .fn<() => Promise<unknown>>()
    .mockResolvedValueOnce('applied')
    .mockRejectedValueOnce(new Error('synthetic-sensitive'))
    .mockResolvedValueOnce('superseded');
  const first = await replayParticipation([answer, mark], {
    current,
    dispatch,
  });
  expect(first.reason).toBe('retry');
  expect(first.pending).toEqual([mark]);
  const final = await replayParticipation(first.pending, { current, dispatch });
  expect(final).toEqual({
    reason: 'complete',
    pending: [],
    acknowledged: [
      { idempotencyKey: mark.idempotencyKey, outcome: 'superseded' },
    ],
  });
  expect(dispatch).toHaveBeenNthCalledWith(2, mark);
  expect(dispatch).toHaveBeenNthCalledWith(3, mark);
});

test('account switch and server denial stop subsequent writes', async () => {
  const dispatch = vi.fn(() => Promise.resolve('applied'));
  const session = vi.fn().mockReturnValueOnce(current()).mockReturnValue(null);
  expect(
    await replayParticipation([answer, mark], { current: session, dispatch }),
  ).toMatchObject({ reason: 'discard', pending: [], acknowledged: [] });
  expect(dispatch).toHaveBeenCalledTimes(1);
  for (const [reply, reason] of [
    ['denied', 'denied'],
    ['unknown', 'retry'],
  ] as const) {
    const send = vi.fn(() => Promise.resolve(reply));
    expect(
      await replayParticipation([answer, mark], { current, dispatch: send }),
    ).toMatchObject({ reason, pending: [answer, mark] });
    expect(send).toHaveBeenCalledTimes(1);
  }
});

test('sign-out and loss of org access discard pending data even with a late failure', async () => {
  const discard = { reason: 'discard', pending: [], acknowledged: [] };
  const dispatch = vi.fn(() => Promise.resolve('revoked'));
  expect(
    await replayParticipation([answer, mark], {
      current: () => ({ orgId, credentialId: orgPersonId }),
      dispatch,
    }),
  ).toEqual(discard);
  expect(dispatch).not.toHaveBeenCalled();
  expect(
    await replayParticipation([answer, mark], { current, dispatch }),
  ).toEqual(discard);
  expect(dispatch).toHaveBeenCalledTimes(1);
  const session = vi.fn().mockReturnValueOnce(current()).mockReturnValue(null);
  expect(
    await replayParticipation([answer], {
      current: session,
      dispatch: () => Promise.reject(new Error('synthetic offline')),
    }),
  ).toEqual(discard);
});
