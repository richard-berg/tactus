import type { Context } from 'hono';
import type { AppEnv } from '../context.ts';
import { problem } from '../problems.ts';
import type {
  RateLimiter,
  RateLimitPolicy,
  RateLimitDecision,
} from './index.ts';

export async function enforceHourlyLimit(
  c: Context<AppEnv>,
  limiter: RateLimiter,
  rule: RateLimitPolicy,
  subject: string,
) {
  const decision = await limiter.consume(rule, subject);
  if (decision.allowed) return undefined;
  return hourlyLimitResponse(c, rule, decision);
}

export function hourlyLimitResponse(
  c: Context<AppEnv>,
  rule: RateLimitPolicy,
  decision: Pick<
    RateLimitDecision,
    'limit' | 'remaining' | 'retryAfterSeconds'
  >,
) {
  const retry = String(decision.retryAfterSeconds);
  const name = '"' + rule.name + '"';
  c.header('Retry-After', retry);
  c.header(
    'RateLimit-Policy',
    name + ';q=' + String(decision.limit) + ';w=3600',
  );
  c.header(
    'RateLimit',
    name + ';a=' + String(decision.remaining) + ';w=' + retry,
  );
  return problem(c, 'rate-limited');
}
