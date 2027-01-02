import { expect, test } from 'vitest';
import { Temporal } from '../packages/clock/src/index.ts';
import { databaseAlerts, databaseAlertEvidence } from './database-alerts.ts';

const id = (n: number) =>
  '01920000-0000-7000-8000-' + n.toString().padStart(12, '0');
const unexpected = [
  'db-connect-unexpected-principal',
  'db-login-unexpected-role',
];
const failed = ['db-auth-failed'];
const admin = ['neon-admin-changed'];
const marker = 'SYNTHETIC_PRIVATE';
const start = Temporal.Instant.from('2027-01-02T00:00:00Z');
// Keep synthetic probes outside the 300-second notification window.
const when = (probe: number, seconds = 0) =>
  start
    .add({ minutes: 6 * probe, seconds })
    .toString({ smallestUnit: 'millisecond' });

function fixture(environment: 'staging' | 'production') {
  const offset = environment === 'staging' ? 0 : 10;
  const scope = {
    environment,
    project: id(offset + 1),
    branch: id(offset + 2),
  };
  const binding = {
    ...scope,
    api: id(offset + 3),
    worker: id(offset + 4),
    migrator: id(offset + 5),
  };
  const auth = {
    ...scope,
    actor: binding.api,
    source: 'authentication',
    path: 'direct',
    access: 'workload',
    result: 'success',
    verifiedTls: true,
    role: 'tactus_app',
    privileged: false,
  };
  const change = {
    ...scope,
    actor: id(20),
    source: 'administration',
    result: 'success',
    operation: 'branch',
    subject: null,
  };
  return { binding, auth, change };
}

test.each(['staging', 'production'] as const)(
  '%s permits only independently bound workload and role pairs',
  (environment) => {
    const { binding, auth } = fixture(environment);
    const other = fixture(environment === 'staging' ? 'production' : 'staging');
    for (const actor of [binding.api, binding.worker, binding.migrator]) {
      for (const role of [
        'tactus_app',
        'tactus_worker',
        'tactus_migrator',
        'owner',
        'other',
      ]) {
        const allowed =
          actor === binding.api
            ? role === 'tactus_app'
            : actor === binding.worker
              ? role === 'tactus_app' || role === 'tactus_worker'
              : role === 'tactus_migrator';
        expect(databaseAlerts(binding, { ...auth, actor, role })).toEqual(
          allowed ? [] : [unexpected[1]],
        );
      }
    }
    for (const patch of [
      { environment: other.binding.environment },
      { project: other.binding.project },
      { branch: other.binding.branch },
      { actor: other.binding.api },
      { actor: null },
      { access: 'emergency' },
      { access: 'other' },
      { access: 'bootstrap', role: 'owner' },
      { path: 'pooled' },
      { path: 'unknown' },
      { verifiedTls: false },
    ]) {
      expect(databaseAlerts(binding, { ...auth, ...patch })).toEqual(
        unexpected,
      );
      expect(
        databaseAlerts(binding, { ...auth, ...patch, result: 'failure' }),
      ).toEqual(failed);
    }
    for (const privileged of [true, null])
      expect(databaseAlerts(binding, { ...auth, privileged })).toEqual([
        unexpected[1],
      ]);
    expect(
      databaseAlerts({ ...binding, worker: binding.api }, auth),
    ).toBeNull();
  },
);

test.each(['staging', 'production'] as const)(
  '%s administration and emergency actions always alert, even from a known workload',
  (environment) => {
    const { binding, change } = fixture(environment);
    for (const operation of [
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
    ])
      for (const actor of [binding.api, null, change.actor])
        expect(
          databaseAlerts(binding, { ...change, operation, actor }),
        ).toEqual(admin);
  },
);

function exercise() {
  const { binding, auth, change } = fixture('staging');
  const emergency = { ...auth, actor: id(21), access: 'emergency' };
  const sample = (time: number, event: object, policies: string[]) => ({
    eventId: id(100 + time),
    event,
    occurredAt: when(time),
    collectedAt: when(time, 1),
    receipts: policies.map((policy) => ({ policy, arrivedAt: when(time, 2) })),
  });
  const samples = [
    sample(1, auth, []),
    sample(2, { ...auth, actor: binding.worker }, []),
    sample(3, { ...auth, actor: binding.worker, role: 'tactus_worker' }, []),
    sample(
      4,
      { ...auth, actor: binding.migrator, role: 'tactus_migrator' },
      [],
    ),
    sample(
      5,
      { ...auth, role: 'owner', access: 'bootstrap', privileged: true },
      unexpected,
    ),
    sample(6, { ...auth, path: 'pooled' }, unexpected),
    sample(
      7,
      { ...change, subject: emergency.actor, operation: 'emergency_grant' },
      admin,
    ),
    sample(8, emergency, unexpected),
    sample(
      9,
      { ...change, subject: emergency.actor, operation: 'emergency_revoke' },
      admin,
    ),
    sample(10, { ...emergency, result: 'failure' }, failed),
    sample(11, change, admin),
  ];
  const data = {
    retentionDays: 3,
    monthlyMonitoringMilliUsd: 125,
    restrictedAccessVerified: true,
    redaction: { source: true, collector: true, destination: true },
    samples,
  };
  return { binding, auth, change, data, sample, emergency };
}

