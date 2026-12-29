import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import * as commands from '@tactus/commands';
import {
  createGroupCommand,
  evaluateAttendancePolicy,
  grantRoleCommand,
  runCommand,
  setRosterStateCommand,
  transitionProductionCommand,
  withReadTransaction,
} from '@tactus/commands';
import { effectiveRosterStatuses, effectiveSections } from '@tactus/db';
import { generateOrg, SYNTHETIC_SENSITIVE_PREFIX } from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { asTenant, ORG_A, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { afterEach, expect, vi } from 'vitest';
import { VALID_ID } from './fixtures/app.ts';
import { orgRequest } from './fixtures/org.ts';
import { setupReads, withFormerLogin } from '../test/reads.ts';
import { PersonDetail } from './routes/people.ts';
import { RosterView, AttendanceGrid } from './routes/rosters.ts';

afterEach(() => {
  vi.useRealTimers();
});

async function setup(freshDb: FreshDb) {
  const plan = generateOrg({ seed: 'a', orgId: ORG_A, anchor: SYNTHETIC_NOW });
  const { currentProduction, pastRehearsal, alum } = plan.handles;
  // An override with no entry, and no mark when that rehearsal ends.
  plan.rows.rosterEventOverride.push({
    orgId: ORG_A,
    id: '01920000-0000-7000-8000-000000001451',
    orgPersonId: alum,
    eventId: pastRehearsal,
    productionId: currentProduction,
    category: 'on_roster',
  });
  const fixture = await setupReads(freshDb, plan);
  const { a, request } = fixture;
  const productionId = a.handles.currentProduction;
  async function read(path: string, at?: Temporal.Instant): Promise<unknown> {
    const response = await request(path, {
      headers: at ? { 'Tactus-As-Of': at.toString() } : {},
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
    for (const { note } of a.rows.rsvp)
      if (note) expect(text).not.toContain(note);
    return JSON.parse(text);
  }
  const roster = async (at?: Temporal.Instant) =>
    RosterView.parse(await read('productions/' + productionId + '/roster', at));
  const grid = async (at?: Temporal.Instant, id = productionId) =>
    AttendanceGrid.parse(await read('productions/' + id + '/attendance', at));
  const context = {
    ...timeContext(fixture.clock, null),
    actor: { kind: 'person', id: fixture.admin },
    orgId: ORG_A,
    requestId: VALID_ID,
    source: 'admin',
  } as const;
  return { ...fixture, productionId, read, roster, grid, context };
}

dbTest(
  'active states, effective sections, override-only entries and every event cell match the seeded org',
  async ({ freshDb }) => {
    const { a, context, pool, productionId, roster, grid } =
      await setup(freshDb);
    const { rows, handles } = a;
    const at = SYNTHETIC_NOW;
    const expected = await withReadTransaction(pool, context, async (db) => {
      const sections = await db.execute<{
        org_person_id: string;
        section_id: string;
        source: string;
      }>(sql`select * from ${effectiveSections({ productionId })} parts`);
      const statuses = await db.execute<{
        org_person_id: string;
        event_id: string;
        category: string;
      }>(
        sql`select * from ${effectiveRosterStatuses({ productionId, at })} statuses`,
      );
      const policy = await evaluateAttendancePolicy(db, context, {
        anchorEventId: handles.pastRehearsal,
      });
      return { sections: sections.rows, statuses: statuses.rows, policy };
    });
    const view = await roster();
    const entries = rows.rosterEntry.filter(
      (e) => e.productionId === productionId && !e.validDuring.to,
    );
    const overrides = rows.rosterEventOverride.filter(
      (e) => e.productionId === productionId,
    );
    const ids = new Set([...entries, ...overrides].map((e) => e.orgPersonId));
    expect(view.entries.map((e) => e.orgPersonId)).toEqual([...ids].sort());
    expect(view.asOf).toBe(at.toString());
    for (const entry of view.entries) {
      const section = expected.sections.find(
        (s) => s.org_person_id === entry.orgPersonId,
      );
      expect(entry.sectionId).toBe(section?.section_id ?? null);
      expect(entry.sectionSource).toBe(section?.source ?? null);
      expect(entry.stateDefId).toBe(
        entries.find((e) => e.orgPersonId === entry.orgPersonId)
          ?.rosterStateDefId ?? null,
      );
      expect(entry.eventOverrides).toEqual(
        overrides
          .filter((e) => e.orgPersonId === entry.orgPersonId)
          .map(({ eventId, category }) => ({ eventId, category })),
      );
    }
    const result = await grid();
    const events = rows.event
      .filter((e) => e.productionId === productionId)
      .sort((a, b) => Temporal.Instant.compare(a.startsAt, b.startsAt));
    expect(result.events.map((e) => e.id)).toEqual(events.map((e) => e.id));
    expect(result.events.find((e) => e.id === handles.retreat)?.weight).toBe(
      '2.00',
    );
    for (const r of [...rows.attendance, ...rows.rsvp])
      if (events.some((e) => e.id === r.eventId)) ids.add(r.orgPersonId);
    expect(result.rows.map((r) => r.orgPersonId)).toEqual([...ids].sort());
    for (const { orgPersonId, cells } of result.rows) {
      expect(cells).toEqual(
        result.events.map((event) => {
          const matches = (m: { eventId: string; orgPersonId: string }) =>
            m.orgPersonId === orgPersonId && m.eventId === event.id;
          const mark = rows.attendance.find(matches);
          const rosterCategory =
            expected.statuses.find(
              (s) => s.org_person_id === orgPersonId && s.event_id === event.id,
            )?.category ?? null;
          return {
            eventId: event.id,
            rosterCategory,
            rsvp: rows.rsvp.find(matches)?.value ?? null,
            attendanceValueId: mark?.attendanceValueDefId ?? null,
            attendanceSource: mark?.source ?? null,
            unmarked:
              expected.policy.people
                .find((p) => p.orgPersonId === orgPersonId)
                ?.absences.some((a) => a.eventId === event.id && a.unmarked) ??
              false,
          };
        }),
      );
    }
    const cancelled = rows.event.find((e) => e.id === handles.cancelledEvent);
    if (!cancelled?.productionId) throw new Error('Missing cancellation');
    const cells = (await grid(undefined, cancelled.productionId)).rows.flatMap(
      (r) => r.cells.filter((c) => c.eventId === cancelled.id),
    );
    expect(cells.some((c) => c.rsvp)).toBe(true);
    expect(cells.every((c) => !c.attendanceValueId && !c.unmarked)).toBe(true);
    const leave = rows.attendance.find((m) => m.source === 'leave');
    const production = rows.event.find(
      (e) => e.id === leave?.eventId,
    )?.productionId;
    if (!leave || !production) throw new Error('Missing leave');
    expect(
      (await grid(undefined, production)).rows
        .find((r) => r.orgPersonId === leave.orgPersonId)
        ?.cells.find((c) => c.eventId === leave.eventId)?.attendanceSource,
    ).toBe('leave');
  },
);

dbTest(
  'the grid flags unmarked absences only for rehearsals started strictly before production cancellation',
  async ({ freshDb }) => {
    const { a, context, pool, productionId, grid } = await setup(freshDb);
    const { alum, pastRehearsal } = a.handles;
    const past = a.rows.event.find((e) => e.id === pastRehearsal);
    if (!past) throw new Error('Missing rehearsal');
    const transition = (at: Temporal.Instant, to: 'cancelled' | 'confirmed') =>
      runCommand(
        pool,
        { ...context, ...timeContext(new FixedClock(at), null) },
        transitionProductionCommand,
        { productionId, to, backward: to === 'confirmed' },
      );
    const cell = async () =>
      (await grid()).rows
        .find((r) => r.orgPersonId === alum)
        ?.cells.find((c) => c.eventId === pastRehearsal);
    await transition(past.startsAt, 'cancelled');
    expect(await cell()).toMatchObject({
      rosterCategory: 'on_roster',
      attendanceValueId: null,
      unmarked: false,
    });
    await transition(past.startsAt, 'confirmed');
    await transition(past.startsAt.add({ microseconds: 1 }), 'cancelled');
    expect(await cell()).toMatchObject({ unmarked: true });
  },
);

dbTest(
  'time travel hides later facts and marks until the exact end, retaining imports and historical productions',
  async ({ freshDb }) => {
    const { a, productionId, roster, read, grid } = await setup(freshDb);
    const { rows, handles } = a;
    const past = rows.event.find((e) => e.id === handles.pastRehearsal);
    const change = rows.rosterEntry.find(
      (e) => e.productionId === productionId && e.validDuring.to,
    );
    const reply = rows.rsvp.find((r) => r.eventId === handles.nextRehearsal);
    if (!past || !change?.validDuring.to || !reply)
      throw new Error('Missing history');
    const db = await freshDb.migrator();
    await asTenant(db, ORG_A, () =>
      db.query("update rsvp set source='import' where org_id=$1 and id=$2", [
        ORG_A,
        reply.id,
      ]),
    );
    const early = change.validDuring.from.subtract({ hours: 1 });
    expect((await roster(early)).entries.map((e) => e.orgPersonId)).toEqual([
      handles.alum,
    ]);
    const earlyGrid = await grid(early);
    expect(earlyGrid.asOf).toBe(early.toString());
    expect(
      earlyGrid.rows.flatMap((r) => r.cells.filter((c) => c.rsvp)),
    ).toMatchObject([{ eventId: reply.eventId, rsvp: reply.value }]);
    const before = change.validDuring.to.subtract({ microseconds: 1 });
    const view = await roster(before);
    expect(view.asOf).toBe(before.toString());
    expect(
      view.entries.find((e) => e.orgPersonId === change.orgPersonId)
        ?.stateDefId,
    ).toBe(change.rosterStateDefId);
    const profile = PersonDetail.parse(
      await read('people/' + change.orgPersonId, before),
    );
    expect(
      profile.productions.find((p) => p.productionId === productionId),
    ).toMatchObject({
      stateDefId: change.rosterStateDefId,
      category: rows.rosterStateDef.find(
        (s) => s.id === change.rosterStateDefId,
      )?.category,
    });
    const column = async (at: Temporal.Instant) =>
      (await grid(at)).rows.flatMap((r) =>
        r.cells.filter((c) => c.eventId === past.id),
      );
    // The generated leave can be approved before the rehearsal. At one microsecond
    // before the end only those already recorded marks may be present.
    expect(
      (await column(early)).every((c) => !c.attendanceValueId && !c.unmarked),
    ).toBe(true);
    const inProgress = await column(past.endsAt.subtract({ microseconds: 1 }));
    expect(inProgress.every((c) => !c.unmarked)).toBe(true);
    expect(
      inProgress
        .filter((c) => c.attendanceValueId)
        .map((c) => c.attendanceSource),
    ).toEqual(
      rows.attendance
        .filter(
          (m) =>
            m.eventId === past.id &&
            Temporal.Instant.compare(m.recordedAt, past.endsAt) < 0,
        )
        .map((m) => m.source),
    );
    const ended = await column(past.endsAt);
    expect(ended.some((c) => c.unmarked)).toBe(true);
    expect(ended.some((c) => c.attendanceValueId)).toBe(true);
  },
);

dbTest(
  'both reads enforce capabilities, tenant isolation and the 200-event bound',
  async ({ freshDb }) => {
    const { a, b, app, member, request, productionId } = await setup(freshDb);
    const memberRequest = await orgRequest(app, {
      personId: member,
      orgId: ORG_A,
    });
    const profile = await memberRequest('people/' + a.handles.member);
    expect(profile.status).toBe(200);
    expect(PersonDetail.parse(await profile.json()).productions).toEqual([]);
    const db = await freshDb.migrator();
    const count = a.rows.event.filter(
      (e) => e.productionId === productionId,
    ).length;
    await asTenant(db, ORG_A, () =>
      db.query(
        `insert into event (org_id,id,production_id,event_type_id,title,starts_at,ends_at,time_zone,status)
 select org_id, ('01920000-0000-7000-8000-'||lpad(n::text,12,'0'))::uuid,production_id,event_type_id,title,starts_at,ends_at,time_zone,status
 from event cross join generate_series(1,$3::int) n where org_id=$1 and id=$2`,
        [ORG_A, a.handles.pastRehearsal, 201 - count],
      ),
    );
    for (const kind of ['roster', 'attendance']) {
      const path = (id: string) => 'productions/' + id + '/' + kind;
      expect((await request(path(b.handles.currentProduction))).status).toBe(
        404,
      );
      expect((await memberRequest(path(productionId))).status).toBe(403);
      expect(
        (await memberRequest(path(b.handles.currentProduction))).status,
      ).toBe(404);
      const response = await request(path(productionId));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        type: 'https://jointactus.com/problems/validation-failed',
        errors: [{ code: 'too_big', pointer: '/path/productionId' }],
      });
    }
  },
);

dbTest(
  'an RSVP-only row counts toward the 1,000-person bound only after recording',
  async ({ freshDb }) => {
    const { a, productionId, request, grid, roster } = await setup(freshDb);
    const db = await freshDb.migrator();
    const added = 1001 - (await grid()).rows.length;
    await asTenant(db, ORG_A, () =>
      db.query(
        `with guests as (
    insert into org_person(org_id,id,given_name,shared_fields,overridden_fields)
      select $1, ('01920000-0000-7000-8100-' || lpad(n::text,12,'0'))::uuid,
        'Guest', '{}', '{}' from generate_series(1,$2::int) n
      returning id
  )
  insert into rsvp(org_id,id,org_person_id,event_id,value,source,recorded_at)
    select $1,id,id,$3,'yes','admin',$4 from guests`,
        [ORG_A, added, a.handles.nextRehearsal, SYNTHETIC_NOW.toString()],
      ),
    );
    const response = await request(
      'productions/' + productionId + '/attendance',
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      errors: [{ code: 'too_big', pointer: '/path/productionId' }],
    });
    const historic = await grid(SYNTHETIC_NOW.subtract({ microseconds: 1 }));
    expect(historic.rows).toHaveLength((await roster()).entries.length);
  },
);

