import { FixedClock, timeContext } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import type { AppEnv } from '../context.ts';
import { problem, problemTypeUri } from '../problems.ts';
import { createPostgresRateLimiter } from '../rate-limit/index.ts';
import { admitCredential, projectParticipationWebhook } from './access.ts';
import { credentialLimitResponse } from './http.ts';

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
      consumeWithRefill: vi.fn(() =>
        Promise.resolve({
          allowed: true,
          limit: 1,
          remaining: 0,
          retryAfterSeconds: 0,
          nextChargeSeconds: 3600,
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
  expect(ctx.limiter.consumeWithRefill).toHaveBeenCalledTimes(2);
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
  expect(ctx.limiter.consumeWithRefill).not.toHaveBeenCalled();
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
    const base = postgresFixture(freshDb);
    const attempt = (id: string, orgId = ORG_A) =>
      admitCredential(
        {
          ...base,
          credentialId: id,
          orgId,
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

// In-process transport only. The caller supplies the trusted credential context.
function request(ctx: Parameters<typeof admitCredential>[0]) {
  const app = new Hono<AppEnv>();
  app.get('/', async (c) => {
    c.set('ctx', {
      ...timeContext(ctx.wallClock, null),
      actor: { kind: 'anonymous' },
      requestId: SYNTHETIC_REQUEST_ID,
      log: createLogger({ clock: ctx.wallClock, policy: redactionPolicy([]) }),
    });
    const admission = await admitCredential(ctx, read);
    if (admission.status === 'limited')
      return credentialLimitResponse(c, admission);
    if (admission.status === 'denied') return problem(c, 'forbidden');
    return c.body(null, 204);
  });
  return app.request('/');
}

async function expectLimited(
  res: Response,
  policy: 'api.credential' | 'api.org',
  refillPerHour: number,
  wait: number,
) {
  expect(res.status).toBe(429);
  expect(res.headers.get('Content-Type')).toBe('application/problem+json');
  expect(await res.json()).toEqual({
    type: problemTypeUri('rate-limited'),
    status: 429,
    title: 'Too many requests',
    instance: 'urn:uuid:' + SYNTHETIC_REQUEST_ID,
  });
  expect(res.headers.get('RateLimit-Policy')).toBe(
    '"' + policy + '";q=' + String(refillPerHour) + ';w=3600',
  );
  expect(res.headers.get('RateLimit')).toBe(
    '"' + policy + '";a=0;w=' + String(wait),
  );
  expect(res.headers.get('Retry-After')).toBe(String(wait));
}

test('matching capacities do not obscure which policy refused the request', async () => {
  const ctx = fixture();
  ctx.limits.org = ctx.limits.credential;
  const exhausted = {
    allowed: false,
    limit: 1,
    remaining: 0,
    retryAfterSeconds: 3600,
    nextChargeSeconds: 3600,
  };
  ctx.limiter.consumeWithRefill.mockResolvedValueOnce(exhausted);
  await expectLimited(await request(ctx), 'api.credential', 1, 3600);
  expect(ctx.limiter.consumeWithRefill).toHaveBeenCalledTimes(1);
  ctx.limiter.consumeWithRefill
    .mockResolvedValueOnce({
      ...exhausted,
      allowed: true,
      retryAfterSeconds: 0,
    })
    .mockResolvedValueOnce(exhausted);
  await expectLimited(await request(ctx), 'api.org', 1, 3600);
  expect(ctx.limiter.consumeWithRefill).toHaveBeenCalledTimes(3);
});

test('a limiter failure fails closed without quota details or diagnostics', async () => {
  const ctx = fixture();
  ctx.limiter.consumeWithRefill.mockRejectedValue(
    new Error('synthetic-canary'),
  );
  const res = await request(ctx);
  expect(res.status).toBe(403);
  expect(await res.text()).not.toContain('synthetic-canary');
  for (const header of ['RateLimit', 'RateLimit-Policy', 'Retry-After'])
    expect(res.headers.has(header)).toBe(false);
});

function postgresFixture(db: FreshDb) {
  const base = fixture();
  const limiter = createPostgresRateLimiter({
    pool: db.appPool(),
    wallClock: base.wallClock,
    secret: new Uint8Array(32),
  });
  return { ...base, limiter };
}

dbTest(
  'concurrent attempts spend one last credential slot and retry only at the refill boundary',
  async ({ freshDb }) => {
    const ctx = postgresFixture(freshDb);
    ctx.limits.credential = { capacity: 2, refillPerHour: 6 };
    ctx.limits.org = { capacity: 4, refillPerHour: 4 };
    expect((await request(ctx)).status).toBe(204);
    const pair = await Promise.all([request(ctx), request(ctx)]);
    expect(pair.map((res) => res.status).sort()).toEqual([204, 429]);
    for (const res of pair)
      if (res.status === 429)
        await expectLimited(res, 'api.credential', 6, 600);

    const boundary = SYNTHETIC_NOW.add({ minutes: 10 });
    const now = vi.spyOn(ctx.wallClock, 'now');
    now.mockReturnValue(boundary.subtract({ microseconds: 1 }));
    await expectLimited(await request(ctx), 'api.credential', 6, 1);
    now.mockReturnValue(boundary);
    expect((await request(ctx)).status).toBe(204);
  },
);

dbTest(
  'different credentials race for the final org slot without draining another tenant',
  async ({ freshDb }) => {
    const ctx = postgresFixture(freshDb);
    ctx.limits.credential = { capacity: 3, refillPerHour: 6 };
    ctx.limits.org = { capacity: 1, refillPerHour: 2 };
    const attempt = (id: string, orgId = ORG_A) =>
      request({
        ...ctx,
        credentialId: id,
        orgId,
        load: () => Promise.resolve({ ...grant, id, orgId }),
      });
    const pair = await Promise.all([attempt(credentialId), attempt(row.id)]);
    expect(pair.map((res) => res.status).sort()).toEqual([204, 429]);
    for (const res of pair)
      if (res.status === 429) await expectLimited(res, 'api.org', 2, 1800);
    expect((await attempt(credentialId, ORG_B)).status).toBe(204);
    const now = vi.spyOn(ctx.wallClock, 'now');
    now.mockReturnValue(SYNTHETIC_NOW.add({ seconds: 1799 }));
    await expectLimited(await attempt(credentialId), 'api.org', 2, 1);
    now.mockReturnValue(SYNTHETIC_NOW.add({ seconds: 1800 }));
    expect((await attempt(credentialId)).status).toBe(204);
  },
);

dbTest(
  'an org refusal after the last credential debit respects the slower credential refill',
  async ({ freshDb }) => {
    const ctx = postgresFixture(freshDb);
    ctx.limits.org = { capacity: 1, refillPerHour: 4 };
    expect((await request(ctx)).status).toBe(204);
    ctx.credentialId = row.id;
    ctx.load.mockResolvedValue({ ...grant, id: row.id });
    await expectLimited(await request(ctx), 'api.org', 4, 3600);
    const now = vi.spyOn(ctx.wallClock, 'now');
    now.mockReturnValue(SYNTHETIC_NOW.add({ minutes: 15 }));
    await expectLimited(await request(ctx), 'api.credential', 1, 2700);
    now.mockReturnValue(SYNTHETIC_NOW.add({ hours: 1 }));
    expect((await request(ctx)).status).toBe(204);
  },
);

dbTest(
  'webhook replay rechecks scope, owner and revocation before spending recovered quota',
  async ({ freshDb }) => {
    const ctx = postgresFixture(freshDb);
    const service = { ...grant, kind: 'service_account' };
    ctx.load.mockResolvedValue(service);
    const replay = () => projectParticipationWebhook(ctx, hook, row);
    expect(await replay()).toMatchObject({ id: row.id });
    expect(await replay()).toBeNull();
    vi.spyOn(ctx.wallClock, 'now').mockReturnValue(
      SYNTHETIC_NOW.add({ hours: 1 }),
    );
    ctx.load.mockResolvedValueOnce({
      ...service,
      scopes: ['attendance:write'],
    });
    expect(await replay()).toBeNull();
    ctx.can.mockResolvedValueOnce(false);
    expect(await replay()).toBeNull();
    ctx.load.mockResolvedValueOnce({ ...service, revokedAt: SYNTHETIC_NOW });
    expect(await replay()).toBeNull();
    expect(await replay()).toMatchObject({
      id: row.id,
      summary: { answer: 'yes' },
    });
    expect(ctx.can).toHaveBeenLastCalledWith('attendance:read', read.target);
    await expectLimited(await request(ctx), 'api.credential', 1, 3600);
  },
);

dbTest(
  'burst capacity above hourly refill allows the burst and advertises the sustained rate for each bucket',
  async ({ freshDb }) => {
    const ctx = postgresFixture(freshDb);
    ctx.limits.credential = { capacity: 2, refillPerHour: 1 };
    ctx.limits.org = { capacity: 3, refillPerHour: 2 };
    const attempt = (id: string) =>
      request({
        ...ctx,
        credentialId: id,
        load: () => Promise.resolve({ ...grant, id }),
      });
    expect((await attempt(credentialId)).status).toBe(204);
    expect((await attempt(credentialId)).status).toBe(204);
    await expectLimited(await attempt(credentialId), 'api.credential', 1, 3600);
    expect((await attempt(row.id)).status).toBe(204);
    await expectLimited(await attempt(eventId), 'api.org', 2, 1800);
  },
);

for (const { step, charges } of [
  { step: 'owner lookup', charges: [] },
  { step: 'credential refusal', charges: [false] },
  { step: 'credential debit', charges: [true] },
  { step: 'org refusal', charges: [true, false] },
  { step: 'org debit', charges: [true, true] },
]) {
  dbTest(
    'expiry during ' +
      step +
      ' stops all later charges and hides quota details',
    async ({ freshDb }) => {
      const ctx = postgresFixture(freshDb);
      ctx.limits.org = { capacity: 1, refillPerHour: 1 };
      if (step === 'credential refusal')
        expect((await request(ctx)).status).toBe(204);
      if (step === 'org refusal') {
        const other = {
          ...ctx,
          credentialId: row.id,
          load: () => Promise.resolve({ ...grant, id: row.id }),
        };
        expect((await request(other)).status).toBe(204);
      }

      const expiresAt = SYNTHETIC_NOW.add({ seconds: 1 });
      const clock = vi.spyOn(ctx.wallClock, 'now');
      ctx.load.mockResolvedValue({ ...grant, expiresAt });
      if (step === 'owner lookup')
        ctx.can.mockImplementationOnce(() => {
          clock.mockReturnValue(expiresAt);
          return Promise.resolve(true);
        });
      const results: boolean[] = [];
      const res = await request({
        ...ctx,
        limiter: {
          async consumeWithRefill(...args) {
            const result = await ctx.limiter.consumeWithRefill(...args);
            results.push(result.allowed);
            if (results.length === charges.length)
              clock.mockReturnValue(expiresAt);
            return result;
          },
        },
      });
      expect(results).toEqual(charges);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        type: problemTypeUri('forbidden'),
      });
      for (const header of ['RateLimit', 'RateLimit-Policy', 'Retry-After'])
        expect(res.headers.has(header)).toBe(false);
    },
  );
}