test('the private timeline reduces to measured aggregate evidence only, without authorizing rollout', () => {
  const { binding, data } = exercise();
  expect(
    databaseAlertEvidence(binding, {
      ...data,
      samples: data.samples.toReversed(),
    }),
  ).toEqual({
    requiresOperatorReview: true,
    environment: 'staging',
    gaps: [],
    delivered: 10,
    maxSourceLatencyMs: 1000,
    maxAlertLatencyMs: 2000,
    retentionDays: 3,
    monthlyMonitoringMilliUsd: 125,
  });
});

test('missing, foreign, noisy and inconsistent evidence requires investigation', () => {
  const { binding, data, auth, sample, emergency } = exercise();
  const check = (patch: object, gap: string) => {
    expect(
      databaseAlertEvidence(binding, { ...data, ...patch }).gaps,
    ).toContain(gap);
  };
  const extra = (row: object, gap: string) => {
    check({ samples: [...data.samples, row] }, gap);
  };
  extra(sample(1, auth, []), 'duplicate_event');
  extra(sample(15, { ...auth, branch: id(99) }, []), 'foreign_target');
  extra(
    sample(15, { ...auth, actor: null }, unexpected),
    'missing_attribution',
  );
  extra(sample(15, emergency, unexpected), 'emergency_access');
  extra(
    { ...sample(15, auth, []), collectedAt: null },
    'missing_or_invalid_collection',
  );
  extra(sample(15, auth, admin), 'invalid_or_unexpected_receipt');
  extra(
    {
      ...sample(15, { ...auth, result: 'failure' }, failed),
      collectedAt: when(15, 3),
    },
    'invalid_or_unexpected_receipt',
  );
  check(
    {
      samples: data.samples.map((row) =>
        row.occurredAt === when(8)
          ? sample(8, { ...emergency, actor: id(99) }, unexpected)
          : row,
      ),
    },
    'emergency_access',
  );
  check(
    {
      samples: data.samples.map((row) =>
        row.occurredAt === when(8) ? sample(12, emergency, unexpected) : row,
      ),
    },
    'emergency_access',
  );
  extra(sample(15, { ...auth, result: 'failure' }, []), 'missing_receipt');
  check(
    { samples: data.samples.filter((row) => row.occurredAt !== when(10)) },
    'emergency_access',
  );
  check({ samples: [] }, 'ordinary_workload_coverage');
  check({ samples: [] }, 'alert_coverage');
  check({ restrictedAccessVerified: false }, 'access');
  check({ retentionDays: null }, 'retention');
  check({ monthlyMonitoringMilliUsd: null }, 'cost');
  check({ monthlyMonitoringMilliUsd: 0.1 }, 'invalid_evidence');
  for (const key of ['source', 'collector', 'destination'])
    check({ redaction: { ...data.redaction, [key]: false } }, 'redaction');
});

test('malformed events, secret reads and private fields produce no diagnostic payloads', () => {
  const { binding, auth, data, sample } = exercise();
  for (const event of [
    {},
    { ...auth, source: 'AccessSecretVersion' },
    { ...auth, source: null },
    { ...auth, actor: marker },
    { ...auth, connectionString: marker },
    { ...auth, sql: marker },
    { ...auth, failedRow: marker },
    { ...auth, parameters: [marker] },
  ]) {
    expect(databaseAlerts(binding, event)).toBeNull();
    expect(
      databaseAlertEvidence(binding, {
        ...data,
        samples: [sample(20, event, [])],
      }),
    ).toEqual({
      requiresOperatorReview: true,
      gaps: ['invalid_evidence'],
    });
  }
});

test('only successful pooled and bootstrap owner logins and a confirmed branch change prove coverage', () => {
  const { binding, auth, change, data, sample } = exercise();
  const replace = (index: number, event: object, alerts: string[]) =>
    databaseAlertEvidence(binding, {
      ...data,
      samples: data.samples.map((row) =>
        row.occurredAt === when(index) ? sample(index, event, alerts) : row,
      ),
    }).gaps;
  const owner = {
    ...auth,
    role: 'owner',
    access: 'bootstrap',
    privileged: true,
  };
  const pooled = { ...auth, path: 'pooled' };
  expect(replace(5, { ...owner, access: 'other' }, unexpected)).toEqual([
    'owner',
  ]);
  expect(replace(5, { ...owner, result: 'failure' }, failed)).toEqual([
    'owner',
  ]);
  expect(replace(6, { ...pooled, result: 'failure' }, failed)).toEqual([
    'pooled',
  ]);
  expect(replace(11, { ...change, operation: 'project' }, admin)).toEqual([
    'branch_change',
  ]);
  expect(replace(11, { ...change, result: 'failure' }, admin)).toEqual([
    'branch_change',
  ]);
  expect(replace(11, change, [])).toEqual(['branch_change', 'missing_receipt']);
  expect(replace(11, change, failed)).toContain('branch_change');
});