dbTest(
  'rosterCategory follows the snapshot but an unmarked absence follows the roster at rehearsal start',
  async ({ freshDb }) => {
    const { a, context, pool, productionId, grid } = await setup(freshDb);
    const { rows, handles } = a;
    const event = rows.event.find((e) => e.id === handles.pastRehearsal);
    const on = rows.rosterStateDef.find((d) => d.category === 'on_roster');
    const off = rows.rosterStateDef.find((d) => d.category === 'off_roster');
    const [joined, left] = rows.orgPerson.filter(
      (p) =>
        !rows.rosterEntry.some(
          (e) => e.productionId === productionId && e.orgPersonId === p.id,
        ) && p.id !== handles.alum,
    );
    if (!event || !on || !off || !joined || !left)
      throw new Error('Missing roster fixtures');
    const set = (
      orgPersonId: string,
      rosterStateDefId: string,
      at: Temporal.Instant,
    ) =>
      runCommand(pool, context, setRosterStateCommand, {
        orgPersonId,
        productionId,
        rosterStateDefId,
        at: at.toString(),
      });
    await set(left.id, on.id, event.startsAt);
    await set(left.id, off.id, SYNTHETIC_NOW);
    await set(joined.id, on.id, SYNTHETIC_NOW);
    const result = await grid();
    const rehearsal = (id: string) =>
      result.rows
        .find((r) => r.orgPersonId === id)
        ?.cells.find((c) => c.eventId === event.id);
    expect(rehearsal(joined.id)).toMatchObject({
      rosterCategory: 'on_roster',
      attendanceValueId: null,
      unmarked: false,
    });
    expect(rehearsal(left.id)).toMatchObject({
      rosterCategory: 'off_roster',
      attendanceValueId: null,
      unmarked: true,
    });
  },
);

