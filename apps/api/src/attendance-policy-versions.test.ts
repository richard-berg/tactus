import { timeContext } from '@tactus/clock';
import {
  grantRoleCommand,
  revokeRoleCommand,
  runCommand,
  type CommandContext,
} from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS, AttendancePolicy } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_PRODUCTIONS,
  ORG_B_ENSEMBLES,
  ORG_B_PRODUCTIONS,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PRODUCTIONS,
  seedPolicyScenarios,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { setupWithDb, VALID_ID } from './fixtures/app.ts';
import { counts } from './fixtures/counts.ts';
import {
  ADMIN,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { problemTypeUri } from './problems.ts';
import { AttendancePolicyVersionsPage } from './routes/attendance-policy-versions.ts';

afterEach(() => {
  vi.useRealTimers();
});

const preset = ATTENDANCE_POLICY_PRESETS.cantori;
const policy = `ensembles/${POLICY_ENSEMBLE}/attendance-policy`;
const path = policy + '/versions';
const now = SYNTHETIC_NOW.toString();
const future = SYNTHETIC_NOW.add({ microseconds: 1 }).toString();
const historical = {
  'Tactus-As-Of': SYNTHETIC_NOW.subtract({ microseconds: 1 }).toString(),
};

async function setup(freshDb: FreshDb) {
  const db = await seedOrgLogins(freshDb);
  await seedPolicyScenarios(db);
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const { app, mail, pool, clock } = setupWithDb(freshDb);
  const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
  const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
  const versions = async (suffix = '', headers = {}) => {
    const response = await admin(path + suffix, { headers });
    expect(response.status).toBe(200);
    return AttendancePolicyVersionsPage.parse(await response.json());
  };
  return { admin, member, db, pool, clock, mail, versions };
}

function post(body: unknown, headers = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

dbTest(
  'a scheduled edit stays out of the live projection, with read-only version discovery in ID order',
  async ({ freshDb }) => {
    const { admin, versions, db, mail } = await setup(freshDb);
    expect((await versions()).items).toEqual([]);
    const initial = await admin(policy, { ...post(preset), method: 'PUT' });
    expect(initial.status).toBe(200);
    const saved = AttendancePolicy.parse(
      ((await initial.json()) as { policy: unknown }).policy,
    );
    const edit = post({
      ...preset,
      atRiskThreshold: '0004.50',
      effectiveAt: future,
      adoptProductionIds: [POLICY_PRODUCTIONS.marked],
    });
    const response = await admin(path, edit);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ladderId: saved.id,
      changed: true,
    });
    const before = await counts(db);
    expect(await (await admin(path, edit)).json()).toEqual({
      ladderId: saved.id,
      changed: false,
    });
    expect(await (await admin(policy)).json()).toEqual({ policy: saved });
    const first = await versions('?limit=1');
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = await versions(
      '?limit=1&cursor=' + String(first.nextCursor),
    );
    expect(second.nextCursor).toBeNull();
    const both = [...first.items, ...second.items];
    expect(both.map((row) => row.id)).toEqual(both.map((row) => row.id).sort());
    expect(both.toSorted((a, b) => a.revision - b.revision)).toMatchObject([
      {
        revision: 1,
        recordedAt: now,
        effectiveAt: now,
        baseline: false,
        policy: saved,
      },
      {
        revision: 2,
        recordedAt: now,
        effectiveAt: future,
        baseline: false,
        policy: { ...saved, atRiskThreshold: '4.5' },
      },
    ]);
    expect(await versions('', { 'Tactus-As-Of': now })).toEqual({
      items: both,
      asOf: now,
      nextCursor: null,
    });
    expect((await versions('', historical)).items).toEqual([]);
    const other = await admin(
      path.replace(POLICY_ENSEMBLE, ORG_A_ENSEMBLES.chorus),
    );
    expect(await other.json()).toMatchObject({ items: [] });
    expect(await counts(db)).toEqual(before);
    expect(mail.sent).toHaveLength(0);
  },
);

