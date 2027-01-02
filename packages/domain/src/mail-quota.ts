import { Temporal, type Clock } from '@tactus/clock';
import { z } from 'zod';
import { NOTIFICATION_CATEGORIES, URGENCIES } from './notifications.ts';
import { IsoInstant } from './structure.ts';

const orgId = z.uuid().toLowerCase();
const attempt = z.discriminatedUnion('kind', [
  z.strictObject({ orgId, kind: z.literal('list') }),
  z.strictObject({
    orgId,
    kind: z.literal('notification'),
    category: z.enum(NOTIFICATION_CATEGORIES),
    urgency: z.enum(URGENCIES),
  }),
]);
const instant = IsoInstant.transform((value) => Temporal.Instant.from(value));
const day = z.strictObject({
  orgId,
  from: instant,
  to: instant,
  limit: z.int().nonnegative(),
  used: z.int().nonnegative(),
});

export type OrgMailAttempt = z.input<typeof attempt>;
export type OrgMailDay = z.input<typeof day>;

/**
 * Offline ADR-029 probation exercise, one slot per eligible recipient.
 * Supply the trusted classification and all tenant days once per synthetic
 * run. Neither a day boundary nor a quota is inferred. No persistent state,
 * release after an uncertain attempt, or permission to deliver.
 */
export function createSyntheticMailQuota(input: unknown) {
  const parsed = z.array(day).nonempty().safeParse(input);
  const invalid = () => new TypeError('Invalid synthetic mail quota.');
  if (!parsed.success) throw invalid();
  const days = parsed.data.sort(
    (a, b) =>
      a.orgId.localeCompare(b.orgId) ||
      Temporal.Instant.compare(a.from, b.from),
  );
  const counters = days.map(({ orgId, from, to, limit, used }, index) => {
    const prior = days[index - 1];
    if (
      Temporal.Instant.compare(from, to) >= 0 ||
      (prior?.orgId === orgId && Temporal.Instant.compare(from, prior.to) < 0)
    )
      throw invalid();
    const count = new BigInt64Array(
      new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT),
    );
    Atomics.store(count, 0, BigInt(used));
    return { orgId, from, to, limit: BigInt(limit), count };
  });

  return async function reserve(mail: unknown, wallClock: Clock) {
    const request = attempt.safeParse(mail);
    const unavailable = { result: 'unverified', conflicts: 0 } as const;
    if (!request.success) return unavailable;
    const target = request.data;
    // Invariant 36. This exemption applies only to quota, never to any
    // consent, suppression, breaker or authorization requirement.
    if (
      target.kind === 'notification' &&
      (target.category === 'account_security' || target.urgency === 'urgent')
    )
      return { result: 'exempt', conflicts: 0 } as const;

    const current = () => {
      const now = wallClock.now();
      return counters.find(
        (row) =>
          row.orgId === target.orgId &&
          Temporal.Instant.compare(row.from, now) <= 0 &&
          Temporal.Instant.compare(now, row.to) < 0,
      );
    };
    const bucket = current();
    if (!bucket) return unavailable;
    const { count, limit } = bucket;
    let conflicts = 0;
    // Yield between the read and atomic write so concurrent attempts can
    // both observe the last available slot. Count actual failed exchanges.
    let used = await Promise.resolve(Atomics.load(count, 0));
    for (;;) {
      if (current() !== bucket) return unavailable;
      if (used >= limit) return { result: 'exhausted', conflicts } as const;
      const prior = Atomics.compareExchange(count, 0, used, used + 1n);
      if (prior === used) return { result: 'reserved', conflicts } as const;
      conflicts++;
      used = prior;
    }
  };
}
