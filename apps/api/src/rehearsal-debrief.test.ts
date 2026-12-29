import { timeContext } from '@tactus/clock';
import { grantRoleCommand, runCommand } from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { RehearsalDebrief } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_GROUPS,
  ORG_B_EVENTS,
  seedDebriefCanaries,
  POLICY_EVENTS,
  POLICY_PEOPLE,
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
  'invariant 10: rehearsal-debrief uses event access across sections and omits private fields from JSON and logs',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    const notes = [
      canary('rsvp'),
      canary('mark'),
      canary('reason'),
      canary('audition'),
    ] as const;
    await seedDebriefCanaries(db, notes);
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    const pool = freshDb.appPool({ max: 1 });
    const { app, clock, logs } = setupWithDb({ appPool: () => pool });
    expect(productReports().kinds()).toContain('rehearsal_debrief');
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const path = 'reports/rehearsal-debrief';
    const forEvent = (id: string) => path + '?eventId=' + id;
    const { winter } = ORG_A_EVENTS;
    const selected = forEvent(POLICY_EVENTS.marked.r1);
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
      event: { id: POLICY_EVENTS.atRisk.r4 },
    });
    const response = await admin(selected);
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expectNoCanaries(body, notes);
    expect(JSON.stringify(body)).not.toContain('@example.test');
    const report = RehearsalDebrief.parse(body);
    expect(report.absenceNotice).toBeNull();
    expect(report.sections.map((s) => s.name)).toEqual([
      'Soprano',
      'Soprano 1',
      'Tenor 1',
      'No section',
    ]);
    expect(report.absences).toContainEqual(
      expect.objectContaining({
        displayName: 'Synthetic Soprano 3',
        sectionId: report.sections[2]?.sectionId,
      }),
    );
    const person = POLICY_PEOPLE.soprano1;
    expect(report.absences).toContainEqual(
      expect.objectContaining({
        orgPersonId: person,
        displayName: 'Synthetic Soprano 1',
        kind: 'marked',
        unmarked: false,
      }),
    );
    const asOf = '2026-10-09T03:00:00Z';
    const prior = await admin(path, { headers: { 'Tactus-As-Of': asOf } });
    expect(prior.status).toBe(200);
    const historical = RehearsalDebrief.parse(await prior.json());
    expect(historical).toMatchObject({
      asOf,
      event: { id: POLICY_EVENTS.marked.r1 },
    });
    expect(historical.absences).toContainEqual(
      expect.objectContaining({ orgPersonId: person, unmarked: true }),
    );
    expect(
      (
        await admin(path, {
          headers: { 'Tactus-As-Of': '2025-01-01T00:00:00Z' },
        })
      ).status,
    ).toBe(404);
    const override = await admin(
      path + '?atRiskThreshold=3&countProjected=false',
    );
    expect(await override.json()).toMatchObject({
      production: {
        atRiskThreshold: '3',
        atRiskCountsProjected: false,
        atRisk: [
          { orgPersonId: POLICY_PEOPLE.tenor1 },
          { orgPersonId: POLICY_PEOPLE.tenor3 },
        ],
      },
    });
    for (const suffix of [
      'atRiskThreshold=-1',
      'atRiskThreshold=0',
      'countProjected=yes',
    ])
      expect((await admin(path + '?' + suffix)).status).toBe(422);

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
    // An absence entered ahead of the event is already visible, but
    // the policy still treats that event as a projection.
    await asTenant(db, ORG_A, () =>
      db.query(
        "update attendance set recorded_at='2026-10-26T12:00Z' where org_id=$1 and event_id=$2 and org_person_id=$3",
        [ORG_A, POLICY_EVENTS.atRisk.r4, POLICY_PEOPLE.tenor1],
      ),
    );
    const early = await admin(forEvent(POLICY_EVENTS.atRisk.r4), {
      headers: { 'Tactus-As-Of': '2026-10-27T12:00:00Z' },
    });
    expect(early.status).toBe(200);
    const upcoming = RehearsalDebrief.parse(await early.json());
    expect(upcoming).toMatchObject({
      tonight: { totals: { absent: 1 } },
      absences: [],
      guidance: [],
      hasUnmarked: false,
    });
    expect(upcoming.absenceNotice).toContain('only in the counts');
    expect(JSON.stringify(upcoming)).not.toContain(POLICY_PEOPLE.tenor1);
    expectNoCanaries(upcoming, notes);
    expectNoCanaries(logs.text(), notes);
  },
);