dbTest(
  'only the selected production adopts an immediate edit and configuration never initiates delivery',
  async ({ freshDb }) => {
    const { admin, db, mail } = await setup(freshDb);
    const baseline = await counts(db);
    expect((await admin(path, post(preset))).status).toBe(200);
    const productionId = POLICY_PRODUCTIONS.marked;
    const changed = await admin(
      path,
      post({
        ...preset,
        atRiskThreshold: '4',
        effectiveAt: now,
        adoptProductionIds: [productionId, productionId.toUpperCase()],
      }),
    );
    expect(changed.status).toBe(200);
    for (const [eventId, atRiskThreshold] of [
      [POLICY_EVENTS.marked.r1, '4'],
      [POLICY_EVENTS.atRisk.r4, '3'],
    ] as const) {
      const report = await admin(
        'reports/rehearsal-debrief?eventId=' + eventId,
      );
      expect(report.status).toBe(200);
      expect(await report.json()).toMatchObject({
        production: { atRiskThreshold },
      });
    }
    const events = await asTenant(
      db,
      ORG_A,
      async () =>
        (
          await db.query<{ payload: unknown }>(
            `select e.payload from domain_event e where e.org_id=$1 and e.type='attendance_policy.configured'`,
            [ORG_A],
          )
        ).rows,
    );
    expect(events).toHaveLength(2);
    expect(events.map(({ payload }) => payload)).toContainEqual(
      expect.objectContaining({
        effectiveAt: now,
        adoptedProductionIds: [productionId],
      }),
    );
    // The command runner coalesces the standard audience refresh. No
    // communication or policy action job may be enqueued with it.
    const jobs = await db.query(
      'select task_identifier, key from graphile_worker.jobs',
    );
    expect(jobs.rows).toEqual([
      {
        task_identifier: 'audience.refresh_org',
        key: 'audience.refresh_org:' + ORG_A,
      },
    ]);
    const after = await counts(db);
    expect(after[0]).toMatchObject({
      attendance_policy_version: '2',
      attendance_policy_adoption: '1',
      queued_jobs: '1',
      captured_mail: baseline[0]?.['captured_mail'],
      notification: baseline[0]?.['notification'],
      notification_delivery: baseline[0]?.['notification_delivery'],
    });
    expect(mail.sent).toHaveLength(0);
  },
);

dbTest(
  'invalid scheduling, foreign IDs and attempted historical writes leave both tenants unchanged',
  async ({ freshDb }) => {
    const { admin, member, db } = await setup(freshDb);
    const before = await counts(db);
    for (const init of [{}, post(preset)]) {
      for (const id of [ORG_B_ENSEMBLES.chorus, VALID_ID])
        expect(
          (await admin(path.replace(POLICY_ENSEMBLE, id), init)).status,
        ).toBe(404);
      expect((await member(path, init)).status).toBe(403);
    }
    for (const id of [
      ORG_B_PRODUCTIONS.spring,
      ORG_A_PRODUCTIONS.spring,
      VALID_ID,
    ]) {
      const response = await admin(
        path,
        post({
          ...preset,
          adoptProductionIds: [POLICY_PRODUCTIONS.marked, id],
        }),
      );
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(id);
    }
    for (const patch of [
      { effectiveAt: '2026-10-31T12:34:00.0000001Z' },
      { adoptProductionIds: ['bad'] },
      { ensembleId: ORG_B_ENSEMBLES.chorus },
      { send: true },
    ]) {
      const response = await admin(path, post({ ...preset, ...patch }));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('validation-failed'),
      });
    }
    for (const [patch, code] of [
      [{ effectiveAt: future }, 'initial_policy_must_be_active'],
      [
        { scope: 'season', adoptProductionIds: [POLICY_PRODUCTIONS.marked] },
        'adoption_requires_production_scope',
      ],
    ] as const) {
      const response = await admin(path, post({ ...preset, ...patch }));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code,
      });
    }
    for (const suffix of ['?limit=0', '?cursor=invalid'])
      expect((await admin(path + suffix)).status).toBe(422);
    const write = await admin(path, post(preset, historical));
    expect(write.status).toBe(409);
    expect(await write.json()).toMatchObject({
      type: problemTypeUri('time-travel-read-only'),
    });
    expect(
      (
        await admin(policy, {
          ...post({ ...preset, effectiveAt: now }),
          method: 'PUT',
        })
      ).status,
    ).toBe(422);
    expect(await counts(db)).toEqual(before);
  },
);

dbTest(
  'a previous administrator cannot list or configure versions after wall-clock revocation',
  async ({ freshDb }) => {
    const { member, pool, clock } = await setup(freshDb);
    const operator = (): CommandContext => ({
      ...timeContext(clock, null),
      orgId: ORG_A,
      actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
      requestId: uuidv7(clock),
      source: 'admin',
    });
    const { roleAssignmentId } = await runCommand(
      pool,
      operator(),
      grantRoleCommand,
      {
        orgPersonId: MEMBER_ORG_PERSON,
        role: 'org_admin',
        at: '2026-01-01T00:00:00Z',
      },
    );
    const headers = { 'Tactus-As-Of': '2026-03-01T00:00:00Z' };
    expect((await member(path, { headers })).status).toBe(200);
    await runCommand(pool, operator(), revokeRoleCommand, {
      roleAssignmentId,
      at: '2026-04-01T00:00:00Z',
    });
    for (const init of [{}, { headers }, post(preset)])
      expect((await member(path, init)).status).toBe(403);
  },
);
