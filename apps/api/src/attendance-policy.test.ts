import { timeContext } from '@tactus/clock';
import { grantRoleCommand, runCommand } from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS, AttendancePolicy } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  ORG_A,
  ORG_A_EVENTS,
  ORG_B_ENSEMBLES,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PRODUCTIONS,
  seedPolicyScenarios,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { setupWithDb, VALID_ID } from './fixtures/app.ts';
import {
  ADMIN,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { problemTypeUri } from './problems.ts';

afterEach(() => {
  vi.useRealTimers();
});

const preset = ATTENDANCE_POLICY_PRESETS.cantori;
const ensembles = 'ensembles';
const events = 'reports/attendance-events';
const path = (id: string) => `ensembles/${id}/attendance-policy`;
const policy = path(POLICY_ENSEMBLE);
const before = {
  'Tactus-As-Of': SYNTHETIC_NOW.subtract({ microseconds: 1 }).toString(),
};

async function setup(freshDb: FreshDb) {
  const db = await seedOrgLogins(freshDb);
  await seedPolicyScenarios(db);
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const pool = freshDb.appPool({ max: 1 });
  const { app, clock } = setupWithDb({ appPool: () => pool });
  return {
    pool,
    clock,
    admin: await orgRequest(app, { personId: ADMIN, orgId: ORG_A }),
    member: await orgRequest(app, { personId: MEMBER, orgId: ORG_A }),
  };
}

function put(body: unknown, headers = {}) {
  return {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

dbTest(
  'an admin configures an ensemble and reads the preset at and after its creation',
  async ({ freshDb }) => {
    const { admin } = await setup(freshDb);
    const picker = await admin(ensembles);
    expect(picker.status).toBe(200);
    const { items } = (await picker.json()) as { items: unknown[] };
    expect(items).toContainEqual({
      id: POLICY_ENSEMBLE,
      name: 'Synthetic Policy Ensemble',
    });
    expect(await (await admin(policy)).json()).toEqual({ policy: null });
    const response = await admin(policy, put(preset));
    expect(response.status).toBe(200);
    const { policy: saved } = (await response.json()) as { policy: unknown };
    expect(AttendancePolicy.parse(saved)).toMatchObject({
      ...preset,
      ensembleId: POLICY_ENSEMBLE,
    });
    expect(await (await admin(policy, { headers: before })).json()).toEqual({
      policy: null,
    });
    const past = await admin(
      policy,
      put({ ...preset, name: 'Changed' }, before),
    );
    expect(past.status).toBe(409);
    expect(await past.json()).toMatchObject({
      type: problemTypeUri('time-travel-read-only'),
    });
    for (const headers of [{}, { 'Tactus-As-Of': SYNTHETIC_NOW.toString() }]) {
      const get = await admin(policy, { headers });
      expect(get.status).toBe(200);
      expect(await get.json()).toEqual({ policy: saved });
    }
    // ADR-024 and #62 use the current definition when evaluating a report,
    // even for an earlier rehearsal. Only the editor checks creation time.
    const debrief =
      'reports/rehearsal-debrief?eventId=' + POLICY_EVENTS.atRisk.r4;
    expect(await (await admin(debrief)).json()).toMatchObject({
      production: { atRiskThreshold: '3' },
    });
    expect(
      await (await admin(debrief, { headers: before })).json(),
    ).toMatchObject({ production: { atRiskThreshold: '3' } });
  },
);

dbTest(
  'policy validation and every domain refusal preserve the existing ladder',
  async ({ freshDb }) => {
    const { admin } = await setup(freshDb);
    const step = preset.steps[0];
    for (const [patch, code] of [
      [{ steps: [preset.steps[1], step] }, 'thresholds_not_increasing'],
      [{ scope: 'rolling_window' }, 'window_days_required'],
      [{ windowDays: 12 }, 'window_days_not_allowed'],
      [{ steps: Array.from({ length: 11 }, () => step) }, 'too_many_steps'],
    ] as const) {
      const response = await admin(policy, put({ ...preset, ...patch }));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code,
        ...(code === 'thresholds_not_increasing' && {
          details: { stepIndex: 1 },
        }),
      });
    }
    for (const patch of [
      { atRiskThreshold: '0' },
      { name: 'Synthetic\u0000policy' },
      { steps: [{ ...step, name: 'Synthetic\u0000step' }] },
      { steps: [{ ...step, guidance: 'Synthetic\u0000guidance' }] },
      { steps: [{ ...step, threshold: 2 }] },
      { ensembleId: ORG_B_ENSEMBLES.chorus },
    ]) {
      const response = await admin(policy, put({ ...preset, ...patch }));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('validation-failed'),
      });
    }
    expect(await (await admin(policy)).json()).toEqual({ policy: null });
  },
);