dbTest(
  'invariant 52: a member with a scoped section leader grant sees productions only on in-group profiles',
  async ({ freshDb }) => {
    const { a, app, member, pool, context, productionId, read } =
      await setup(freshDb);
    const { rows, handles } = a;
    const singers = rows.rosterEntry.filter(
      (r) =>
        r.productionId === productionId &&
        !r.validDuring.to &&
        rows.roleAssignment.some(
          (role) =>
            role.orgPersonId === r.orgPersonId &&
            role.role === 'member' &&
            !role.validDuring.to,
        ),
    );
    const groups = Map.groupBy(
      rows.groupMembership.filter((m) => !m.validDuring.to),
      (m) => m.groupId,
    );
    const scope = Array.from(groups, ([groupId, group]) => {
      const includes = (personId: string) =>
        group.some((m) => m.orgPersonId === personId);
      return {
        groupId,
        inside: singers.find((p) => includes(p.orgPersonId)),
        outside: singers.find((p) => !includes(p.orgPersonId)),
      };
    }).find((g) => g.inside && g.outside);
    if (!scope?.inside || !scope.outside)
      throw new Error('Missing scoped roster profiles');
    await runCommand(pool, context, grantRoleCommand, {
      orgPersonId: handles.member,
      role: 'section_leader',
      scopeGroupId: scope.groupId,
    });
    const request = await orgRequest(app, { orgId: ORG_A, personId: member });
    // Group-scoped ordinary reads still apply to the production as a whole.
    for (const kind of ['roster', 'attendance']) {
      const response = await request(
        'productions/' + productionId + '/' + kind,
      );
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain(scope.outside.orgPersonId);
      expect(body).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
    }
    for (const person of [scope.inside, scope.outside]) {
      const path = 'people/' + person.orgPersonId;
      const adminProfile = PersonDetail.parse(await read(path));
      expect(
        adminProfile.productions.some((p) => p.productionId === productionId),
      ).toBe(true);
      const response = await request(path);
      expect(response.status).toBe(200);
      const profile = PersonDetail.parse(await response.json());
      expect(profile.productions).toEqual(
        person === scope.inside ? adminProfile.productions : [],
      );
    }
  },
);

