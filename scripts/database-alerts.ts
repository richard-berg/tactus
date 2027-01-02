// #125 offline assessment. Accept only normalized, independently attributed
// observations. No webhook, provider permissions, credentials or mail transport.
import { z } from 'zod';
import { Temporal } from '../packages/clock/src/index.ts';

const id = z.uuid().toLowerCase();
const scope = {
  environment: z.enum(['staging', 'production']),
  project: id,
  branch: id,
};
// Opaque references to a restricted evidence ledger. Never use a role name,
// application_name or a secret access log as proof of workload identity.
const binding = z
  .strictObject({ ...scope, api: id, worker: id, migrator: id })
  .refine(
    ({ api, worker, migrator }) => new Set([api, worker, migrator]).size === 3,
  );

const facts = {
  ...scope,
  actor: id.nullable(),
  result: z.enum(['success', 'failure']),
};
const observation = z.discriminatedUnion('source', [
  z.strictObject({
    ...facts,
    source: z.literal('authentication'),
    path: z.enum(['direct', 'pooled', 'unknown']),
    access: z.enum(['workload', 'bootstrap', 'emergency', 'other']),
    verifiedTls: z.boolean(),
    role: z.enum([
      'tactus_app',
      'tactus_worker',
      'tactus_migrator',
      'owner',
      'other',
    ]),
    privileged: z.boolean().nullable(),
  }),
  z.strictObject({
    ...facts,
    source: z.literal('administration'),
    subject: id.nullable(),
    operation: z.enum([
      'project',
      'branch',
      'restore',
      'role',
      'credential',
      'membership',
      'access_policy',
      'emergency_grant',
      'emergency_revoke',
      'other',
    ]),
  }),
]);
const policy = z.enum([
  'db-connect-unexpected-principal',
  'db-login-unexpected-role',
  'db-auth-failed',
  'neon-admin-changed',
]);
type Policy = z.infer<typeof policy>;

function classify(
  expected: z.infer<typeof binding>,
  event: z.infer<typeof observation>,
): Policy[] {
  // No approved exclusions for backup, maintenance or staging drills.
  if (event.source === 'administration') return ['neon-admin-changed'];
  if (event.result === 'failure') return ['db-auth-failed'];

  const expectedSource =
    event.environment === expected.environment &&
    event.project === expected.project &&
    event.branch === expected.branch &&
    event.path === 'direct' &&
    event.access === 'workload' &&
    event.verifiedTls &&
    (event.actor === expected.api ||
      event.actor === expected.worker ||
      event.actor === expected.migrator);
  const expectedRole =
    event.privileged === false &&
    ((event.role === 'tactus_app' &&
      (event.actor === expected.api || event.actor === expected.worker)) ||
      (event.role === 'tactus_worker' && event.actor === expected.worker) ||
      (event.role === 'tactus_migrator' && event.actor === expected.migrator));
  const alerts: Policy[] = [];
  if (!expectedSource) alerts.push('db-connect-unexpected-principal');
  if (!expectedSource || !expectedRole) alerts.push('db-login-unexpected-role');
  return alerts;
}

/** Null means an audit gap, never an ordinary connection. */
export function databaseAlerts(
  target: unknown,
  sample: unknown,
): Policy[] | null {
  const expected = binding.safeParse(target);
  const event = observation.safeParse(sample);
  return expected.success && event.success
    ? classify(expected.data, event.data)
    : null;
}

const instant = z.iso
  .datetime({ precision: 3 })
  .transform((s) => Temporal.Instant.from(s).epochMilliseconds);
const measurements = z.strictObject({
  retentionDays: z.int().positive().nullable(),
  monthlyMonitoringMilliUsd: z.int().nonnegative().nullable(),
  restrictedAccessVerified: z.boolean(),
  redaction: z.strictObject({
    source: z.boolean(),
    collector: z.boolean(),
    destination: z.boolean(),
  }),
  samples: z.array(
    z.strictObject({
      eventId: id,
      event: observation,
      occurredAt: instant,
      collectedAt: instant.nullable(),
      receipts: z.array(z.strictObject({ policy, arrivedAt: instant })),
    }),
  ),
});

/**
 * Sanitized handoff to #382. Each sample is an isolated probe, outside the
 * rate-limit window. No threshold is inferred from the provider rate limit.
 * This reports observations only and can never sign off a provider.
 */
