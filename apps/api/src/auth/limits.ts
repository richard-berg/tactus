import { isIPv4, isIPv6, SocketAddress } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import type { AppEnv } from '../context.ts';
import { problem } from '../problems.ts';
import type { RateLimiter, RateLimitPolicy } from '../rate-limit/index.ts';

const hourly = (name: string, capacity: number): RateLimitPolicy => ({
  name,
  capacity,
  refillPerHour: capacity,
});

export const authLimits = {
  requestEmailCode: {
    address: hourly('request-email-code', 5),
    ip: hourly('request-email-code-ip', 20),
  },
  verifyEmailCode: {
    address: hourly('verify-email-code', 10),
    ip: hourly('verify-email-code-ip', 30),
  },
  startPasskeySignIn: { ip: hourly('start-passkey-sign-in-ip', 30) },
  finishPasskeySignIn: { ip: hourly('finish-passkey-sign-in-ip', 30) },
};

/** IPv4-mapped sockets represent IPv4 clients even on dual-stack servers. */
export function ipSubject(address: string | undefined): string {
  if (!address) return 'unknown';
  if (isIPv4(address)) return address;
  if (!isIPv6(address) || address.includes('%')) return 'unknown';
  const canonical = new SocketAddress({ family: 'ipv6', address }).address;
  if (canonical.startsWith('::ffff:') && isIPv4(canonical.slice(7))) {
    return canonical.slice(7);
  }
  // Expand the omitted run of zeros before selecting the high 64 bits.
  const [head = '', tail] = canonical.split('::');
  const prefix = head ? head.split(':') : [];
  if (tail !== undefined) {
    const suffix = tail ? tail.split(':') : [];
    while (prefix.length + suffix.length < 8) prefix.push('0');
    prefix.push(...suffix);
  }
  return prefix.slice(0, 4).join(':') + '::/64';
}

function clientIp(c: Context<AppEnv>, header?: string) {
  if (header) return ipSubject(c.req.header(header));
  try {
    return ipSubject(getConnInfo(c).remote.address);
  } catch {
    // In-process requests may have no Node socket.
    return 'unknown';
  }
}

export type AuthLimit = (
  c: Context<AppEnv>,
  policy: { ip: RateLimitPolicy; address?: RateLimitPolicy },
  email?: string,
) => ReturnType<typeof limitSignIn>;

export async function limitSignIn(
  c: Context<AppEnv>,
  limiter: RateLimiter,
  header: string | undefined,
  policy: { ip: RateLimitPolicy; address?: RateLimitPolicy },
  email?: string,
) {
  // Charge the IP first to bound bucket creation for arbitrary email inputs.
  const checks: [RateLimitPolicy, string][] = [
    [policy.ip, clientIp(c, header)],
  ];
  if (policy.address) {
    if (!email) throw new Error('missing address for rate limit');
    checks.push([policy.address, email]);
  }
  for (const [rule, subject] of checks) {
    const decision = await limiter.consume(rule, subject);
    if (decision.allowed) continue;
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
  return undefined;
}
