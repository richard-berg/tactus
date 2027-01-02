import { Temporal, timeContext } from '@tactus/clock';
import { grantRoleCommand, runCommand } from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS, AttendancePolicy } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_B_ENSEMBLES,
  ORG_B_EVENTS,
  POLICY_PEOPLE,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PRODUCTIONS,
  seedPolicyScenarios,
  seedPolicyVersion,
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
import { AttendanceReportEventsPage } from './routes/attendance-events.ts';
import {
  AttendancePolicyEnsemblesPage,
  AttendanceThresholdPreview,
  ConditionPreview,
} from './routes/attendance-policy.ts';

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
    db,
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
  'rule previews explain changes without saving or leaking the source events',
  async ({ freshDb }) => {
    const { admin, member, db } = await setup(freshDb);
    const path = `events/${POLICY_EVENTS.lateFree.r3}/attendance-policy/condition-preview`;
    const leaf = { kind: 'absencePoints', op: 'gte', n: '2' };
    const expectedScope = {
      ensembleId: POLICY_ENSEMBLE,
      scope: 'production',
      windowDays: null,
    };
    const preview = (condition: unknown, overrides = {}) => ({
      ...put({ condition, position: 2, expectedScope, ...overrides }),
      method: 'POST',
    });
    expect((await admin(policy, put(preset))).status).toBe(200);
    const counts = () =>
      asTenant(
        db,
        ORG_A,
        async () =>
          (
            await db.query<{
              writes: string;
              events: string;
              versions: string;
            }>(
              'select (select count(*) from audit_log where org_id=$1) as writes, (select count(*) from domain_event where org_id=$1) as events, (select count(*) from attendance_policy_version where org_id=$1) as versions',
              [ORG_A],
            )
          ).rows,
      );
    const initial = await counts();
    const nested = {
      kind: 'and',
      of: [
        leaf,
        { kind: 'not', of: { kind: 'absencePoints', op: 'gt', n: '2' } },
      ],
    };
    const response = await admin(path, preview(nested));
    expect(response.status).toBe(200);
    const raw: unknown = await response.json();
    const result = ConditionPreview.parse(raw);
    expect(raw).toEqual(result);
    expect(result).toMatchObject({
      entered: 1,
      exited: 0,
      matched: 1,
      people: [
        {
          id: POLICY_PEOPLE.alto1,
          reached: false,
          matched: true,
          facts: [
            { matched: true, numerator: '2', denominator: '1' },
            { matched: false, numerator: '2', denominator: '1' },
          ],
        },
      ],
    });
    const exits = await admin(
      path,
      preview({ ...leaf, n: '10' }, { position: 1 }),
    );
    expect(await exits.json()).toMatchObject({
      entered: 0,
      exited: 1,
      matched: 0,
    });
    expect((await member(path, preview(nested))).status).toBe(403);
    expect(
      (
        await admin(
          path,
          preview(leaf, {
            expectedScope: {
              ...expectedScope,
              ensembleId: ORG_B_ENSEMBLES.chorus,
            },
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await admin(
          path,
          preview(leaf, {
            expectedScope: { ...expectedScope, scope: 'season' },
          }),
        )
      ).status,
    ).toBe(409);
    let tooDeep: unknown = leaf;
    for (let n = 0; n < 20; n++) tooDeep = { kind: 'not', of: tooDeep };
    for (const invalid of [
      tooDeep,
      { kind: 'or', of: [] },
      { kind: 'not' },
      { kind: 'not', of: { ...leaf, secret: 'synthetic-private' } },
    ]) {
      const rejected = await admin(path, preview(invalid));
      expect(rejected.status).toBe(422);
      expect(await rejected.text()).not.toContain('synthetic-private');
    }
    expect(await counts()).toEqual(initial);
  },
);

dbTest(
  'preview counts every crossed threshold and never changes the saved ladder',
  async ({ freshDb }) => {
    const { admin, member, db } = await setup(freshDb);
    const url = (id: string) =>
      `events/${id}/attendance-policy/threshold-preview`;
    const path = url(POLICY_EVENTS.lateFree.r3);
    const expectedScope = {
      ensembleId: POLICY_ENSEMBLE,
      scope: 'production',
      windowDays: null,
    };
    const post = (thresholds: string[], expected = expectedScope) => ({
      ...put({ thresholds, expectedScope: expected }),
      method: 'POST',
    });
    expect((await admin(policy, put(preset))).status).toBe(200);
    const saved: unknown = await (await admin(policy)).json();
    const effects = () =>
      asTenant(
        db,
        ORG_A,
        async () =>
          (
            await db.query<{ writes: string; events: string }>(
              'select (select count(*) from audit_log where org_id=$1) as writes, (select count(*) from domain_event where org_id=$1) as events',
              [ORG_A],
            )
          ).rows,
      );
    const initial = await effects();
    const body = post(['0.25', '1.50', '2.00']);
    const response = await admin(path, body);
    expect(response.status).toBe(200);
    const alto = POLICY_PEOPLE.alto1;
    const preview = AttendanceThresholdPreview.parse(await response.json());
    expect(preview.people).toEqual([
      { id: alto, displayName: 'Synthetic Alto 1' },
    ]);
    expect(preview.steps).toMatchObject([
      { position: 1, current: '2', proposed: '0.25' },
      { position: 2 },
      { position: 3 },
      { position: 4, proposed: null, entered: [] },
    ]);
    expect(preview.steps[0]?.entered).not.toContain(alto);
    expect(preview.steps[1]?.entered).toContain(alto);
    expect(preview.steps[2]?.entered).toContain(alto);
    const cleared = AttendanceThresholdPreview.parse(
      await (await admin(path, post([]))).json(),
    );
    expect(cleared.steps[0]).toMatchObject({
      position: 1,
      current: '2',
      proposed: null,
      entered: [],
    });
    expect(cleared.steps[0]?.exited).toContain(alto);
    expect((await member(path, body)).status).toBe(403);
    for (const ensembleId of [ORG_A_ENSEMBLES.chorus, ORG_B_ENSEMBLES.chorus]) {
      expect(
        (await admin(path, post(['2'], { ...expectedScope, ensembleId })))
          .status,
      ).toBe(404);
    }
    const mismatch = await admin(
      path,
      post(['2'], { ...expectedScope, scope: 'season' }),
    );
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      code: 'policy_scope_changed',
    });
    expect((await admin(url(ORG_B_EVENTS.winter.concert), body)).status).toBe(
      404,
    );
    for (const invalid of [['0'], ['2', '1'], ['2', '2.00']]) {
      expect((await admin(path, post(invalid))).status).toBe(422);
    }
    expect(await (await admin(policy)).json()).toEqual(saved);
    expect(await effects()).toEqual(initial);
  },
);

