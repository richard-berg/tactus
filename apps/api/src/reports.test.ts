import { uuidv7 } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  ORG_A_POSITIONS,
  asTenant,
  ORG_B_POSITIONS,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { reportBody } from './cross-tenant/requests.ts';
import { setupWithDb } from './fixtures/app.ts';
import { ADMIN, MEMBER, orgRequest, seedOrgLogins } from './fixtures/org.ts';

afterEach(() => {
  vi.useRealTimers();
});
dbTest(
  'schedule CRUD, permission boundaries, schema errors, audience semantics and as-of state',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    // History checks must not borrow another connection during a read.
    const pool = freshDb.appPool({ max: 1 });
    const { app, clock } = setupWithDb({ appPool: () => pool });
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const path = 'report-schedules';
    const body = reportBody(ORG_A_POSITIONS.sectionLeader, 'Test');
    function write(value: unknown, method = 'POST') {
      return {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      };
    }
    const asOf = {
      'Tactus-As-Of': SYNTHETIC_NOW.subtract({ seconds: 1 }).toString(),
    };
    expect((await member(path)).status).toBe(403);
    expect((await member(path, write(body))).status).toBe(403);
    expect(await (await admin('report-kinds')).json()).toMatchObject({
      items: [{ kind: 'rsvp_list', parametersSchema: { type: 'object' } }],
    });
    const bad = await admin(
      path,
      write({ ...body, cadence: { weekdays: [1], time: '24:00' } }),
    );
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({
      errors: [{ pointer: '/body/cadence/time' }],
    });
    const created = await admin(path, write(body));
    expect(created.status).toBe(201);
    const row = (await created.json()) as { id: string };
    expect(row).toMatchObject({
      ...body,
      active: true,
      parameters: { includeMissing: true },
    });
    const item = path + '/' + row.id;
    expect(await (await admin(path)).json()).toEqual({ items: [row] });
    expect(await (await admin(item)).json()).toEqual(row);
    expect(await (await admin(item + '/runs')).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    const first = uuidv7(clock);
    const second = uuidv7(clock);
    await asTenant(db, ORG_A, async () => {
      for (const [id, hours] of [
        [first, 1],
        [second, 2],
      ] as const)
        await db.query(
          "insert into report_run (org_id,id,schedule_id,revision,fires_at,outcome,recipient_count,excluded_count,committed_at) select org_id,$1,id,revision,$2,'nothing_to_send',0,1,public.tactus_now() from report_schedule where id=$3 and org_id=$4",
          [id, SYNTHETIC_NOW.subtract({ hours }).toString(), row.id, ORG_A],
        );
    });
    expect(await (await admin(item + '/runs?limit=1')).json()).toMatchObject({
      items: [{ id: first, excludedCount: 1 }],
      nextCursor: first,
    });
    expect(
      await (await admin(item + '/runs?cursor=' + first)).json(),
    ).toMatchObject({ items: [{ id: second }], nextCursor: null });
    expect((await other(item)).status).toBe(404);
    expect((await admin(item, { headers: asOf })).status).toBe(404);
    expect(
      (await admin(item, { headers: asOf, method: 'DELETE' })).status,
    ).toBe(409);
    expect(
      (
        await admin(
          path,
          write({ ...body, replyToPositionId: ORG_B_POSITIONS.president }),
        )
      ).status,
    ).toBe(404);
    for (const [patch, code] of [
      [{}, 'name_taken'],
      [{ kind: 'unknown' }, 'unknown_report_kind'],
      [{ parameters: { includeMissing: 0 } }, 'invalid_parameters'],
      [
        {
          recipients: [
            {
              kind: 'audience',
              expression: {
                version: 1,
                root: {
                  kind: 'holdsPosition',
                  position: ORG_B_POSITIONS.president,
                },
              },
            },
          ],
        },
        'invalid_audience',
      ],
    ] as const) {
      const rejected = await admin(path, write({ ...body, ...patch }));
      expect(rejected.status).toBe(422);
      const problem: unknown = await rejected.json();
      expect(problem).toMatchObject({ code });
      if (code.startsWith('invalid'))
        expect(problem).toMatchObject({
          details: {
            issues: [
              code === 'invalid_parameters'
                ? {
                    path: ['parameters', 'includeMissing'],
                    code: 'invalid_type',
                  }
                : {
                    path: ['recipients', 0, 'expression', 'root', 'position'],
                    code: 'unknownReference',
                  },
            ],
          },
        });
    }
    expect((await admin(item, write(body, 'PUT'))).status).toBe(200);
    vi.spyOn(clock, 'now').mockReturnValue(SYNTHETIC_NOW.add({ seconds: 1 }));
    expect(
      await (
        await admin(item, write({ ...body, active: false }, 'PUT'))
      ).json(),
    ).toMatchObject({ active: false });
    expect((await admin(item, { method: 'DELETE' })).status).toBe(204);
    expect((await admin(item)).status).toBe(404);
    const history = { headers: { 'Tactus-As-Of': SYNTHETIC_NOW.toString() } };
    expect(await (await admin(path, history)).json()).toEqual({ items: [row] });
    expect(await (await admin(item, history)).json()).toEqual(row);
    expect(await (await admin(item + '/runs', history)).json()).toMatchObject({
      items: [{ id: first }, { id: second }],
    });
  },
);
