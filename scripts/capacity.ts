// Offline admission model (#384, #387). No provider, billing or deployment clients.
import { z } from 'zod';
import { type Clock, Temporal } from '../packages/clock/src/index.ts';

const instant = z.instanceof(Temporal.Instant);
// Integer thousandths of USD, rounded up by the estimator.
const cost = z.int().min(0).max(1_000_000);
const id = z.uuidv7().lowercase();
const reservation = z.strictObject({
  id,
  run: cost,
  other: cost,
});
const image = z.strictObject({
  release: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .refine((s) => s !== '0'.repeat(40)),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
const pin = reservation.extend({
  kind: z.literal('pin'),
  expiresAt: instant,
  image,
});
const workload = z.discriminatedUnion('kind', [
  pin,
  reservation.extend({ kind: z.enum(['production', 'staging']) }),
  reservation.extend({
    kind: z.literal('essential'),
    project: z.enum(['staging', 'production']),
  }),
  reservation.extend({
    kind: z.enum(['activePreview', 'idlePreview', 'experiment']),
    expiresAt: instant,
  }),
]);
type Workload = z.infer<typeof workload>;
type Pin = z.infer<typeof pin>;
const forecast = z.strictObject({
  asOf: instant,
  validUntil: instant,
  // Already spent or committed, including retained data and control costs.
  fixed: z.strictObject({ productionRun: cost, stagingRun: cost, other: cost }),
  inventory: z.array(workload).max(10_000),
});
const priority = {
  production: 4,
  essential: 4,
  pin: 3,
  staging: 2,
  activePreview: 1,
  idlePreview: 0,
  experiment: 0,
} satisfies Record<Workload['kind'], number>;

function pinTarget({ id, expiresAt, image }: Pin) {
  return {
    environment: 'pin',
    id,
    expiresAt,
    image,
    database: 'pin_' + id.replaceAll('-', ''),
    data: 'synthetic',
    mail: 'capture',
    minInstances: 0,
    workerInstances: 0,
  } as const;
}

function refuse(reason: 'invalid' | 'stale' | 'unverified' | 'budget') {
  return { admitted: false, notifyOperator: true, reason } as const;
}

function sameImage(a: Pin['image'], b: Pin['image']) {
  return a.digest === b.digest && a.release === b.release;
}

/**
 * Re-evaluate a complete pre-credit monthly forecast for each change. The
 * verified image list comes separately from trusted release checks (#45).
 * An existing pin ID requests renewal, with a replacement reservation.
 * Pass null for an expiry and budget check without a new reservation.
 */
export function planCapacity(
  clock: Clock,
  estimate: unknown,
  request: unknown,
  verifiedImages: unknown = [],
) {
  const now = clock.now();
  const parsed = forecast.safeParse(estimate);
  const incoming = workload.nullable().safeParse(request);
  if (!parsed.success || !incoming.success) return refuse('invalid');
  const { asOf, validUntil, fixed, inventory } = parsed.data;
  const month = (instant: Temporal.Instant) =>
    instant.toZonedDateTimeISO('UTC').toPlainDate().toPlainYearMonth();
  if (
    Temporal.Instant.compare(asOf, now) > 0 ||
    Temporal.Instant.compare(now, validUntil) >= 0 ||
    !month(asOf).equals(month(now))
  )
    return refuse('stale');

  const proposed = incoming.data;
  const expired = (job: Workload) =>
    'expiresAt' in job && Temporal.Instant.compare(job.expiresAt, now) <= 0;
  const byId = new Map(inventory.map((job) => [job.id, job]));
  if (byId.size !== inventory.length) return refuse('invalid');
  if (proposed) {
    if (expired(proposed)) return refuse('invalid');
    if (proposed.kind === 'pin') {
      const images = z.array(image).safeParse(verifiedImages);
      if (
        !images.success ||
        !images.data.some((verified) => sameImage(verified, proposed.image))
      )
        return refuse('unverified');
    }

    const prior = byId.get(proposed.id);
    if (
      prior &&
      (prior.kind !== 'pin' ||
        proposed.kind !== 'pin' ||
        expired(prior) ||
        !sameImage(prior.image, proposed.image) ||
        Temporal.Instant.compare(prior.expiresAt, proposed.expiresAt) >= 0 ||
        proposed.run < prior.run ||
        proposed.other < prior.other)
    )
      return refuse('invalid');
    byId.set(proposed.id, proposed);
  }

  let { productionRun, stagingRun, other } = fixed;
  const reclaim: string[] = [];
  const expiredPins: ReturnType<typeof pinTarget>[] = [];
  const candidates: Workload[] = [];
  for (const job of byId.values()) {
    // Suspending or expiring compute never earns back storage or incurred spend.
    other += job.other;
    if (expired(job)) {
      reclaim.push(job.id);
      if (job.kind === 'pin') expiredPins.push(pinTarget(job));
    } else if (
      job.kind === 'production' ||
      (job.kind === 'essential' && job.project === 'production')
    ) {
      productionRun += job.run;
    } else {
      stagingRun += job.run;
      if (
        job.kind !== 'pin' &&
        job.run > 0 &&
        priority[job.kind] < priority[proposed?.kind ?? 'production']
      )
        candidates.push(job);
    }
  }

  // Expiration is independent of admission. Never return speculative
  // suspensions or a new pin when higher priorities cannot fit.
  const overBudget = () =>
    reclaim.length === 0
      ? refuse('budget')
      : { ...refuse('budget'), reclaim, expiredPins };
  if (productionRun > 7000) return overBudget();
  const combined = () => productionRun + stagingRun + other;
  const fits = () => combined() <= 10_000 && stagingRun <= 3000;
  // Stable inventory order breaks ties after priority and compute savings.
  candidates.sort(
    (a, b) => priority[a.kind] - priority[b.kind] || b.run - a.run,
  );
  const suspend: string[] = [];
  for (const job of candidates) {
    if (fits()) break;
    suspend.push(job.id);
    stagingRun -= job.run;
  }
  if (!fits()) return overBudget();
  return {
    admitted: true,
    combined: combined(),
    productionRun,
    stagingRun,
    reclaim,
    expiredPins,
    suspend,
    pin: proposed?.kind === 'pin' ? pinTarget(proposed) : null,
  } as const;
}