dbTest(
  'an admin configures an ensemble and reads the preset at and after its creation',
  async ({ freshDb }) => {
    const { admin } = await setup(freshDb);
    const picker = await admin(ensembles);
    expect(picker.status).toBe(200);
    const { items } = AttendancePolicyEnsemblesPage.parse(await picker.json());
    expect(items).toContainEqual({
      id: POLICY_ENSEMBLE,
      name: 'Synthetic Policy Ensemble',
      isDefault: false,
    });
    expect(
      items.filter((item) => item.isDefault).map((item) => item.id),
    ).toEqual([ORG_A_ENSEMBLES.chorus]);
    expect(await (await admin(policy)).json()).toEqual({ policy: null });
    const response = await admin(policy, put(preset));
    expect(response.status).toBe(200);
    const { policy: saved } = (await response.json()) as { policy: unknown };
    expect(AttendancePolicy.parse(saved)).toMatchObject({
      ...preset,
      ensembleId: POLICY_ENSEMBLE,
    });
    const equivalent = await admin(
      policy,
      put({
        ...preset,
        atRiskThreshold: '0003.00',
        steps: preset.steps.map((step) => ({
          ...step,
          threshold: step.threshold + '.00',
        })),
      }),
    );
    expect(equivalent.status).toBe(200);
    expect(await equivalent.json()).toEqual({ policy: saved });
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
    // D16: the report and editor both use the definition effective at the
    // evaluation instant. Before the first save there was no ladder.
    const debrief =
      'reports/rehearsal-debrief?eventId=' + POLICY_EVENTS.atRisk.r4;
    expect(await (await admin(debrief)).json()).toMatchObject({
      production: { atRiskThreshold: '3' },
    });
    expect(
      await (await admin(debrief, { headers: before })).json(),
    ).toMatchObject({ production: { atRiskThreshold: null } });
  },
);

