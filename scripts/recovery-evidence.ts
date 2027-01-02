// #48. Offline checks over trusted observations. No client, credentials,
// archive data or authorization to provision, lock retention or cut over.
import { z } from 'zod';
import { type Clock, Temporal } from '../packages/clock/src/index.ts';

const instant = z.instanceof(Temporal.Instant);
const compare = (a: Temporal.Instant, b: Temporal.Instant) =>
  Temporal.Instant.compare(a, b);
const environment = z.enum(['staging', 'production']);
const verification = z.enum(['full', 'schema_only', 'failed', 'not_run']);
const root = z.strictObject({
  environment,
  observedAt: instant,
  // This environment’s recovery cost before credits. Other workloads belong in #382.
  monthlyCents: z.int().nonnegative().nullable(),
  retention: z.strictObject({
    locked: z.boolean(),
    seconds: z.int().nonnegative(),
    deleteAtDays: z.int().positive(),
    softDeleteSeconds: z.int().nonnegative(),
    versioning: z.boolean(),
    deleteDenied: z.boolean(),
    overwriteDenied: z.boolean(),
    objects: z
      .array(
        z.strictObject({ createdAt: instant, deletedAt: instant.nullable() }),
      )
      .min(1),
  }),
  nightly: z.array(
    z.strictObject({
      snapshotAt: instant,
      finishedAt: instant,
      result: z.enum(['complete', 'failed', 'incomplete']),
    }),
  ),
  missedAlertVerified: z.boolean(),
  failureAlertVerified: z.boolean(),
});

const retentionSeconds = 35 * 24 * 60 * 60;
const requiredNights = { staging: 7, production: 14 } as const;

/** Evaluate each enabled environment separately against a fresh observation. */
export function assessNightlyRecovery(
  clock: Clock,
  expected: z.infer<typeof environment>,
  requestedAt: Temporal.Instant,
  input: unknown,
) {
  const now = clock.now();
  const parsed = root.safeParse(input);
  if (
    !parsed.success ||
    parsed.data.environment !== expected ||
    compare(parsed.data.observedAt, requestedAt) < 0 ||
    compare(parsed.data.observedAt, now) > 0
  )
    return { status: 'invalid_evidence' } as const;
  const {
    nightly,
    retention,
    monthlyCents,
    observedAt,
    missedAlertVerified,
    failureAlertVerified,
  } = parsed.data;
  const complete = nightly.filter((row) => row.result === 'complete');
  if (
    retention.objects.some(
      ({ createdAt, deletedAt }) =>
        compare(createdAt, observedAt) > 0 ||
        (deletedAt !== null &&
          (compare(deletedAt, createdAt) < 0 ||
            compare(deletedAt, observedAt) > 0)),
    ) ||
    nightly.some(
      (row) =>
        compare(row.snapshotAt, row.finishedAt) > 0 ||
        compare(row.finishedAt, observedAt) > 0,
    )
  )
    return { status: 'invalid_evidence' } as const;
  const latest = complete
    .map((row) => row.snapshotAt)
    .sort(compare)
    .at(-1);
  // Scheduled at 08:00 UTC. The missing-success alert is due at 26 hours,
  // two hours beyond the next scheduled run.
  const today = now
    .toZonedDateTimeISO('UTC')
    .startOfDay()
    .add({ hours: 8 })
    .toInstant();
  const first =
    compare(now, today.add({ hours: 2 })) < 0
      ? today.subtract({ hours: 24 })
      : today;
  let missingNights = 0;
  for (let i = 0; i < requiredNights[expected]; i++) {
    const start = first.subtract({ hours: 24 * i });
    const end = start.add({ hours: 24 });
    if (
      !complete.some(
        (row) =>
          compare(row.snapshotAt, start) >= 0 &&
          compare(row.snapshotAt, end) < 0,
      )
    )
      missingNights++;
  }
  const retentionGap =
    retention.seconds !== retentionSeconds ||
    !retention.locked ||
    retention.deleteAtDays !== 36 ||
    retention.softDeleteSeconds !== 0 ||
    retention.versioning ||
    !retention.overwriteDenied ||
    !retention.deleteDenied ||
    retention.objects.some(({ createdAt, deletedAt }) => {
      const age = createdAt.until(deletedAt ?? observedAt).total('seconds');
      if (!deletedAt) return age >= 36 * 24 * 60 * 60;
      return age < retentionSeconds || age > 36 * 24 * 60 * 60;
    });
  const absent = !complete.some(
    (row) => compare(now, row.finishedAt.add({ hours: 26 })) < 0,
  );
  const failedRuns = nightly.length - complete.length;
  const alertsGap = !missedAlertVerified || !failureAlertVerified;
  return {
    status:
      retentionGap ||
      absent ||
      missingNights ||
      failedRuns ||
      alertsGap ||
      monthlyCents === null
        ? 'gap'
        : 'observed',
    retentionGap,
    missingNights,
    absent,
    failedRuns,
    alertsGap,
    monthlyCents,
    // A surviving database's audit rows cannot reduce this loss estimate.
    snapshotAgeSeconds: latest
      ? Math.ceil(latest.until(now).total('seconds'))
      : null,
  } as const;
}