export function databaseAlertEvidence(target: unknown, input: unknown) {
  const expected = binding.safeParse(target);
  const parsed = measurements.safeParse(input);
  if (!expected.success || !parsed.success)
    return {
      requiresOperatorReview: true,
      gaps: ['invalid_evidence'],
    } as const;

  const data = parsed.data;
  const gaps = new Set<string>();
  const observed = new Set<Policy>();
  const ids = new Set<string>();
  const ordinary = new Set<string>();
  const emergency = new Map<
    string,
    { granted?: number; connected?: number; revoked?: number; denied?: number }
  >();
  let owner = false;
  let pooled = false;
  let branchChange = false;
  let sourceLatencyMs: number | null = null;
  let alertLatencyMs: number | null = null;
  let delivered = 0;
  const { environment, project, branch } = expected.data;
  for (const {
    eventId,
    event,
    occurredAt,
    collectedAt,
    receipts,
  } of data.samples) {
    if (ids.has(eventId)) {
      gaps.add('duplicate_event');
      continue;
    }
    ids.add(eventId);
    if (
      event.environment !== environment ||
      event.project !== project ||
      event.branch !== branch
    ) {
      gaps.add('foreign_target');
      continue;
    }
    if (!event.actor) gaps.add('missing_attribution');
    if (collectedAt === null || collectedAt < occurredAt) {
      gaps.add('missing_or_invalid_collection');
      continue;
    }
    sourceLatencyMs = Math.max(sourceLatencyMs ?? 0, collectedAt - occurredAt);
    const alerts = classify(expected.data, event);
    if (event.source === 'authentication') {
      if (alerts.length === 0)
        ordinary.add(String(event.actor) + '/' + event.role);
    }
    const pending = new Set(alerts);
    for (const { policy, arrivedAt } of receipts) {
      if (arrivedAt < collectedAt || !pending.delete(policy)) {
        gaps.add('invalid_or_unexpected_receipt');
        continue;
      }
      observed.add(policy);
      delivered++;
      alertLatencyMs = Math.max(alertLatencyMs ?? 0, arrivedAt - occurredAt);
    }
    if (pending.size) {
      gaps.add('missing_receipt');
      continue;
    }
    // An attempted operation or a missing alert cannot prove coverage.
    if (event.result === 'success' && event.actor) {
      if (event.source === 'administration') {
        if (event.operation === 'branch') branchChange = true;
      } else if (event.verifiedTls) {
        if (event.path === 'pooled') pooled = true;
        if (
          event.path === 'direct' &&
          event.access === 'bootstrap' &&
          event.role === 'owner'
        )
          owner = true;
      }
    }
    // One isolated emergency exercise per temporary subject. Correlate
    // grants and revocations to the subject, not the approving actor.
    if (event.source === 'administration') {
      if (
        event.operation !== 'emergency_grant' &&
        event.operation !== 'emergency_revoke'
      )
        continue;
      if (!event.subject || event.result !== 'success') {
        gaps.add('emergency_access');
        continue;
      }
      const trace = emergency.get(event.subject) ?? {};
      const key = event.operation === 'emergency_grant' ? 'granted' : 'revoked';
      if (trace[key] !== undefined) gaps.add('emergency_access');
      trace[key] = occurredAt;
      emergency.set(event.subject, trace);
    } else if (event.access === 'emergency' && event.actor) {
      const trace = emergency.get(event.actor) ?? {};
      const key = event.result === 'success' ? 'connected' : 'denied';
      if (trace[key] !== undefined || !event.verifiedTls)
        gaps.add('emergency_access');
      trace[key] = occurredAt;
      emergency.set(event.actor, trace);
    }
  }
  if (
    !emergency.size ||
    [...emergency.values()].some(
      ({ granted, connected, revoked, denied }) =>
        granted === undefined ||
        connected === undefined ||
        revoked === undefined ||
        denied === undefined ||
        !(granted < connected && connected < revoked && revoked < denied),
    )
  )
    gaps.add('emergency_access');
  if (!owner) gaps.add('owner');
  if (!pooled) gaps.add('pooled');
  if (!branchChange) gaps.add('branch_change');
  if (ordinary.size !== 4) gaps.add('ordinary_workload_coverage');
  if (observed.size !== policy.options.length) gaps.add('alert_coverage');
  if (!data.restrictedAccessVerified) gaps.add('access');
  if (!Object.values(data.redaction).every(Boolean)) gaps.add('redaction');
  if (data.retentionDays === null) gaps.add('retention');
  if (data.monthlyMonitoringMilliUsd === null) gaps.add('cost');
  return {
    requiresOperatorReview: true,
    environment,
    delivered,
    maxSourceLatencyMs: sourceLatencyMs,
    maxAlertLatencyMs: alertLatencyMs,
    retentionDays: data.retentionDays,
    monthlyMonitoringMilliUsd: data.monthlyMonitoringMilliUsd,
    gaps: [...gaps].sort(),
  } as const;
}
