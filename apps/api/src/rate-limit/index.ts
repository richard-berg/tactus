import { createHmac, hkdfSync } from 'node:crypto';
import { timeContext, type Clock } from '@tactus/clock';
import { consumeRateLimitCommand, runCommand } from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import type { PoolClient } from 'pg';

export interface RateLimitPolicy {
  name: string;
  capacity: number;
  refillPerHour: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(
    policy: RateLimitPolicy,
    subject: string,
    cost?: number,
  ): Promise<RateLimitDecision>;
}

export function rateLimitSecret(authSecret: string): Uint8Array {
  return new Uint8Array(
    hkdfSync('sha256', authSecret, '', 'tactus rate limit', 32),
  );
}

export function createPostgresRateLimiter({
  pool,
  wallClock,
  secret,
  requestId,
}: {
  pool: { connect(): Promise<PoolClient> };
  wallClock: Clock;
  secret: Uint8Array;
  requestId?: string;
}) {
  function consumeWithRefill(
    { name, capacity, refillPerHour }: RateLimitPolicy,
    subject: string,
    cost = 1,
  ) {
    const digest = createHmac('sha256', secret).update(subject).digest('hex');
    return runCommand(
      pool,
      {
        orgId: null,
        actor: { kind: 'anonymous' },
        source: 'self',
        ...timeContext(wallClock, null),
        requestId: requestId ?? uuidv7(wallClock),
      },
      consumeRateLimitCommand,
      { key: name + ':' + digest, capacity, refillPerHour, cost },
    );
  }
  const consume: RateLimiter['consume'] = async (...args) => {
    const { allowed, limit, remaining, retryAfterSeconds } =
      await consumeWithRefill(...args);
    return { allowed, limit, remaining, retryAfterSeconds };
  };
  return { consume, consumeWithRefill };
}
