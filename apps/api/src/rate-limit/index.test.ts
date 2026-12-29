import { createHmac, randomBytes } from 'node:crypto';
import { FixedClock } from '@tactus/clock';
import { dbTest } from '@tactus/test-db';
import { SYNTHETIC_NOW, SYNTHETIC_REQUEST_ID } from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { createPostgresRateLimiter } from './index.ts';

const policy = { name: 'test', capacity: 5, refillPerHour: 5 };
const subject = 'operator@example.test';

dbTest(
  'linear refill uses the wall clock, caps at capacity and never charges a denied cost',
  async ({ freshDb }) => {
    const deps = {
      pool: freshDb.appPool(),
      secret: randomBytes(32),
      clock: new FixedClock(SYNTHETIC_NOW.subtract({ hours: 24 })),
      wallClock: new FixedClock(SYNTHETIC_NOW),
    };
    const consume = (seconds: number, cost = 1) => {
      deps.wallClock = new FixedClock(SYNTHETIC_NOW.add({ seconds }));
      return createPostgresRateLimiter(deps).consume(policy, subject, cost);
    };
    expect(await consume(0, 4)).toEqual({
      allowed: true,
      limit: 5,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    expect(await consume(360, 2)).toEqual({
      allowed: false,
      limit: 5,
      remaining: 1,
      retryAfterSeconds: 360,
    });
    expect(await consume(360)).toMatchObject({ allowed: true, remaining: 0 });
    expect((await consume(719)).retryAfterSeconds).toBe(1);
    expect((await consume(720)).allowed).toBe(true);
    expect((await consume(720)).retryAfterSeconds).toBe(720);
    expect((await consume(14_400)).remaining).toBe(4);
    expect((await consume(14_399, 4)).remaining).toBe(0);
    expect((await consume(14_400)).retryAfterSeconds).toBe(720);
  },
);

dbTest(
  'the next equal charge accounts for stored tokens, clock rollback and fractional refill',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const secret = randomBytes(32);
    const consume = (seconds: number, cost = 1) =>
      createPostgresRateLimiter({
        pool,
        secret,
        wallClock: new FixedClock(SYNTHETIC_NOW.add({ seconds })),
      }).consumeWithRefill(policy, subject, cost);
    expect(await consume(0, 3)).toMatchObject({
      allowed: true,
      remaining: 2,
      retryAfterSeconds: 0,
      nextChargeSeconds: 720,
    });
    expect((await consume(-1)).nextChargeSeconds).toBe(0);
    expect(await consume(-1)).toMatchObject({
      allowed: true,
      retryAfterSeconds: 0,
      nextChargeSeconds: 721,
    });
    expect(await consume(726)).toMatchObject({
      allowed: true,
      retryAfterSeconds: 0,
      nextChargeSeconds: 714,
    });
    expect((await consume(726)).retryAfterSeconds).toBe(714);
  },
);

dbTest(
  'successful debits preserve fractional refill through the exact next token boundary',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const secret = randomBytes(32);
    const consume = (seconds: number, cost = 1) =>
      createPostgresRateLimiter({
        pool,
        secret,
        wallClock: new FixedClock(SYNTHETIC_NOW.add({ seconds })),
      }).consume(policy, subject, cost);
    expect((await consume(0, 4)).allowed).toBe(true);
    expect((await consume(6)).allowed).toBe(true);
    expect((await consume(6)).retryAfterSeconds).toBe(714);
    expect((await consume(719)).retryAfterSeconds).toBe(1);
    expect((await consume(720)).allowed).toBe(true);
  },
);

dbTest(
  'seven tokens per hour retain exact credit after spending at one second',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const secret = randomBytes(32);
    const seven = { name: 'seven', capacity: 8, refillPerHour: 7 };
    const consume = (seconds: number, cost: number) =>
      createPostgresRateLimiter({
        pool,
        secret,
        wallClock: new FixedClock(SYNTHETIC_NOW.add({ seconds })),
      }).consume(seven, subject, cost);
    expect((await consume(0, 7)).remaining).toBe(1);
    expect((await consume(1, 1)).allowed).toBe(true);
    expect((await consume(1, 7)).retryAfterSeconds).toBe(3599);
    expect(await consume(3600, 7)).toMatchObject({
      allowed: true,
      remaining: 0,
    });
    // At the first microsecond with two tokens, the anchor hasn't yet
    // captured all the refill. Count that elapsed time in the response too.
    const instant = SYNTHETIC_NOW.add({ seconds: 4628, microseconds: 571429 });
    const limiter = createPostgresRateLimiter({
      pool,
      secret,
      wallClock: new FixedClock(instant),
    });
    expect(await limiter.consume(seven, subject)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    expect(await limiter.consume(seven, subject)).toMatchObject({
      allowed: true,
      remaining: 0,
    });
    expect(await limiter.consume(seven, subject)).toMatchObject({
      allowed: false,
      remaining: 0,
    });
    expect((await consume(7200, 5)).allowed).toBe(true);
  },
);