dbTest(
  'invariant 52: a profile and its roster-based scope share a snapshot across a concurrent roster change',
  async ({ freshDb }) => {
    const { a, app, former, pool, context, productionId, read } =
      await setup(freshDb);
    const orgPersonId = a.handles.member;
    const off = a.rows.rosterStateDef.find((s) => s.category === 'off_roster');
    if (!off || !former.personId) throw new Error('Missing roster fixtures');
    const { groupId } = await runCommand(pool, context, createGroupCommand, {
      name: 'Current cast',
      kind: 'expression',
      expression: {
        version: 1,
        root: {
          kind: 'roster',
          production: { kind: 'id', id: productionId },
          state: { category: 'on_roster' },
        },
      },
    });
    // Membership keeps the profile readable after the leader loses roster scope.
    await runCommand(pool, context, grantRoleCommand, {
      orgPersonId: former.id,
      role: 'member',
    });
    await runCommand(pool, context, grantRoleCommand, {
      orgPersonId: former.id,
      role: 'section_leader',
      scopeGroupId: groupId,
    });
    const request = await orgRequest(app, {
      orgId: ORG_A,
      personId: former.personId,
    });
    const path = 'people/' + orgPersonId;
    const profile = async () => {
      const response = await request(path);
      expect(response.status).toBe(200);
      return PersonDetail.parse(await response.json());
    };
    const before = await profile();
    expect(before.productions).toContainEqual(
      expect.objectContaining({ productionId, category: 'on_roster' }),
    );

    // Commit on a second connection after the real permission check, before
    // the profile reads the entries. The roster command doesn't edit the group.
    const move = async (capability: string, target?: commands.Target) => {
      if (
        capability === 'rosters:read' &&
        target?.kind === 'person' &&
        target.orgPersonId === orgPersonId
      )
        await runCommand(pool, context, setRosterStateCommand, {
          orgPersonId,
          productionId,
          rosterStateDefId: off.id,
        });
    };
    const create = commands.createPermissions;
    const hook = vi
      .spyOn(commands, 'createPermissions')
      .mockImplementation((db, options) => {
        const permissions = create(db, options);
        return {
          ...permissions,
          async can(capability, target) {
            const allowed = await permissions.can(capability, target);
            if (allowed) await move(capability, target);
            return allowed;
          },
          async assert(capability, target) {
            await permissions.assert(capability, target);
            await move(capability, target);
          },
        };
      });
    try {
      expect(await profile()).toEqual(before);
    } finally {
      hook.mockRestore();
    }
    expect(PersonDetail.parse(await read(path)).productions).toContainEqual(
      expect.objectContaining({ productionId, category: 'off_roster' }),
    );
    expect((await profile()).productions).toEqual([]);
  },
);

