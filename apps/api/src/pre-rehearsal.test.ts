import { timeContext } from '@tactus/clock';
import { grantRoleCommand, runCommand } from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { PreRehearsalDashboard } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_GROUPS,
  ORG_B_EVENTS,
  seedLeave,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { setupWithDb } from './fixtures/app.ts';
import {
  ADMIN,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { productReports } from './reports.ts';

afterEach(() => {
  vi.useRealTimers();
});

dbTest(
  'invariant 10: pre-rehearsal uses event access across sections and omits private fields from JSON and logs',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    await seedLeave(db);
    const notes = [canary('rsvp'), canary('mark'), canary('reason')];
    await asTenant(db, ORG_A, async () => {
      await db.query('update rsvp set note=$1 where org_id=$2', [
        notes[0],
        ORG_A,
      ]);
      await db.query(
        'update attendance set attendance_note=$1 where org_id=$2',
        [notes[1], ORG_A],
      );
      await db.query('update leave set leave_reason=$1 where org_id=$2', [
        notes[2],
        ORG_A,
      ]);
    });
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    const pool = freshDb.appPool({ max: 1 });
    const { app, clock, logs } = setupWithDb({ appPool: () => pool });
    expect(productReports().kinds()).toContain('pre_rehearsal');
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const path = 'reports/pre-rehearsal';
    const forEvent = (id: string) => path + '?eventId=' + id;
    const { winter } = ORG_A_EVENTS;
    const selected = forEvent(winter.rehearsal2);
    expect((await member(selected)).status).toBe(403);
    expect((await admin(forEvent(ORG_B_EVENTS.winter.rehearsal2))).status).toBe(
      404,
    );
    for (const id of [
      winter.cancelledRehearsal,
      winter.allDay,
      ORG_A_EVENTS.social,
    ]) {
      const response = await admin(forEvent(id));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        errors: [{ pointer: '/query/eventId', code: 'invalid_value' }],
      });
    }
    expect((await admin(forEvent('invalid'))).status).toBe(422);
    expect(await (await admin(path)).json()).toMatchObject({
      event: { id: winter.rehearsal1 },
    });
    const response = await admin(selected);
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expectNoCanaries(body, notes);
    expect(JSON.stringify(body)).not.toContain('@example.test');
    expect(PreRehearsalDashboard.parse(body).lists).toMatchObject({
      partial: [{ displayName: 'Tenor Synthetic' }],
      excused: [{ displayName: 'Lin Linked' }],
    });
    const asOf = '2026-10-22T12:00:00Z';
    expect(
      await (
        await admin(selected, { headers: { 'Tactus-As-Of': asOf } })
      ).json(),
    ).toMatchObject({
      asOf,
      totals: { not_marked: 2, confirmed: 0, excused: 0 },
    });

    for (const scope of [{ scopeGroupId: ORG_A_GROUPS.sopranos }, {}]) {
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
        { orgPersonId: MEMBER_ORG_PERSON, role: 'section_leader', ...scope },
      );
      const view = await member(selected);
      expect(view.status).toBe(200);
      expect(await view.json()).toEqual(body);
    }
    expectNoCanaries(logs.text(), notes);
  },
);
