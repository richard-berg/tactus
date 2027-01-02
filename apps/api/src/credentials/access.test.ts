import { FixedClock } from '@tactus/clock';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { expect, test, vi } from 'vitest';
import { createPostgresRateLimiter } from '../rate-limit/index.ts';
import { admitCredential, projectParticipationWebhook } from './access.ts';

const credentialId = '01920000-0000-7000-8000-000000007f01';
const eventId = '01920000-0000-7000-8000-000000007f02';
const grant = {
  id: credentialId,
  kind: 'pat',
  orgId: ORG_A,
  ownerId: SYNTHETIC_ACTOR,
  ceiling: 'directory',
  scopes: ['attendance:read'],
  expiresAt: null,
  revokedAt: null,
};
const read = {
  area: 'attendance',
  access: 'read',
  target: { kind: 'event', eventId },
  dataClass: 'directory',
} as const;
const hook = {
  orgId: ORG_A,
  credentialId,
  active: true,
  events: ['rsvp.changed', 'attendance.recorded'],
};
const row = {
  id: '01920000-0000-7000-8000-000000007f03',
  orgId: ORG_A,
  type: 'rsvp.changed',
  payload: {
    orgPersonId: SYNTHETIC_ACTOR,
    eventId,
    from: null,
    to: 'yes',
    source: 'self',
    recordedAt: SYNTHETIC_NOW.toString(),
    note: 'synthetic-canary',
  },
  occurredAt: SYNTHETIC_NOW.toString(),
  source: 'self',
  command: 'rsvp.record',
  seq: 1,
  actor: null,
  requestId: null,
  xactId: '12',
};
function fixture() {
  const can = vi.fn(() => Promise.resolve(true));
  return {
    orgId: ORG_A,
    credentialId,
    wallClock: new FixedClock(SYNTHETIC_NOW),
    load: vi.fn<() => Promise<unknown>>().mockResolvedValue(grant),
    permissions: vi.fn(() => Promise.resolve({ can })),
    can,
    limits: {
      credential: { capacity: 1, refillPerHour: 1 },
      org: { capacity: 2, refillPerHour: 1 },
    },
    limiter: {
      consume: vi.fn(() =>
        Promise.resolve({
          allowed: true,
          limit: 1,
          remaining: 0,
          retryAfterSeconds: 0,
        }),
      ),
    },
  };
}

test('the credential only narrows current grants on the affected target', async () => {
  const ctx = fixture();
  expect(await admitCredential(ctx, read)).toEqual({ status: 'allowed' });
  expect(ctx.can).toHaveBeenCalledWith('attendance:read', read.target);
  expect(ctx.permissions).toHaveBeenCalledWith(ORG_A, {
    kind: 'pat',
    ownerId: SYNTHETIC_ACTOR,
  });
  ctx.can.mockResolvedValue(false);
  expect(await admitCredential(ctx, read)).toEqual({ status: 'denied' });
  expect(ctx.limiter.consume).toHaveBeenCalledTimes(2);
});

test('personal profiles also require org-wide admin access on both sides', async () => {
  const ctx = fixture();
  const request = {
    ...read,
    area: 'people',
    target: { kind: 'person', orgPersonId: SYNTHETIC_ACTOR },
    dataClass: 'personal',
  } as const;
  const personal = { ...grant, ceiling: 'personal', scopes: ['people:read'] };
  ctx.load.mockResolvedValue(personal);
  expect(await admitCredential(ctx, request)).toEqual({ status: 'denied' });
  ctx.load.mockResolvedValue({
    ...personal,
    scopes: ['people:read', 'admin:read'],
  });
  ctx.can.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await admitCredential(ctx, request)).toEqual({ status: 'denied' });
  expect(ctx.limiter.consume).not.toHaveBeenCalled();
  expect(await admitCredential(ctx, request)).toEqual({ status: 'allowed' });
  expect(ctx.can).toHaveBeenLastCalledWith('admin:read');
});