dbTest(
  'production managers can open only their assigned schedule, roster and attendance, without collection access',
  async ({ freshDb }) => {
    const {
      a,
      b,
      pool,
      admin,
      clock,
      former,
      formerRequest: manager,
    } = await withFormerLogin(freshDb);
    const productionId = a.handles.currentProduction;
    await runCommand(
      pool,
      {
        ...timeContext(clock, null),
        actor: { kind: 'person', id: admin },
        orgId: ORG_A,
        requestId: VALID_ID,
        source: 'admin',
      },
      grantRoleCommand,
      { orgPersonId: former.id, role: 'production_manager', productionId },
    );
    const path = (id: string) => 'productions/' + id;
    for (const suffix of ['', '/roster', '/attendance']) {
      const assigned = await manager(path(productionId) + suffix);
      expect(assigned.status).toBe(200);
      const body = await assigned.text();
      expect(body).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
      if (!suffix)
        expect(JSON.parse(body)).toMatchObject({
          canReadRoster: true,
          canReadAttendance: true,
        });
      expect(
        (await manager(path(a.handles.pastProduction) + suffix)).status,
      ).toBe(403);
      expect(
        (await manager(path(b.handles.currentProduction) + suffix)).status,
      ).toBe(404);
    }
    expect((await manager('events/' + a.handles.pastRehearsal)).status).toBe(
      200,
    );
    const other = a.rows.event.find(
      (e) => e.productionId === a.handles.pastProduction,
    );
    if (!other) throw new Error('Missing unrelated event');
    expect((await manager('events/' + other.id)).status).toBe(403);
    expect((await manager('events/' + b.handles.pastRehearsal)).status).toBe(
      404,
    );
    for (const collection of [
      'seasons',
      'productions',
      'events?from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:00Z',
    ])
      expect((await manager(collection)).status).toBe(403);
  },
);