const target = z.strictObject({
  id: z.uuid().toLowerCase(),
  stagingOnly: z.literal(true),
  isolated: z.literal(true),
  verification,
});
const drill = z.strictObject({
  source: z.uuid().toLowerCase(),
  stagingOnly: z.literal(true),
  dump: target.extend({
    snapshotAt: instant,
    finishedAt: instant,
    startedEmpty: z.boolean(),
    archiveComplete: z.boolean(),
  }),
  cleanedUp: z.boolean(),
  pitr: z.strictObject({
    earlierCommittedAt: instant,
    restoreAt: instant,
    laterCommittedAt: instant,
    observedAt: instant,
    history: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('unavailable'),
        reason: z.enum(['unsupported', 'volume_limit', 'outside_window']),
      }),
      z.strictObject({
        kind: z.literal('available'),
        from: instant,
        through: instant,
      }),
    ]),
    attempt: target
      .extend({ earlierPresent: z.boolean(), laterPresent: z.boolean() })
      .nullable(),
  }),
});

/** Both markers must have committed after this drill began. A skip never passes PITR. */
export function assessRestoreDrill(
  clock: Clock,
  requestedAt: Temporal.Instant,
  input: unknown,
) {
  const now = clock.now();
  const parsed = drill.safeParse(input);
  if (!parsed.success) return { status: 'invalid_evidence' } as const;
  const { source, dump, cleanedUp, pitr } = parsed.data;
  const {
    earlierCommittedAt,
    restoreAt,
    laterCommittedAt,
    observedAt,
    history,
    attempt,
  } = pitr;
  if (
    source === dump.id ||
    attempt?.id === source ||
    attempt?.id === dump.id ||
    compare(dump.snapshotAt, requestedAt) < 0 ||
    compare(dump.finishedAt, dump.snapshotAt) < 0 ||
    compare(dump.finishedAt, now) > 0 ||
    compare(earlierCommittedAt, requestedAt) < 0 ||
    compare(earlierCommittedAt, restoreAt) >= 0 ||
    compare(restoreAt, laterCommittedAt) >= 0 ||
    compare(laterCommittedAt, observedAt) > 0 ||
    compare(observedAt, now) > 0 ||
    (history.kind === 'available' &&
      (compare(history.from, history.through) > 0 ||
        compare(history.through, observedAt) > 0))
  )
    return { status: 'invalid_evidence' } as const;
  const dumpVerified =
    dump.startedEmpty && dump.archiveComplete && dump.verification === 'full';
  const skip =
    history.kind === 'unavailable'
      ? history.reason
      : compare(restoreAt, history.from) < 0 ||
          compare(restoreAt, history.through) > 0
        ? 'outside_window'
        : null;
  const result = attempt
    ? !skip &&
      attempt.verification === 'full' &&
      attempt.earlierPresent &&
      !attempt.laterPresent
      ? 'verified'
      : 'failed'
    : skip
      ? 'skipped'
      : 'failed';
  return {
    status:
      !dumpVerified || !cleanedUp || result === 'failed'
        ? 'failed'
        : result === 'skipped'
          ? 'dump_only'
          : 'verified',
    dumpVerified,
    pitr: result,
    reason: result === 'skipped' ? skip : null,
    cleanupFailed: !cleanedUp,
  } as const;
}