dbTest(
  'a wall-clock rollback preserves stored tokens and delays the next refill until after the saved anchor',
  async ({ freshDb }) => {
    const pool = freshDb.appPool({ max: 1 });
    const secret = randomBytes(32);
    const at = (seconds: number) =>
      createPostgresRateLimiter({
        pool,
        secret,
        wallClock: new FixedClock(SYNTHETIC_NOW.add({ seconds })),
      });
    const checkReleased = async () => {
      const { rows } = await pool.query(
        `select nullif(current_setting('tactus.rate_balance', true), '') as balance`,
      );
      expect(rows).toEqual([{ balance: null }]);
    };
    expect((await at(0).consume(policy, subject, 5)).allowed).toBe(true);
    expect(await at(-1).consume(policy, subject)).toEqual({
      allowed: false,
      limit: 5,
      remaining: 0,
      retryAfterSeconds: 721,
    });
    await checkReleased();

    const other = 'stranger@example.test';
    expect((await at(0).consume(policy, other, 3)).remaining).toBe(2);
    expect(await at(-1).consume(policy, other)).toEqual({
      allowed: true,
      limit: 5,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    await checkReleased();
    expect(await at(-1).consume(policy, other, 2)).toMatchObject({
      allowed: false,
      remaining: 1,
      retryAfterSeconds: 721,
    });
    expect((await at(719).consume(policy, other, 2)).retryAfterSeconds).toBe(1);
    expect((await at(720).consume(policy, other, 2)).allowed).toBe(true);
  },
);

dbTest(
  'concurrent requests spend exactly one full bucket',
  async ({ freshDb }) => {
    const limiter = createPostgresRateLimiter({
      pool: freshDb.appPool({ max: 20 }),
      secret: randomBytes(32),
      wallClock: new FixedClock(SYNTHETIC_NOW),
    });
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => limiter.consume(policy, subject)),
    );
    expect(
      outcomes
        .filter((d) => d.allowed)
        .map((d) => d.remaining)
        .sort(),
    ).toEqual([0, 1, 2, 3, 4]);
    expect(
      outcomes
        .filter((d) => !d.allowed)
        .every((d) => d.retryAfterSeconds === 720),
    ).toBe(true);
  },
);

dbTest(
  'keys are pseudonymous in every bucket and audit column, attributed to the anonymous request',
  async ({ freshDb }) => {
    const secret = randomBytes(32);
    const limiter = createPostgresRateLimiter({
      pool: freshDb.appPool(),
      secret,
      wallClock: new FixedClock(SYNTHETIC_NOW),
      requestId: SYNTHETIC_REQUEST_ID,
    });
    const ip = '203.0.113.7';
    for (const value of [subject, ip]) {
      await limiter.consume(policy, value);
      await limiter.consume(policy, value);
    }
    const db = await freshDb.migrator();
    const buckets = (
      await db.query<{ key: string }>('select * from rate_limit_bucket')
    ).rows;
    expect(buckets.map((b) => b.key).sort()).toEqual(
      [subject, ip]
        .map(
          (value) =>
            'test:' + createHmac('sha256', secret).update(value).digest('hex'),
        )
        .sort(),
    );
    const audits = (
      await db.query<{ actor_kind: string; request_id: string }>(
        'select * from global_audit_log',
      )
    ).rows;
    expect(audits).toHaveLength(4);
    for (const row of audits)
      expect(row).toMatchObject({
        actor_kind: 'anonymous',
        request_id: SYNTHETIC_REQUEST_ID,
      });
    for (const value of [subject, ip])
      expect(JSON.stringify([buckets, audits])).not.toContain(value);
  },
);