dbTest(
  'missing and foreign ensembles give identical 404s and refusals never name capabilities',
  async ({ freshDb }) => {
    const { admin, member } = await setup(freshDb);
    for (const init of [{}, put(preset)]) {
      for (const id of [ORG_B_ENSEMBLES.chorus, VALID_ID]) {
        const res = await admin(path(id), init);
        expect(res.status).toBe(404);
        expect(await res.text()).toBe(
          JSON.stringify({
            type: problemTypeUri('not-found'),
            title: 'Not found',
            status: 404,
            instance: 'urn:uuid:' + String(res.headers.get('x-request-id')),
          }),
        );
      }
      const denied = await member(policy, init);
      expect(denied.status).toBe(403);
      expect(await denied.text()).not.toMatch(/admin:write|attendance:read/);
    }
    for (const path of [ensembles, events])
      expect((await member(path)).status).toBe(403);
  },
);

dbTest(
  'picker order follows the report clock and the wall-clock production grant never becomes org access',
  async ({ freshDb }) => {
    const { admin, member, pool, clock } = await setup(freshDb);
    const recent = await admin(events);
    expect(recent.status).toBe(200);
    const { items } = (await recent.json()) as { items: { id: string }[] };
    expect(items[0]?.id).toBe(POLICY_EVENTS.atRisk.r4);
    for (const id of [
      ORG_A_EVENTS.social,
      ORG_A_EVENTS.winter.cancelledRehearsal,
      ORG_A_EVENTS.winter.allDay,
      POLICY_EVENTS.marked.now,
    ])
      expect(items.map((item) => item.id)).not.toContain(id);
    const previous = await admin(events, {
      headers: { 'Tactus-As-Of': '2026-10-09T03:00:00Z' },
    });
    expect(
      ((await previous.json()) as { items: { id: string }[] }).items[0]?.id,
    ).toBe(POLICY_EVENTS.marked.r1);
    await runCommand(
      pool,
      {
        ...timeContext(clock, null),
        orgId: ORG_A,
        actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
        requestId: uuidv7(clock),
        source: 'admin',
      },
      grantRoleCommand,
      {
        orgPersonId: MEMBER_ORG_PERSON,
        role: 'production_manager',
        productionId: POLICY_PRODUCTIONS.marked,
      },
    );
    const membership = (await (await member('me')).json()) as {
      productionAttendance?: boolean;
      capabilities: string[];
    };
    expect(membership.productionAttendance).toBe(true);
    expect(membership.capabilities).not.toContain('attendance:read');
    expect((await member(policy)).status).toBe(403);
    for (const [suffix, ids] of [
      ['', [POLICY_EVENTS.marked.r2, POLICY_EVENTS.marked.r1]],
      ['?period=upcoming', [POLICY_EVENTS.marked.now, POLICY_EVENTS.marked.f1]],
    ] as const) {
      const response = await member(events + suffix);
      expect(response.status).toBe(200);
      const scoped = (await response.json()) as { items: { id: string }[] };
      expect(scoped.items.map((item) => item.id)).toEqual(ids);
    }
    const report = 'reports/rehearsal-debrief?eventId=';
    expect((await member(report + POLICY_EVENTS.atRisk.r4)).status).toBe(403);
    expect((await member(report + POLICY_EVENTS.marked.r1)).status).toBe(200);
  },
);
