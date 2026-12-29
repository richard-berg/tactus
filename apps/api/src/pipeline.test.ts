import { timeContext } from '@tactus/clock';
import {
  createGroupCommand,
  runCommand,
  updateCustomFieldCommand,
} from '@tactus/commands';
import { PipelineView } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_CUSTOM_FIELDS,
  ORG_A_ENSEMBLES,
  ORG_A_EVENT_TYPES,
  ORG_A_POSITIONS,
  ORG_B_EVENT_TYPES,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_ROSTER_STATES,
  ORG_B_GROUPS,
  ORG_B_ENSEMBLES,
  seedAuditions,
  seedCustomFields,
  seedRosters,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { createApp } from './app.ts';
import { registerAuthFixture } from './fixtures/auth.ts';
import { setupWithDb } from './fixtures/app.ts';
import { ADMIN, MEMBER, orgRequest, seedOrgLogins } from './fixtures/org.ts';
import { productReports } from './reports.ts';

afterEach(() => {
  vi.useRealTimers();
});
dbTest(
  'invariant 10: pipeline responses, logs, live roster time travel, tenant and write access',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    await seedRosters(db);
    await seedAuditions(db);
    const note = canary('audition');
    await asTenant(db, ORG_A, async () => {
      await db.query('update audition set audition_notes=$1 where org_id=$2', [
        note,
        ORG_A,
      ]);
      await db.query(
        "insert into roster_entry (org_id,id,org_person_id,production_id,roster_state_def_id,valid_during) values ($1,$2,$3,$4,$5,tstzrange($6,null,'[)'))",
        [
          ORG_A,
          '01920000-0000-7000-8000-000000007f02',
          ORG_A_PEOPLE[3]?.id,
          ORG_A_PRODUCTIONS.gig,
          ORG_A_ROSTER_STATES.maybe,
          SYNTHETIC_NOW.toString(),
        ],
      );
    });
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    const pool = freshDb.appPool({ max: 1 });
    const { app, logs } = setupWithDb({ appPool: () => pool });
    expect(productReports().kinds()).toContain('pipeline');
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const path = 'reports/pipeline';
    const asOf = {
      'Tactus-As-Of': SYNTHETIC_NOW.subtract({ seconds: 1 }).toString(),
    };
    const write = (method: string, body: unknown, headers = {}) => ({
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const presets = path + '/presets';
    const sections = path + '/sections';
    expect((await member(path)).status).toBe(403);
    for (const [route, method, input] of [
      [presets, 'POST', {}],
      [sections, 'PUT', { sections: [] }],
    ] as const) {
      expect((await member(route, write(method, input))).status).toBe(403);
      const result = await admin(route, write(method, input, asOf));
      expect(result.status).toBe(409);
      expect(await result.text()).toContain('time-travel-read-only');
    }
    expect(
      (await admin(presets, write('POST', { keys: ['invalid'] }))).status,
    ).toBe(422);
    const response = await admin(presets, write('POST', {}));
    expect(response.status).toBe(200);
    const current: unknown = await response.json();
    const before: unknown = await (await admin(path, { headers: asOf })).json();
    expect(
      PipelineView.parse(current).sections[0]?.members.map(
        (m) => m.displayName,
      ),
    ).toEqual(['Al', 'Bass']);
    expect(
      PipelineView.parse(before).sections[0]?.members.map((m) => m.displayName),
    ).toEqual(['Al']);
    expect(
      (await admin(path + '?ensembleId=' + ORG_B_ENSEMBLES.chorus)).status,
    ).toBe(404);
    const put = (groupId: string) =>
      admin(
        sections,
        write('PUT', { sections: [{ groupId, emphasis: 'info' }] }),
      );
    expect((await put(ORG_B_GROUPS.board)).status).toBe(404);
    const invalid = await put(ORG_A_GROUPS.expression);
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ code: 'invalid_audience' });
    expect(await (await admin(path)).json()).toEqual(current);
    expect(await (await put(ORG_A_GROUPS.sopranos)).json()).toMatchObject({
      sections: [{ presetKey: null, members: [{ displayName: 'Lin Linked' }] }],
    });
    expectNoCanaries([current, before, logs.text()], [note]);
  },
);

