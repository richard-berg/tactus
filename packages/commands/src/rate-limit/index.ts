import { encodeInstant, uuidv7 } from '@tactus/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandForbidden } from '../errors.ts';

const units = z.int().positive().max(99_999_999);
export const ConsumeRateLimitInput = z
  .object({
    key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]*:[a-f0-9]{64}$/),
    capacity: units,
    refillPerHour: units,
    cost: units,
  })
  .refine(({ cost, capacity }) => cost <= capacity);
export type ConsumeRateLimitInput = z.infer<typeof ConsumeRateLimitInput>;

export async function consumeRateLimit(
  tx: CommandTx,
  ctx: HandlerContext,
  { key, capacity, refillPerHour, cost }: ConsumeRateLimitInput,
) {
  // Work in integer microseconds of refill, scaled by the hourly rate.
  // One token is 3,600,000,000 units. A storable 0.0001 token is 360,000.
  // Advance the anchor only by whole steps that refill an exact multiple
  // of that storage unit. Keep the rest as elapsed time, unless capped.
  const step = sql`(360000 / gcd(${refillPerHour}::int, 360000))`;
  const delta = sql`(extract(epoch from excluded.updated_at - bucket.updated_at) * 1000000)`;
  const elapsed = sql`greatest(0, ${delta})`;
  const full = sql`${capacity}::numeric * 3600000000`;
  const charge = sql`${cost}::numeric * 3600000000`;
  const perSecond = sql`${refillPerHour}::numeric * 1000000`;
  const now = encodeInstant(ctx.now);

  // Only ON CONFLICT sees the latest row under the lock. PostgreSQL 17
  // cannot RETURNING OLD. Carry the locked balance and the wait until
  // refill resumes in one transaction-local setting. During clock rollback
  // stored tokens are spendable, but the anchor must not move backward.
  const saved = sql`current_setting('tactus.rate_balance')::numeric[]`;
  const balance = sql`(${saved})[1]`;
  const delay = sql`(${saved})[2]`;
  const { rows } = await tx.execute<{
    allowed: boolean;
    remaining: number;
    next_charge: string;
  }>(sql`
    with charged as (
      insert into rate_limit_bucket as bucket (id, key, tokens, updated_at)
      values (${uuidv7(ctx.clock)}, ${key}, ${capacity - cost}, ${now})
      on conflict (key) do update set (tokens, updated_at) = (
        select (${balance} - carry * ${refillPerHour}) / 3600000000 - ${cost},
               greatest(bucket.updated_at, excluded.updated_at) - carry * interval '1 microsecond'
        from (
          select case when ${balance} = ${full} then 0
            else mod(${elapsed}, ${step}) end as carry
        ) as remainder
      )
      where (set_config('tactus.rate_balance', array[
        least(${full}, bucket.tokens * 3600000000 + ${refillPerHour}::numeric * ${elapsed}),
        ${refillPerHour}::numeric * greatest(0, -${delta})
      ]::text, true)::numeric[])[1] >= ${charge}
      returning tokens * 3600000000 as stored,
        ${perSecond} * extract(epoch from ${now}::timestamptz - updated_at) as refill
    ), decision as (
      select count(*) = 1 as allowed,
        coalesce(max(stored + greatest(0, refill)), ${balance}) as available,
        coalesce(max(greatest(0, -refill)), ${delay}) as delay
      from charged
    )
    select allowed, div(greatest(0, available), 3600000000)::int as remaining,
      case when available >= ${charge} then 0
        else div(delay + ${charge} - available + ${perSecond} - 1, ${perSecond}) end::text as next_charge
    from decision
  `);
  const row = rows[0];
  if (!row) throw new Error('Missing rate limit decision');
  // Another limit can still refuse a request after it spends the last token.
  const nextChargeSeconds = Number(row.next_charge);
  return {
    allowed: row.allowed,
    limit: capacity,
    remaining: row.remaining,
    retryAfterSeconds: row.allowed ? 0 : nextChargeSeconds,
    nextChargeSeconds,
  };
}

export const consumeRateLimitCommand = defineCommand({
  type: 'rate_limit.consume',
  scope: 'platform',
  input: ConsumeRateLimitInput,
  authorize: (_tx, ctx) =>
    ctx.actor.kind === 'anonymous'
      ? Promise.resolve()
      : Promise.reject(new CommandForbidden()),
  handler: consumeRateLimit,
  // Anonymous platform bookkeeping has a global audit and no tenant.
  allowNoEvent: true,
});

export const rateLimitCommands = [consumeRateLimitCommand];