dbTest(
  'new and changed policy responses normalize fractional thresholds exactly as GET does',
  async ({ freshDb }) => {
    const { admin } = await setup(freshDb);
    for (const atRiskThreshold of ['0003.50', null]) {
      const step = preset.steps[0];
      const response = await admin(
        policy,
        put({
          ...preset,
          atRiskThreshold,
          steps: [{ ...step, threshold: '0000.10' }],
        }),
      );
      expect(response.status).toBe(200);
      const saved: unknown = await response.json();
      expect(saved).toMatchObject({
        policy: {
          atRiskThreshold: atRiskThreshold === null ? null : '3.5',
          steps: [{ ...step, threshold: '0.1' }],
        },
      });
      expect(await (await admin(policy)).json()).toEqual(saved);
    }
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
  'both pickers page by UUID in this org at the requested instant and reject invalid cursors and limits',
  async ({ freshDb }) => {
    const { admin } = await setup(freshDb);
    // The first marked rehearsal ends exactly at this instant.
    const asOf = '2026-10-09T02:00:00Z';
    for (const [path, schema, ids] of [
      [
        ensembles,
        AttendancePolicyEnsemblesPage,
        [...Object.values(ORG_A_ENSEMBLES), POLICY_ENSEMBLE],
      ],
      [
        events,
        AttendanceReportEventsPage,
        [
          ...Object.values(ORG_A_EVENTS.spring),
          POLICY_EVENTS.lateFree.r1,
          POLICY_EVENTS.retreat.r1,
          POLICY_EVENTS.atRisk.r1,
          POLICY_EVENTS.marked.r1,
        ],
      ],
    ] as const) {
      const query = new URLSearchParams({ limit: '2' });
      for (let offset = 0; offset < ids.length; offset += 2) {
        const response = await admin(path + '?' + query.toString(), {
          headers: { 'Tactus-As-Of': asOf },
        });
        expect(response.status).toBe(200);
        const result = schema.parse(await response.json());
        expect(result.asOf).toBe(asOf);
        const expected = ids.slice(offset, offset + 2);
        expect(result.items.map((row) => row.id)).toEqual(expected);
        if (offset + 2 < ids.length) {
          const cursor = Buffer.from(expected[1] ?? '').toString('base64url');
          expect(result.nextCursor).toBe(cursor);
          query.set('cursor', cursor);
        } else expect(result.nextCursor).toBeNull();
      }
      for (const [name, value] of [
        ['cursor', 'bad'],
        ['limit', '0'],
        ['limit', '501'],
      ] as const) {
        const response = await admin(path + '?' + name + '=' + value);
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          type: problemTypeUri('validation-failed'),
          errors: [{ pointer: '/query/' + name }],
        });
      }
    }
  },
);

dbTest(
  'picker eligibility follows the report clock and the wall-clock production grant never becomes org access',
  async ({ freshDb }) => {
    const { admin, member, pool, clock } = await setup(freshDb);
    const recent = await admin(events);
    expect(recent.status).toBe(200);
    const { items, asOf } = AttendanceReportEventsPage.parse(
      await recent.json(),
    );
    expect(asOf).toBe(SYNTHETIC_NOW.toString());
    const latest = (rows: typeof items) =>
      rows.toSorted((a, b) => Temporal.Instant.compare(b.endsAt, a.endsAt))[0]
        ?.id;
    expect(latest(items)).toBe(POLICY_EVENTS.atRisk.r4);
    expect(
      items.find((item) => item.id === POLICY_EVENTS.atRisk.r4)?.ensembleId,
    ).toBe(POLICY_ENSEMBLE);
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
      latest(AttendanceReportEventsPage.parse(await previous.json()).items),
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
      ['', [POLICY_EVENTS.marked.r1, POLICY_EVENTS.marked.r2]],
      ['?period=upcoming', [POLICY_EVENTS.marked.now, POLICY_EVENTS.marked.f1]],
    ] as const) {
      const response = await member(events + suffix);
      expect(response.status).toBe(200);
      const scoped = AttendanceReportEventsPage.parse(await response.json());
      expect(scoped.items.map((item) => item.id)).toEqual(ids);
    }
    const report = 'reports/rehearsal-debrief?eventId=';
    expect((await member(report + POLICY_EVENTS.atRisk.r4)).status).toBe(403);
    expect((await member(report + POLICY_EVENTS.marked.r1)).status).toBe(200);
  },
);

dbTest(
  'reports unknown pre-upgrade policy history only to authorized readers',
  async ({ freshDb }) => {
    const { admin, member, db } = await setup(freshDb);
    await asTenant(db, ORG_A, async () => {
      await db.query(
        `insert into escalation_ladder(org_id,id,ensemble_id,name,scope,at_risk_threshold)
      values ($1,$2,$3,'Pre-upgrade','production',3)`,
        [ORG_A, VALID_ID, POLICY_ENSEMBLE],
      );
      await seedPolicyVersion(db, ORG_A, POLICY_ENSEMBLE, SYNTHETIC_NOW, true);
    });
    expect((await admin(policy)).status).toBe(200);
    for (const target of [
      policy,
      'reports/rehearsal-debrief?eventId=' + POLICY_EVENTS.atRisk.r4,
    ]) {
      expect((await member(target, { headers: before })).status).toBe(403);
      const result = await admin(target, { headers: before });
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({
        code: 'policy_history_unavailable',
      });
    }
  },
);
