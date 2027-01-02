import { Temporal, type Clock } from '@tactus/clock';
import { z } from 'zod';
import { scaled } from './decimal.ts';
import { IsoInstant } from './structure.ts';

const id = z.uuid().toLowerCase();
const instant = IsoInstant.transform((value) => Temporal.Instant.from(value));
const interval = { from: instant, to: instant };

// Fractions, not percentages. Keep scaled inputs safe integers, then widen
// before multiplying. Even valid sample counts can overflow a Number product.
const scale = 10 ** 15;
function rule(accountCeiling: string) {
  return z.strictObject({
    ...interval,
    expiresAt: instant,
    threshold: z
      .string()
      .regex(/^0\.\d{1,15}$/)
      .transform((value) => scaled(value, scale))
      .pipe(z.int().positive().lt(scaled(accountCeiling, scale))),
  });
}

const measurement = z.strictObject({
  orgId: id,
  ...interval,
  complete: z.literal(true),
  affected: z.int().nonnegative(),
  total: z.int().positive(),
});

const review = z.strictObject({
  policy: z.strictObject({
    orgId: id,
    // ADR-012 account ceilings only. Operators must select lower limits
    // with a sufficient safety margin and supply each expected window.
    bounce: rule('0.05'),
    complaint: rule('0.001'),
  }),
  previous: z.strictObject({ orgId: id, circuitOpen: z.boolean() }),
  bounce: measurement,
  complaint: measurement,
});

export type OrgMailCircuitReview = z.input<typeof review>;

function atLimit(
  orgId: string,
  now: Temporal.Instant,
  expected: z.output<typeof review>['policy']['bounce'],
  sample: z.output<typeof measurement>,
): boolean | null {
  if (
    sample.orgId !== orgId ||
    sample.affected > sample.total ||
    !sample.from.equals(expected.from) ||
    !sample.to.equals(expected.to) ||
    Temporal.Instant.compare(sample.from, sample.to) >= 0 ||
    Temporal.Instant.compare(sample.to, now) > 0 ||
    Temporal.Instant.compare(now, expected.expiresAt) >= 0
  )
    return null;

  return (
    BigInt(sample.affected) * BigInt(scale) >=
    BigInt(sample.total) * BigInt(expected.threshold)
  );
}

/**
 * Offline restriction for orgMailEligibility. Supply independently trusted
 * operator policy, persisted tenant state and complete, deduplicated counts
 * for each [from, to) window. No caller-supplied reset is accepted here.
 * Recovery means the readings improved, never that the circuit may close.
 */
export function orgMailCircuit(
  orgId: string,
  wallClock: Clock,
  snapshot: unknown,
) {
  const tenant = id.safeParse(orgId);
  const current = review.safeParse(snapshot);
  const unavailable = { circuitOpen: true, reason: 'unverified' } as const;
  if (!tenant.success || !current.success) return unavailable;
  const { policy, previous, bounce, complaint } = current.data;
  if (policy.orgId !== tenant.data || previous.orgId !== tenant.data)
    return unavailable;
  const now = wallClock.now();
  const bounced = atLimit(tenant.data, now, policy.bounce, bounce);
  const complained = atLimit(tenant.data, now, policy.complaint, complaint);
  if (bounced === null || complained === null) return unavailable;
  if (bounced && complained)
    return { circuitOpen: true, reason: 'both' } as const;
  if (bounced) return { circuitOpen: true, reason: 'bounce' } as const;
  if (complained) return { circuitOpen: true, reason: 'complaint' } as const;
  if (previous.circuitOpen)
    return { circuitOpen: true, reason: 'recovered' } as const;
  return { circuitOpen: false, reason: 'healthy' } as const;
}