test('sensitive access requires both the exact scope and ceiling', async () => {
  const ctx = fixture();
  const request = {
    ...read,
    access: 'read_sensitive',
    dataClass: 'sensitive',
  } as const;
  for (const patch of [
    { ceiling: 'sensitive' },
    { scopes: ['attendance:read_sensitive'] },
    { ceiling: 'sensitive', scopes: ['people:read_sensitive'] },
  ]) {
    ctx.load.mockResolvedValue({ ...grant, ...patch });
    expect(await admitCredential(ctx, request)).toEqual({ status: 'denied' });
  }
  ctx.load.mockResolvedValue({
    ...grant,
    kind: 'service_account',
    ceiling: 'sensitive',
    scopes: ['attendance:read_sensitive'],
  });
  expect(await admitCredential(ctx, request)).toEqual({ status: 'allowed' });
  expect(ctx.can).toHaveBeenCalledWith(
    'attendance:read_sensitive',
    read.target,
  );
});

test('wall-clock expiry, revocation, invalid records and lookup failures deny every retry', async () => {
  const ctx = fixture();
  for (const patch of [
    { orgId: ORG_B },
    { id: eventId },
    { expiresAt: SYNTHETIC_NOW },
    { revokedAt: SYNTHETIC_NOW },
    { scopes: ['attendance:write'] },
    { kind: 'kiosk' },
  ]) {
    ctx.load.mockResolvedValue({ ...grant, ...patch });
    expect(await admitCredential(ctx, read)).toEqual({ status: 'denied' });
  }
  ctx.load.mockRejectedValue(new Error('synthetic-canary'));
  expect(await admitCredential(ctx, read)).toEqual({ status: 'denied' });
  expect(ctx.can).not.toHaveBeenCalled();
});

test('invariant 29: participation webhooks allowlist fields and recheck access on replay', async () => {
  const ctx = fixture();
  const payload = await projectParticipationWebhook(ctx, hook, row);
  expect(payload).toEqual({
    id: row.id,
    orgId: ORG_A,
    type: 'rsvp.changed',
    occurredAt: row.occurredAt,
    actorId: null,
    eventId,
    orgPersonId: SYNTHETIC_ACTOR,
    summary: { answer: 'yes' },
  });
  const mark = await projectParticipationWebhook(ctx, hook, {
    ...row,
    type: 'attendance.recorded',
    payload: {
      ...row.payload,
      source: 'admin',
      to: { category: 'present', attendanceValueDefId: eventId },
      attendanceNote: 'synthetic-canary',
    },
  });
  expect(mark?.summary).toEqual({ category: 'present' });
  expect(JSON.stringify(mark)).not.toContain('synthetic-canary');
  ctx.load.mockResolvedValue({ ...grant, revokedAt: SYNTHETIC_NOW });
  expect(await projectParticipationWebhook(ctx, hook, row)).toBeNull();
});

test('no internal, foreign, disabled, imported or unsubscribed event reaches projection', async () => {
  const ctx = fixture();
  for (const patch of [
    { orgId: ORG_B },
    { type: 'attendance.write_superseded' },
    { source: 'import' },
    { payload: { ...row.payload, source: 'import' } },
  ])
    expect(
      await projectParticipationWebhook(ctx, hook, { ...row, ...patch }),
    ).toBeNull();
  for (const patch of [
    { orgId: ORG_B },
    { credentialId: eventId },
    { active: false },
    { events: [] },
  ])
    expect(
      await projectParticipationWebhook(ctx, { ...hook, ...patch }, row),
    ).toBeNull();
  expect(ctx.load).not.toHaveBeenCalled();
});

dbTest(
  'credential limits precede the combined org bucket and tenants have separate budgets',
  async ({ freshDb }) => {
    const base = fixture();
    const limiter = createPostgresRateLimiter({
      pool: freshDb.appPool(),
      wallClock: base.wallClock,
      secret: new Uint8Array(32),
    });
    const attempt = (id: string, orgId = ORG_A) =>
      admitCredential(
        {
          ...base,
          credentialId: id,
          orgId,
          limiter,
          load: () => Promise.resolve({ ...grant, id, orgId }),
        },
        read,
      );
    expect(await attempt(credentialId)).toEqual({ status: 'allowed' });
    expect(await attempt(credentialId.toUpperCase())).toMatchObject({
      status: 'limited',
      decision: { limit: 1 },
    });
    expect(await attempt(row.id)).toEqual({ status: 'allowed' });
    expect(await attempt(eventId)).toMatchObject({
      status: 'limited',
      decision: { limit: 2 },
    });
    expect(await attempt(credentialId, ORG_B)).toEqual({ status: 'allowed' });
  },
);
