import { timeContext } from '@tactus/clock';
import {
  grantRoleCommand,
  revokeRoleCommand,
  runCommand,
  type CommandContext,
} from '@tactus/commands';
import { encodeInstant, uuidv7 } from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS, AttendancePolicy } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_PRODUCTIONS,
  ORG_B_ENSEMBLES,
  ORG_B_EVENTS,
  ORG_B_PRODUCTIONS,
  POLICY_ENSEMBLE,
  POLICY_PEOPLE,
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
import { AttendanceVersionPreview } from './routes/attendance-policy.ts';
import { AttendancePolicyVersionsPage } from './routes/attendance-policy-versions.ts';

afterEach(() => {
  vi.useRealTimers();
});

const preset = ATTENDANCE_POLICY_PRESETS.cantori;
const policy = `ensembles/${POLICY_ENSEMBLE}/attendance-policy`;
const path = policy + '/versions';
const comparison = (eventId: string) =>
  `events/${eventId}/attendance-policy/version-preview`;
const preview = comparison(POLICY_EVENTS.lateFree.r3);
const expectedScope = {
  ensembleId: POLICY_ENSEMBLE,
  scope: 'production',
  windowDays: null,
};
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
    expect(
      (
        await member(
          preview,
          post({ versionId: VALID_ID, expectedScope }, headers),
        )
      ).status,
    ).toBe(403);
    for (const init of [{}, { headers }, post(preset)])
      expect((await member(path, init)).status).toBe(403);
  },
);

dbTest(
  'recorded alternatives use both rosters at the same instant and have no side effects',
  async ({ freshDb }) => {
    const { admin, versions, db, mail } = await setup(freshDb);
    expect((await admin(path, post(preset))).status).toBe(200);
    const season = { ...preset, scope: 'season' };
    expect(
      (await admin(path, post({ ...season, effectiveAt: future }))).status,
    ).toBe(200);
    const { items } = await versions();
    const versionId = items.find((v) => v.revision === 2)?.id;
    const request = { expectedScope, versionId };
    const prior = await counts(db);
    const read = await admin(preview, post(request, { 'Tactus-As-Of': now }));
    expect(read.status).toBe(200);
    expect(read.headers.get('Tactus-As-Of')).toBe(encodeInstant(SYNTHETIC_NOW));
    const raw: unknown = await read.json();
    const result = AttendanceVersionPreview.parse(raw);
    expect(raw).toEqual(result);
    expect(result.asOf).toBe(now);
    expect(result.currentScope).toEqual({
      scope: 'production',
      windowDays: null,
    });
    expect(result.proposedScope).toEqual({ scope: 'season', windowDays: null });
    // The tenor is only on another production's roster. Four absences reach three steps.
    for (const step of result.steps.slice(0, 3)) {
      expect(step.entered).toContain(POLICY_PEOPLE.tenor1);
      expect(step.entered).not.toContain(POLICY_PEOPLE.alto1);
      expect(step.exited).toEqual([]);
    }
    expect(result.steps).toHaveLength(4);
    expect(result.steps[3]?.entered).toEqual([]);
    expect(result.people.map((person) => person.id)).toContain(
      POLICY_PEOPLE.tenor1,
    );
    expect(result.people.map((person) => person.id)).not.toContain(
      POLICY_PEOPLE.alto1,
    );
    expect(await counts(db)).toEqual(prior);

    expect((await admin(path, post(season))).status).toBe(200);
    const beforeReverse = await counts(db);
    const reverse = await admin(
      preview,
      post({
        expectedScope: { ...expectedScope, scope: 'season' },
        versionId: items.find((v) => v.revision === 1)?.id,
      }),
    );
    expect(reverse.status).toBe(200);
    const narrower = AttendanceVersionPreview.parse(await reverse.json());
    expect(narrower.steps.map((s) => s.exited)).toEqual(
      result.steps.map((s) => s.entered),
    );
    expect(narrower.steps.every((s) => !s.entered.length)).toBe(true);
    expect(await counts(db)).toEqual(beforeReverse);
    // The ensemble returns to production scope. The existing production
    // still follows the season policy until it adopts the new version.
    expect((await admin(path, post(preset))).status).toBe(200);
    const inherited = await admin(
      preview,
      post({
        expectedScope,
        versionId: items.find((v) => v.revision === 1)?.id,
      }),
    );
    expect(inherited.status).toBe(200);
    expect(await inherited.json()).toEqual(narrower);
    const beforeDrafts = await counts(db);
    for (const [operation, draft] of [
      ['threshold-preview', { thresholds: ['2'] }],
      [
        'condition-preview',
        {
          position: 1,
          condition: { kind: 'absencePoints', op: 'gte', n: '2' },
        },
      ],
    ] as const) {
      const url = preview.replace('version-preview', operation);
      // The saved production period is fresh. The effective season period
      // cannot be used to evaluate this draft on the administrator's behalf.
      const fresh = await admin(url, post({ ...draft, expectedScope }));
      expect(fresh.status).toBe(409);
      expect(await fresh.json()).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'policy_period_mismatch',
      });
      // An older editor matches the event but no longer matches the ensemble.
      const stale = await admin(
        url,
        post({
          ...draft,
          expectedScope: { ...expectedScope, scope: 'season' },
        }),
      );
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'policy_scope_changed',
      });
    }
    expect(await counts(db)).toEqual(beforeDrafts);
    expect(mail.sent).toHaveLength(0);
  },
);

dbTest(
  'version comparison honors production grandfathering and refuses hidden, moved and invalid inputs',
  async ({ freshDb }) => {
    const { admin, member, versions, db } = await setup(freshDb);
    expect((await admin(path, post(preset))).status).toBe(200);
    const edit = { ...preset, steps: [] };
    expect((await admin(path, post(edit))).status).toBe(200);
    const versionId = (await versions()).items.find(
      (row) => row.revision === 2,
    )?.id;
    const request = { versionId, expectedScope };
    const other = path.replace(POLICY_ENSEMBLE, ORG_A_ENSEMBLES.chorus);
    expect((await admin(other, post(preset))).status).toBe(200);
    const otherId = AttendancePolicyVersionsPage.parse(
      await (await admin(other)).json(),
    ).items[0]?.id;
    const prior = await counts(db);
    const response = await admin(preview, post(request));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      steps: [
        { current: '2', proposed: null, exited: [POLICY_PEOPLE.alto1] },
        {},
        {},
        {},
      ],
    });
    expect((await member(preview, post(request))).status).toBe(403);
    for (const rejected of [
      await admin(preview, post(request, historical)),
      await admin(preview, post({ ...request, versionId: otherId })),
      await admin(preview, post({ ...request, versionId: VALID_ID })),
      await admin(comparison(ORG_B_EVENTS.winter.concert), post(request)),
      await admin(
        preview,
        post({
          ...request,
          expectedScope: {
            ...expectedScope,
            ensembleId: ORG_A_ENSEMBLES.chorus,
          },
        }),
      ),
    ]) {
      expect(rejected.status).toBe(404);
      expect(await rejected.json()).toMatchObject({
        type: problemTypeUri('not-found'),
      });
    }
    const mismatch = await admin(
      preview,
      post({
        ...request,
        expectedScope: { ...expectedScope, scope: 'season' },
      }),
    );
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      code: 'policy_scope_changed',
    });
    for (const invalid of [
      { versionId },
      { ...request, versionId: 'invalid' },
      { ...request, adoptProductionIds: [] },
    ])
      expect((await admin(preview, post(invalid))).status).toBe(422);
    expect(await counts(db)).toEqual(prior);
  },
);