dbTest(
  'a retired option blocks stale sections and preset installs until the invalid group is removed',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    await seedRosters(db);
    await seedCustomFields(db);
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    const { app, pool, clock, logs } = setupWithDb(freshDb);
    const ctx = {
      ...timeContext(clock, null),
      orgId: ORG_A,
      actor: { kind: 'person', id: ADMIN },
      requestId: SYNTHETIC_REQUEST_ID,
      source: 'admin',
    } as const;
    const field = ORG_A_CUSTOM_FIELDS.voiceRange;
    const name = canary('group');
    const { groupId } = await runCommand(pool, ctx, createGroupCommand, {
      kind: 'expression',
      name,
      expression: {
        version: 1,
        root: { kind: 'customField', field, test: { op: 'eq', value: 'high' } },
      },
    });
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const path = 'reports/pipeline';
    const put = (...ids: string[]) =>
      admin(path + '/sections', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sections: ids.map((groupId) => ({ groupId, emphasis: 'info' })),
        }),
      });
    const install = () =>
      admin(path + '/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: ['returners'] }),
      });
    const valid = ORG_A_GROUPS.socialEmails;
    expect(await (await put(valid, groupId)).json()).toMatchObject({
      sections: [
        { groupId: valid },
        { groupId, members: [{ displayName: 'Lin Linked' }] },
      ],
    });
    await runCommand(pool, ctx, updateCustomFieldCommand, {
      fieldId: field,
      retireOptions: ['high'],
    });
    for (const [response, status] of [
      [await admin(path), 409],
      [await put(valid, groupId), 422],
      [await install(), 409],
    ] as const) {
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        type: 'https://jointactus.com/problems/command-rejected',
        title: 'Command rejected',
        detail: 'The change was refused.',
        status,
        instance: 'urn:uuid:' + String(response.headers.get('X-Request-Id')),
        code: 'invalid_audience',
      });
    }
    expectNoCanaries(logs.text(), [name]);
    const repaired = await put(valid);
    expect(repaired.status).toBe(200);
    expect(await repaired.json()).toMatchObject({
      sections: [{ groupId: valid }],
    });
    // The failed POST rolled back its group too, so its name is still free.
    expect((await install()).status).toBe(200);
    const restored: unknown = await (await admin(path)).json();
    expect((await put(groupId)).status).toBe(422);
    expect(await (await admin(path)).json()).toEqual(restored);
  },
);

dbTest(
  'report schedules reject missing and foreign parameter IDs on create and update without changing the saved schedule',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    await seedRosters(db);
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    const { deps } = setupWithDb(freshDb);
    const app = createApp({ ...deps, reports: productReports() });
    registerAuthFixture(app, deps);
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const path = 'report-schedules';
    const base = {
      name: 'Synthetic pipeline',
      cadence: { weekdays: [1], time: '09:00' },
      recipients: [
        { kind: 'position', positionId: ORG_A_POSITIONS.sectionLeader },
      ],
    };
    const write = (patch: unknown, method = 'POST') => ({
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const missing = '01920000-0000-7000-8000-000000007f09';
    const attendanceKinds = ['pre_rehearsal', 'rehearsal_debrief'];
    const rejected = [
      { kind: 'pipeline', parameters: { ensembleId: ORG_B_ENSEMBLES.chorus } },
      { kind: 'pipeline', parameters: { ensembleId: missing } },
      ...attendanceKinds.flatMap((kind) => [
        {
          kind,
          parameters: {
            eventTypeIds: [
              ORG_A_EVENT_TYPES.concert,
              ORG_B_EVENT_TYPES.rehearsal,
            ],
          },
        },
        { kind, parameters: { eventTypeIds: [missing] } },
      ]),
    ];
    for (const patch of rejected)
      expect((await admin(path, write({ ...base, ...patch }))).status).toBe(
        404,
      );
    expect(await (await admin(path)).json()).toEqual({ items: [] });
    const saved = await admin(
      path,
      write({
        ...base,
        kind: 'pipeline',
        parameters: { ensembleId: ORG_A_ENSEMBLES.chorus },
      }),
    );
    expect(saved.status).toBe(201);
    const original = (await saved.json()) as { id: string };
    const item = path + '/' + original.id;
    for (const patch of rejected) {
      const response = await admin(
        item,
        write({ ...base, ...patch, name: 'Invalid replacement' }, 'PUT'),
      );
      expect(response.status).toBe(404);
      expect(await (await admin(item)).json()).toEqual(original);
    }
    const local = ORG_A_EVENT_TYPES.rehearsal;
    for (const kind of attendanceKinds) {
      const updated = await admin(
        item,
        write(
          {
            ...base,
            kind,
            parameters: { eventTypeIds: [local, local.toUpperCase()] },
          },
          'PUT',
        ),
      );
      expect(updated.status).toBe(200);
    }
  },
);
