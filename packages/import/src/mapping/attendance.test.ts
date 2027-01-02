import { Temporal, timeContext } from '@tactus/clock';
import {
  configureAttendancePolicyCommand,
  createAttendanceValueDefCommand,
  defineCommand,
  runCommand,
  updateAttendanceValueDefCommand,
  updateEventCommand,
  updateOrgSettingsCommand,
  type CommandTx,
} from '@tactus/commands';
import {
  effectiveWeight,
  getAttendancePolicy,
  getOrgSettings,
  recordedAsOf,
  schema,
  uuidv7,
} from '@tactus/db';
import {
  absencePoints,
  addDecimals,
  ATTENDANCE_POLICY_PRESETS,
  ChoirGeniusRecords,
  ImportJson,
  isAtRisk,
  MondayRecords,
  stepFor,
  type ProfilePreset,
} from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  seedPolicyVersion,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { expect, test, vi } from 'vitest';
import { fingerprint, type EntityWriter } from '../framework/index.ts';
import { attendanceValues } from './attendance-reviews.ts';
import {
  attendanceStage,
  attendanceWriters,
  peopleStages,
  peopleWriters,
  rosterWriters,
  rostersStage,
  scheduleStage,
  scheduleWriters,
} from './index.ts';
import { required } from './people.ts';
import { peopleFixture } from './testing.ts';

const mapping = {
  stages: [...peopleStages, scheduleStage, rostersStage, attendanceStage],
  writers: [
    ...peopleWriters,
    ...scheduleWriters,
    ...rosterWriters,
    ...attendanceWriters,
  ],
};
type Fixture = Awaited<ReturnType<typeof peopleFixture>>;
const {
  attendance,
  attendanceValueDef,
  event,
  eventType,
  externalRef,
  orgSettings,
  rsvp,
} = schema;

// Synthetic reports, with the second column a retreat. Score each cell before summing.
const cases = [
  { marks: ['0.5', '1', '0.5', '1', '1'], points: '0', step: null },
  { marks: ['1', '0.5', '1', '1', '1'], points: '1', step: null },
  { marks: ['1', '0', '1', '1', '1'], points: '2', step: 1 },
  { marks: ['0', '0.5', '0', '1', '1'], points: '3', step: 2 },
  { marks: ['0', '0', '0', '0.5', '1'], points: '4', step: 3 },
  { marks: ['0', '0', '0', '0', '1'], points: '5', step: 4 },
] as const;

async function snapshot(f: Fixture, singers: number = cases.length) {
  const writer = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
  for (const [i, name] of ['Rehearsal', 'Social Event', 'Concert'].entries())
    await writer.write('choirgenius.event_type', {
      typeId: String(i + 1),
      name,
    });
  for (const [i, title] of [
    'Week 1',
    'Retreat',
    'Week 3',
    'Week 4',
    'Week 5',
    'Cancelled',
    'Party',
    'Concert',
  ].entries()) {
    await writer.write('choirgenius.event', {
      eventKey: String(i + 1),
      title,
      typeId: i === 6 ? '2' : i === 7 ? '3' : '1',
      derived: false,
      date: '2026-09-0' + String(i + 1),
      ...(i === 5 && { cancelled: true }),
    });
  }
  for (const [i, { marks }] of cases.slice(0, singers).entries()) {
    const accountId = String(i + 1);
    const rowName = 'Synthetic singer ' + accountId;
    const row = { rowKey: fingerprint(rowName), accountId };
    await writer.write('choirgenius.account', {
      accountId,
      displayName: rowName,
      emails: [],
      phones: [],
      labels: [],
      subgroups: [],
      roles: [],
    });
    await writer.write('choirgenius.grid_row', {
      ...row,
      rowName,
      resolution: 'resolved',
    });
    for (const [j, value] of [...marks, '1' as const, '1' as const].entries())
      await writer.write('choirgenius.attendance', {
        ...row,
        eventKey: String(j + 1),
        value,
      });
    if (i === 0) {
      const codes = ['1', '0.5', '0', 'v'] as const;
      for (const [j, value] of codes.entries())
        await writer.write('choirgenius.forecast', {
          ...row,
          eventKey: String(j + 1),
          value,
        });
    }
  }
  await writer.close();
}

async function review(f: Fixture, kind: string, id = 'default') {
  return required(
    (await f.items()).find(
      (r) => r.kind === kind && r.subjectKey.endsWith('/' + id),
    ),
  );
}

async function mondayFixture(freshDb: FreshDb, preset: ProfilePreset) {
  const f = await peopleFixture(freshDb, '1', {
    ...mapping,
    preset,
    mondayOnly: true,
  });
  const monday = f.snapshot.writer(f.mondayId, MondayRecords);
  await monday.write('monday.board', {
    boardId: '1',
    name: 'Roster 2025-26',
    seasonLabel: '2025-26',
    state: 'active',
    role: 'roster',
    groups: [],
    statusColumns: [],
    cycles: [],
  });
  await monday.close();
  return f;
}

test.each(['generic', 'cantori'])(
  'saved %s attendance proposals still parse without leave conflict data',
  (preset) => {
    expect(attendanceValues.proposal.parse({ preset })).toEqual({ preset });
  },
);

for (const preset of ['generic', 'cantori'] as const) {
  dbTest(
    `Monday alone applies only the ${preset} profile defaults without grid reviews`,
    async ({ freshDb }) => {
      const f = await mondayFixture(freshDb, preset);
      const client = await freshDb.app();
      const db = drizzle({ client });
      await asTenant(client, ORG_A, () =>
        db
          .update(orgSettings)
          .set({ rsvpPartialEnabled: false, absenceRounding: 'none' })
          .where(eq(orgSettings.orgId, ORG_A)),
      );

      const plan = await f.map();
      expect(await f.map()).toEqual(plan);
      const cantori = preset === 'cantori';
      expect(
        plan.writes.filter((w) => w.stage === 'attendance').map((w) => w.key),
      ).toEqual(
        cantori
          ? [
              {
                sourceId: f.mondayId,
                type: 'import.attendance_value',
                id: 'Excused',
              },
              {
                sourceId: f.mondayId,
                type: 'import.org_settings',
                id: 'default',
              },
              {
                sourceId: f.mondayId,
                type: 'import.attendance_policy',
                id: 'default',
              },
            ]
          : [],
      );
      expect(
        (await f.items()).filter(({ kind }) =>
          /^(attendance|rsvp)\./u.test(kind),
        ),
      ).toEqual([]);
      await f.review();
      await f.beginCommit();
      await f.commit(plan);
      const retry = await f.map('job.import.commit');
      expect(
        retry.writes.some((w) => w.op === 'attendance_value_def.upsert'),
      ).toBe(false);
      const counts = await f.commit(retry);
      for (const count of Object.values(counts.entities))
        expect(count).toMatchObject({ created: 0, updated: 0 });
      await asTenant(client, ORG_A, async () => {
        const values = await db
          .select()
          .from(attendanceValueDef)
          .where(eq(attendanceValueDef.orgId, ORG_A));
        expect(values).toHaveLength(cantori ? 1 : 0);
        if (cantori)
          expect(values[0]).toMatchObject({
            name: 'Excused',
            category: 'excused',
            credit: null,
          });
        expect(await getOrgSettings(db)).toMatchObject({
          absenceRounding: cantori ? 'floor' : 'none',
          leaveAttendanceValueId: cantori ? required(values[0]).id : null,
          rsvpPartialEnabled: false,
        });
        const [ensemble] = await db
          .select()
          .from(schema.ensemble)
          .where(
            and(
              eq(schema.ensemble.orgId, ORG_A),
              eq(schema.ensemble.isDefault, true),
            ),
          );
        const policy = await getAttendancePolicy(db, required(ensemble).id);
        if (cantori)
          expect(policy).toMatchObject(ATTENDANCE_POLICY_PRESETS.cantori);
        else expect(policy).toBeNull();
        const { domainEvent } = schema;
        const types = [
          'attendance_value_def.defined',
          'org_settings.updated',
          'attendance_policy.configured',
        ];
        const events = await db
          .select({ type: domainEvent.type })
          .from(domainEvent)
          .where(
            and(eq(domainEvent.orgId, ORG_A), inArray(domainEvent.type, types)),
          )
          .orderBy(domainEvent.seq);
        expect(events.map((e) => e.type)).toEqual(cantori ? types : []);
      });
    },
  );
}

dbTest(
  'Cantori imports the policy, scores every marked cell at the event end and preserves the original RSVP instant on retry',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      preset: 'cantori',
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    await asTenant(client, ORG_A, () =>
      db
        .update(orgSettings)
        .set({ rsvpPartialEnabled: false, absenceRounding: 'none' })
        .where(eq(orgSettings.orgId, ORG_A)),
    );
    await snapshot(f);
    const plan = await f.map();
    expect(await f.map()).toEqual(plan);
    expect(plan.writes.filter((w) => w.stage === 'rosters')).toEqual([]);
    expect(
      plan.writes.filter((w) => w.op === 'attendance.import'),
    ).toHaveLength(30);
    expect(await review(f, 'attendance.skipped')).toMatchObject({
      proposal: { cancelled: 6, untracked: 6 },
      blocking: false,
    });
    for (const kind of ['rsvp.values', 'attendance.values'])
      expect((await review(f, kind)).fingerprint).toBe(fingerprint('cantori'));
    await f.review();
    await expect(
      f.save([
        {
          reviewItemId: (await review(f, 'attendance.skipped')).id,
          value: { cancelled: 0, untracked: 0 },
        },
      ]),
    ).rejects.toMatchObject({ code: 'invalid_value' });
    await f.beginCommit();
    const first = await f.commit(plan);
    expect(first.entities.attendance?.created).toBe(30);
    expect(first.entities.rsvp?.created).toBe(4);
    expect(first.entities.attendance_policy?.created).toBe(1);
    const later = vi
      .spyOn(f.clock, 'now')
      .mockReturnValue(SYNTHETIC_NOW.add({ hours: 1 }));
    try {
      const retry = await f.map('job.import.commit');
      expect(retry.writes).toEqual(plan.writes);
      const repeated = await f.commit(retry);
      for (const [name, count] of Object.entries(first.entities))
        expect(repeated.entities[name]).toEqual({
          created: 0,
          updated: 0,
          unchanged: count.created + count.updated + count.unchanged,
        });
    } finally {
      later.mockRestore();
    }
    await asTenant(client, ORG_A, async () => {
      const settings = await getOrgSettings(db);
      const [excused] = await db
        .select()
        .from(attendanceValueDef)
        .where(
          and(
            eq(attendanceValueDef.orgId, ORG_A),
            eq(attendanceValueDef.name, 'Excused'),
          ),
        );
      expect(excused).toMatchObject({ category: 'excused', credit: null });
      expect(settings).toMatchObject({
        absenceRounding: 'floor',
        rsvpPartialEnabled: false,
        leaveAttendanceValueId: excused?.id,
      });
      const [ensemble] = await db
        .select()
        .from(schema.ensemble)
        .where(eq(schema.ensemble.orgId, ORG_A));
      expect(ensemble?.isDefault).toBe(true);
      const policy = await getAttendancePolicy(db, required(ensemble).id);
      expect(policy).toMatchObject(ATTENDANCE_POLICY_PRESETS.cantori);

      const answers = await db
        .select({ value: rsvp.value, source: rsvp.source, at: rsvp.recordedAt })
        .from(rsvp)
        .innerJoin(
          event,
          and(eq(event.orgId, rsvp.orgId), eq(event.id, rsvp.eventId)),
        )
        .where(
          and(
            eq(rsvp.orgId, ORG_A),
            recordedAsOf(rsvp, Temporal.Instant.from('2000-01-01T00:00Z')),
          ),
        )
        .orderBy(event.startsAt);
      expect(
        answers.map((row) => [row.value, row.source, row.at.toString()]),
      ).toEqual(
        ['yes', 'maybe', 'no', 'virtual'].map((value) => [
          value,
          'import',
          SYNTHETIC_NOW.toString(),
        ]),
      );
      const marks = await db
        .select({
          account: externalRef.externalId,
          name: attendanceValueDef.name,
          category: attendanceValueDef.category,
          credit: attendanceValueDef.credit,
          flagged: attendanceValueDef.flagInDebrief,
          weight: effectiveWeight(event, eventType),
          source: attendance.source,
          at: attendance.recordedAt,
          end: event.endsAt,
        })
        .from(attendance)
        .innerJoin(
          event,
          and(
            eq(event.orgId, attendance.orgId),
            eq(event.id, attendance.eventId),
          ),
        )
        .innerJoin(
          eventType,
          and(
            eq(eventType.orgId, event.orgId),
            eq(eventType.id, event.eventTypeId),
          ),
        )
        .innerJoin(
          attendanceValueDef,
          and(
            eq(attendanceValueDef.orgId, attendance.orgId),
            eq(attendanceValueDef.id, attendance.attendanceValueDefId),
          ),
        )
        .innerJoin(
          externalRef,
          and(
            eq(externalRef.orgId, attendance.orgId),
            eq(externalRef.externalType, 'cg.account'),
            eq(externalRef.entityId, attendance.orgPersonId),
          ),
        )
        .where(eq(attendance.orgId, ORG_A))
        .orderBy(event.startsAt);
      expect(marks).toHaveLength(30);
      const byPerson = Map.groupBy(marks, (m) => m.account);
      for (const [i, scenario] of cases.entries()) {
        let total = '0';
        const own = required(byPerson.get(String(i + 1)));
        expect(own).toHaveLength(scenario.marks.length);
        for (const [j, value] of scenario.marks.entries()) {
          const mark = required(own[j]);
          const name =
            value === '0'
              ? 'Absent'
              : value === '1'
                ? 'Present'
                : j === 1
                  ? 'Partial'
                  : 'Late';
          expect(mark).toMatchObject({
            source: 'import',
            name,
            flagged: name === 'Late',
            category: value === '0.5' ? 'partial' : name.toLowerCase(),
            weight: j === 1 ? '2.00' : '1.00',
          });
          expect(mark.at.equals(mark.end)).toBe(true);
          const points = absencePoints({
            credit: mark.credit,
            weight: mark.weight,
            rounding: settings.absenceRounding,
          });
          expect(points).toBe(
            String(Math.floor((1 - Number(value)) * (j === 1 ? 2 : 1))),
          );
          total = addDecimals(total, points);
        }
        expect(total).toBe(scenario.points);
        const preset = ATTENDANCE_POLICY_PRESETS.cantori;
        expect(
          stepFor(
            total,
            preset.steps.map((s, n) => ({ ...s, position: n + 1 })),
          ),
        ).toBe(scenario.step);
        expect(
          isAtRisk({
            soFar: total,
            projected: '0',
            threshold: preset.atRiskThreshold,
            countsProjected: true,
          }),
        ).toBe(i >= 3);
      }
      expect(
        await db
          .select()
          .from(externalRef)
          .where(
            and(
              eq(externalRef.orgId, ORG_A),
              inArray(externalRef.entityType, ['rsvp', 'attendance']),
            ),
          ),
      ).toEqual([]);
    });
  },
);

dbTest(
  'generic uses Partial for both weights, validates reviewed targets, and enables Partial intent only by explicit choice',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    const client = await freshDb.app();
    const db = drizzle({ client });
    await asTenant(client, ORG_A, () =>
      db
        .update(orgSettings)
        .set({ rsvpPartialEnabled: false, absenceRounding: 'none' })
        .where(eq(orgSettings.orgId, ORG_A)),
    );
    await snapshot(f, 2);
    const plan = await f.map();
    expect(
      plan.writes.some(
        (w) =>
          w.op === 'org_settings.import' || w.op === 'attendance_policy.import',
      ),
    ).toBe(false);
    expect(
      plan.writes
        .filter((w) => w.op === 'attendance_value_def.upsert')
        .map((w) => w.key?.id),
    ).toEqual(['Present', 'Partial', 'Absent', 'Excused']);
    const item = await review(f, 'attendance.values');
    const { defs, map } = attendanceValues.value.parse(item.defaultValue);
    expect(map['0.5']).toEqual({ normal: 'Partial', weighted: 'Partial' });
    await f.review();
    for (const invalid of [
      { defs, map: { ...map, '1': 'Missing' } },
      { defs: [...defs, required(defs[0])], map },
    ]) {
      await expect(
        f.save([{ reviewItemId: item.id, value: ImportJson.parse(invalid) }]),
      ).rejects.toMatchObject({ code: 'invalid_value' });
    }
    await f.save([
      {
        reviewItemId: (await review(f, 'rsvp.values')).id,
        value: { '1': 'yes', '0.5': 'partial', '0': 'no', v: 'virtual' },
      },
      {
        reviewItemId: (await review(f, 'schedule.weight_rules')).id,
        value: { rules: [{ titleContains: 'Retreat', weight: 2 }] },
      },
    ]);
    const edited = await f.map();
    expect(
      edited.writes.find((w) => w.op === 'org_settings.import')?.input,
    ).toEqual({ rsvpPartialEnabled: true });
    await f.review();
    await f.beginCommit();
    await f.commit(edited);
    await asTenant(client, ORG_A, async () => {
      expect(await getOrgSettings(db)).toMatchObject({
        rsvpPartialEnabled: true,
        absenceRounding: 'none',
        leaveAttendanceValueId: null,
      });
      expect(
        await db
          .select()
          .from(rsvp)
          .where(and(eq(rsvp.orgId, ORG_A), eq(rsvp.value, 'partial'))),
      ).toHaveLength(1);
      const partial = await db
        .select({ name: attendanceValueDef.name, weight: event.weightOverride })
        .from(attendance)
        .innerJoin(
          attendanceValueDef,
          and(
            eq(attendanceValueDef.orgId, attendance.orgId),
            eq(attendanceValueDef.id, attendance.attendanceValueDefId),
          ),
        )
        .innerJoin(
          event,
          and(
            eq(event.orgId, attendance.orgId),
            eq(event.id, attendance.eventId),
          ),
        )
        .where(
          and(
            eq(attendance.orgId, ORG_A),
            eq(attendanceValueDef.category, 'partial'),
          ),
        );
      expect(partial).toHaveLength(3);
      expect(partial).toContainEqual({ name: 'Partial', weight: '2.00' });
      expect(partial).toContainEqual({ name: 'Partial', weight: null });
    });
  },
);

dbTest(
  'a resumed import respects prior member and admin answers, the leave value and an existing policy',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      preset: 'cantori',
    });
    await snapshot(f, 1);
    await f.map();
    await f.review();
    await f.save([
      {
        reviewItemId: (await review(f, 'schedule.event_type', '1')).id,
        value: {
          name: 'Practice',
          color: '#456789',
          tracksAttendance: true,
          defaultWeight: '1.01',
          productionRole: 'rehearsal',
        },
      },
    ]);
    const plan = await f.map();
    expect(
      plan.writes.filter((w) => w.refs?.attendanceValueDefId?.id === 'Partial'),
    ).toHaveLength(2);
    await f.review();
    await f.beginCommit();
    await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.stage !== 'attendance'),
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const leaveValue = uuidv7(f.clock);
    const ladderId = uuidv7(f.clock);
    await asTenant(client, ORG_A, async () => {
      const [account] = await db
        .select()
        .from(externalRef)
        .where(
          and(
            eq(externalRef.orgId, ORG_A),
            eq(externalRef.externalType, 'cg.account'),
          ),
        );
      const events = await db
        .select()
        .from(event)
        .where(eq(event.orgId, ORG_A))
        .orderBy(event.startsAt);
      // CG supplies no cancellation flag for this date. #131 keeps its current status.
      await db
        .update(event)
        .set({ status: 'cancelled' })
        .where(
          and(eq(event.orgId, ORG_A), eq(event.id, required(events[4]).id)),
        );
      for (const [i, source] of ['self', 'admin'].entries()) {
        await db.insert(rsvp).values({
          orgId: ORG_A,
          id: uuidv7(f.clock),
          orgPersonId: required(account).entityId,
          eventId: required(events[i]).id,
          value: 'no',
          source,
          recordedAt: SYNTHETIC_NOW.subtract({ hours: 1 }),
        });
      }
      await db.insert(attendanceValueDef).values({
        orgId: ORG_A,
        id: leaveValue,
        name: 'Leave',
        category: 'excused',
        sortOrder: 7,
        credit: null,
        color: '#123456',
      });
      await db
        .update(orgSettings)
        .set({ leaveAttendanceValueId: leaveValue })
        .where(eq(orgSettings.orgId, ORG_A));
      const [ensemble] = await db
        .select()
        .from(schema.ensemble)
        .where(eq(schema.ensemble.orgId, ORG_A));
      await db.insert(schema.escalationLadder).values({
        orgId: ORG_A,
        id: ladderId,
        ensembleId: required(ensemble).id,
        name: 'Prior policy',
        scope: 'season',
        windowDays: null,
        atRiskThreshold: '8',
        atRiskCountsProjected: false,
      });
      await seedPolicyVersion(
        client,
        ORG_A,
        required(ensemble).id,
        SYNTHETIC_NOW,
        true,
      );
    });
    const resumed = await f.map('job.import.commit');
    expect((await review(f, 'attendance.skipped')).proposal).toEqual({
      cancelled: 2,
      untracked: 1,
    });
    const counts = await f.commit(resumed);
    expect(counts.entities.attendance?.created).toBe(4);
    expect(counts.entities.rsvp).toEqual({
      created: 2,
      updated: 0,
      unchanged: 2,
    });
    expect(counts.entities.attendance_policy?.unchanged).toBe(1);
    await asTenant(client, ORG_A, async () => {
      expect((await getOrgSettings(db)).leaveAttendanceValueId).toBe(
        leaveValue,
      );
      const [ensemble] = await db
        .select()
        .from(schema.ensemble)
        .where(eq(schema.ensemble.orgId, ORG_A));
      expect(
        await getAttendancePolicy(db, required(ensemble).id),
      ).toMatchObject({
        id: ladderId,
        name: 'Prior policy',
        scope: 'season',
        steps: [],
      });
      const preserved = await db
        .select({ value: rsvp.value, source: rsvp.source })
        .from(rsvp)
        .where(
          and(eq(rsvp.orgId, ORG_A), inArray(rsvp.source, ['self', 'admin'])),
        )
        .orderBy(rsvp.source);
      expect(preserved).toEqual([
        { source: 'admin', value: 'no' },
        { source: 'self', value: 'no' },
      ]);
    });
  },
);

function localExcused(f: Fixture, credit: string | null) {
  return {
    orgId: ORG_A,
    id: uuidv7(f.clock),
    name: 'Excused',
    category: 'excused',
    sortOrder: 17,
    credit,
    color: '#123456',
    flagInDebrief: true,
  };
}

async function configureLeaveValue(
  f: Fixture,
  client: Client,
  credit: string | null,
) {
  const db = drizzle({ client });
  const local = localExcused(f, credit);
  await asTenant(client, ORG_A, async () => {
    await db.insert(attendanceValueDef).values(local);
    await db
      .update(orgSettings)
      .set({ leaveAttendanceValueId: local.id })
      .where(eq(orgSettings.orgId, ORG_A));
  });
  return local;
}

dbTest(
  'Monday alone binds an unconfigured local Excused and preserves it on retry before setting leave',
  async ({ freshDb }) => {
    const f = await mondayFixture(freshDb, 'cantori');
    const client = await freshDb.app();
    const db = drizzle({ client });
    const local = localExcused(f, null);
    await asTenant(client, ORG_A, () =>
      db.insert(attendanceValueDef).values(local),
    );
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    // Simulate a batch boundary between binding the value and selecting it.
    const first = await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.op === 'attendance_value_def.upsert'),
    });
    const unchanged = { created: 0, updated: 0, unchanged: 1 };
    expect(first.entities.attendance_value_def).toEqual(unchanged);
    await asTenant(client, ORG_A, async () => {
      expect((await getOrgSettings(db)).leaveAttendanceValueId).toBeNull();
      const [binding] = await db
        .select()
        .from(externalRef)
        .where(
          and(
            eq(externalRef.orgId, ORG_A),
            eq(externalRef.sourceId, f.mondayId),
            eq(externalRef.externalType, 'import.attendance_value'),
            eq(externalRef.externalId, local.name),
          ),
        );
      expect(binding).toMatchObject({
        entityType: 'attendance_value_def',
        entityId: local.id,
      });
    });
    const retry = await f.commit(await f.map('job.import.commit'));
    expect(retry.entities.attendance_value_def).toEqual(unchanged);
    await asTenant(client, ORG_A, async () => {
      expect((await getOrgSettings(db)).leaveAttendanceValueId).toBe(local.id);
      expect(
        await db
          .select()
          .from(attendanceValueDef)
          .where(eq(attendanceValueDef.orgId, ORG_A)),
      ).toMatchObject([local]);
      const { domainEvent } = schema;
      const events = await db
        .select({ type: domainEvent.type })
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.orgId, ORG_A),
            inArray(domainEvent.type, [
              'attendance_value_def.defined',
              'attendance_value_def.changed',
              'org_settings.updated',
            ]),
          ),
        );
      expect(events).toEqual([{ type: 'org_settings.updated' }]);
    });
  },
);

dbTest(
  'Monday alone refuses to overwrite a renamed or incompatible binding while leave is unset',
  async ({ freshDb }) => {
    const f = await mondayFixture(freshDb, 'cantori');
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.op === 'attendance_value_def.upsert'),
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const tenant = eq(attendanceValueDef.orgId, ORG_A);
    for (const edit of [
      { name: 'Local leave' },
      { name: 'Excused', credit: '1.000' },
      { category: 'absent', credit: null },
    ]) {
      const edited = await asTenant(client, ORG_A, () =>
        db.update(attendanceValueDef).set(edit).where(tenant).returning(),
      );
      expect(edited).toHaveLength(1);
      await expect(f.commit(plan)).rejects.toMatchObject({
        code: 'commit_conflict',
      });
      await asTenant(client, ORG_A, async () => {
        expect((await getOrgSettings(db)).leaveAttendanceValueId).toBeNull();
        expect(
          await db.select().from(attendanceValueDef).where(tenant),
        ).toEqual(edited);
      });
    }
  },
);

dbTest(
  'Monday alone rechecks Excused between batches and preserves an independent admin leave selection',
  async ({ freshDb }) => {
    const f = await mondayFixture(freshDb, 'cantori');
    const pool = freshDb.appPool();
    const createValue = (name: string) =>
      runCommand(pool, adminContext(f), createAttendanceValueDefCommand, {
        name,
        category: 'excused',
        credit: null,
        color: '#123456',
      });
    const { attendanceValueDefId } = await createValue('Excused');
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.op === 'attendance_value_def.upsert'),
    });
    const settings = {
      ...plan,
      writes: plan.writes.filter((w) => w.op === 'org_settings.import'),
    };

    // Continue with the settings batch alone, without replaying the upsert.
    await runCommand(pool, adminContext(f), updateAttendanceValueDefCommand, {
      attendanceValueDefId,
      credit: '1.000',
    });
    await expect(f.commit(settings)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    await asTenant(client, ORG_A, async () => {
      expect((await getOrgSettings(db)).leaveAttendanceValueId).toBeNull();
      const { domainEvent } = schema;
      expect(
        await db
          .select({ type: domainEvent.type, source: domainEvent.source })
          .from(domainEvent)
          .where(
            and(
              eq(domainEvent.orgId, ORG_A),
              inArray(domainEvent.type, [
                'attendance_value_def.changed',
                'org_settings.updated',
              ]),
            ),
          ),
      ).toEqual([{ type: 'attendance_value_def.changed', source: 'admin' }]);
    });

    const choice = await createValue('Local leave');
    await runCommand(pool, adminContext(f), updateOrgSettingsCommand, {
      leaveAttendanceValueId: choice.attendanceValueDefId,
      absenceRounding: 'none',
    });
    await f.commit(settings);
    await asTenant(client, ORG_A, async () => {
      expect(await getOrgSettings(db)).toMatchObject({
        leaveAttendanceValueId: choice.attendanceValueDefId,
        absenceRounding: 'floor',
      });
      const [edited] = await db
        .select()
        .from(attendanceValueDef)
        .where(
          and(
            eq(attendanceValueDef.orgId, ORG_A),
            eq(attendanceValueDef.id, attendanceValueDefId),
          ),
        );
      expect(edited?.credit).toBe('1.000');
    });
  },
);

dbTest(
  'Cantori binds a retained Excused leave value without rewriting it on the first commit or replay',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      preset: 'cantori',
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const local = await configureLeaveValue(f, client, null);
    await snapshot(f, 1);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    const first = await f.commit(plan);
    expect(first.entities.attendance_value_def).toEqual({
      created: 4,
      updated: 0,
      unchanged: 1,
    });
    const retry = await f.map('job.import.commit');
    const replay = await f.commit(retry);
    expect(replay.entities.attendance_value_def).toEqual({
      created: 0,
      updated: 0,
      unchanged: 5,
    });
    await asTenant(client, ORG_A, async () => {
      expect((await getOrgSettings(db)).leaveAttendanceValueId).toBe(local.id);
      const [retained] = await db
        .select()
        .from(attendanceValueDef)
        .where(
          and(
            eq(attendanceValueDef.orgId, ORG_A),
            eq(attendanceValueDef.id, local.id),
          ),
        );
      expect(retained).toMatchObject(local);
      const [binding] = await db
        .select()
        .from(externalRef)
        .where(
          and(
            eq(externalRef.orgId, ORG_A),
            eq(externalRef.sourceId, f.cgId),
            eq(externalRef.externalType, 'import.attendance_value'),
            eq(externalRef.externalId, local.name),
          ),
        );
      expect(binding?.entityId).toBe(local.id);
      const { domainEvent } = schema;
      expect(
        await db
          .select()
          .from(domainEvent)
          .where(
            and(
              eq(domainEvent.orgId, ORG_A),
              eq(domainEvent.type, 'attendance_value_def.changed'),
            ),
          ),
      ).toEqual([]);
      // An admin edit after preview must also survive a stale retry.
      await db
        .update(attendanceValueDef)
        .set({ credit: '1.000' })
        .where(
          and(
            eq(attendanceValueDef.orgId, ORG_A),
            eq(attendanceValueDef.id, local.id),
          ),
        );
    });
    await expect(f.commit(retry)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
  },
);

function adminContext(f: Fixture, orgId = ORG_A) {
  return {
    ...timeContext(f.clock, null),
    orgId,
    requestId: uuidv7(f.clock),
    actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
    source: 'admin',
  } as const;
}

async function waitForImport(
  tx: CommandTx,
  lock: 'advisory' | 'transactionid',
) {
  const waiters = async () => {
    const { rows } = await tx.execute(sql`
      select 1 from pg_locks
      where locktype = ${lock} and not granted
        and pg_backend_pid() = any(pg_blocking_pids(pid))
    `);
    return rows;
  };
  await expect.poll(waiters, { timeout: 5000 }).toHaveLength(1);
}

for (const { credit, outcome } of [
  { credit: null, outcome: 'reuses a matching value' },
  { credit: '1.000', outcome: 'rejects an incompatible credit' },
]) {
  dbTest(
    `a retry ${outcome} when an admin concurrently selects the imported Excused value for leave`,
    async ({ freshDb }) => {
      const f = await peopleFixture(freshDb, undefined, {
        ...mapping,
        preset: 'cantori',
      });
      await snapshot(f, 1);
      const plan = await f.map();
      await f.review();
      await f.beginCommit();
      // The first batch bound all five definitions but hasn't set leave yet.
      const definitions = {
        ...plan,
        writes: plan.writes.filter(
          (w) => w.op === 'attendance_value_def.upsert',
        ),
      };
      await f.commit(definitions);
      const client = await freshDb.app();
      const db = drizzle({ client });
      const excused = and(
        eq(attendanceValueDef.orgId, ORG_A),
        eq(attendanceValueDef.name, 'Excused'),
      );
      const [local] = await asTenant(client, ORG_A, () =>
        db
          .update(attendanceValueDef)
          .set({ credit, color: '#123456', flagInDebrief: true, sortOrder: 17 })
          .where(excused)
          .returning(),
      );
      const id = required(local).id;
      const selected = Promise.withResolvers<undefined>();
      const selectLeave = defineCommand({
        ...updateOrgSettingsCommand,
        async handler(tx, ctx, input) {
          const result = await updateOrgSettingsCommand.handler(tx, ctx, input);
          // Keep the selection uncommitted until the retry waits for this org.
          selected.resolve(undefined);
          await waitForImport(tx, 'advisory');
          return result;
        },
      });
      const admin = runCommand(
        freshDb.appPool(),
        adminContext(f, ORG_A.toUpperCase()),
        selectLeave,
        { leaveAttendanceValueId: id },
      );
      const retry = selected.promise.then(() => f.commit(definitions));
      await Promise.all([
        expect(admin).resolves.toEqual({
          changed: ['leave_attendance_value_id'],
        }),
        credit === null
          ? expect(retry).resolves.toMatchObject({
              entities: {
                attendance_value_def: { created: 0, updated: 0, unchanged: 5 },
              },
            })
          : expect(retry).rejects.toMatchObject({ code: 'commit_conflict' }),
      ]);
      await asTenant(client, ORG_A, async () => {
        expect((await getOrgSettings(db)).leaveAttendanceValueId).toBe(id);
        expect(
          await db.select().from(attendanceValueDef).where(excused),
        ).toEqual([local]);
      });
    },
  );
}

dbTest(
  'rescheduling and changing event type can read the leave value while a waiting import uses the new event end',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      preset: 'cantori',
    });
    await snapshot(f, 1);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    // Excused is already configured and bound. The marks are still pending.
    await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.op !== 'attendance.import'),
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const [target] = await asTenant(client, ORG_A, () =>
      db
        .select({ id: event.id })
        .from(event)
        .where(and(eq(event.orgId, ORG_A), eq(event.title, 'Week 1'))),
    );
    const eventId = required(target).id;
    const [concert] = await asTenant(client, ORG_A, () =>
      db
        .select({ id: eventType.id })
        .from(eventType)
        .where(and(eq(eventType.orgId, ORG_A), eq(eventType.name, 'Concert'))),
    );
    const eventTypeId = required(concert).id;
    const endsAt = '2026-09-01T20:00:00Z';
    const moved = Promise.withResolvers<undefined>();
    const reschedule = defineCommand({
      ...updateEventCommand,
      async handler(tx, ctx, input) {
        const emit = tx.emit.bind(tx);
        tx.emit = async (change) => {
          await emit(change);
          // Hold the event before applyApprovedLeaves reads Excused FOR SHARE.
          if (change.type === 'event.changed') {
            moved.resolve(undefined);
            await waitForImport(tx, 'transactionid');
          }
        };
        return updateEventCommand.handler(tx, ctx, input);
      },
    });
    const [update, counts] = await Promise.all([
      runCommand(freshDb.appPool(), adminContext(f), reschedule, {
        eventId,
        eventTypeId,
        timing: {
          allDay: false,
          startsAt: '2026-09-01T18:00:00Z',
          endsAt,
        },
      }),
      moved.promise.then(() =>
        f.commit({
          ...plan,
          writes: plan.writes.filter(
            (w) =>
              w.op === 'attendance_value_def.upsert' ||
              w.op === 'attendance.import',
          ),
        }),
      ),
    ]);
    expect(update.scheduleChanged).toBe(true);
    expect(update.changed).toContain('event_type_id');
    expect(counts.entities.attendance_value_def?.unchanged).toBe(5);
    expect(counts.entities.attendance?.created).toBe(5);
    const [mark] = await asTenant(client, ORG_A, () =>
      db
        .select({ recordedAt: attendance.recordedAt })
        .from(attendance)
        .where(
          and(eq(attendance.orgId, ORG_A), eq(attendance.eventId, eventId)),
        ),
    );
    expect(mark?.recordedAt.toString()).toBe(endsAt);
  },
);

dbTest(
  'a different credit on the configured leave value blocks review until the name collision is resolved',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      preset: 'cantori',
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const { id } = await configureLeaveValue(f, client, '1.000');
    await snapshot(f, 1);
    const blocked = await f.map();
    const item = await review(f, 'attendance.values');
    expect(item).toMatchObject({
      blocking: true,
      status: 'pending',
      proposal: { conflictingLeaveValue: 'Excused' },
    });
    await expect(f.commit(blocked)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    const values = attendanceValues.value.parse(item.defaultValue);
    required(values.defs.find((def) => def.name === 'Excused')).name =
      'Imported Excused';
    await f.save([{ reviewItemId: item.id, value: ImportJson.parse(values) }]);
    const corrected = await f.map();
    await f.review();
    await f.beginCommit();
    await f.commit(corrected);
    await asTenant(client, ORG_A, async () => {
      expect((await getOrgSettings(db)).leaveAttendanceValueId).toBe(id);
      const [retained] = await db
        .select()
        .from(attendanceValueDef)
        .where(
          and(
            eq(attendanceValueDef.orgId, ORG_A),
            eq(attendanceValueDef.id, id),
          ),
        );
      expect(retained).toMatchObject({ name: 'Excused', credit: '1.000' });
    });
  },
);

dbTest(
  'a first admin policy committed while the Cantori import waits survives intact',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      preset: 'cantori',
    });
    await snapshot(f, 1);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.stage !== 'attendance'),
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const [ensemble] = await asTenant(client, ORG_A, () =>
      db.select().from(schema.ensemble).where(eq(schema.ensemble.orgId, ORG_A)),
    );
    const policy = {
      ...ATTENDANCE_POLICY_PRESETS.cantori,
      ensembleId: required(ensemble).id,
      name: 'Synthetic admin policy',
      steps: [{ name: 'Review', threshold: '8', guidance: '' }],
    };
    const written = Promise.withResolvers<undefined>();
    const admin = defineCommand({
      ...configureAttendancePolicyCommand,
      async handler(tx, ctx, input) {
        const result = await configureAttendancePolicyCommand.handler(
          tx,
          ctx,
          input,
        );
        written.resolve(undefined);
        // Release the first transaction only when the import is blocked on its policy lock.
        await waitForImport(tx, 'advisory');
        return result;
      },
    });
    const [created, counts] = await Promise.all([
      runCommand(freshDb.appPool(), adminContext(f), admin, policy),
      written.promise.then(() =>
        f.commit({
          ...plan,
          writes: plan.writes.filter((w) => w.stage === 'attendance'),
        }),
      ),
    ]);
    expect(created.changed).toBe(true);
    expect(counts.entities.attendance_policy).toEqual({
      created: 0,
      updated: 0,
      unchanged: 1,
    });
    await asTenant(client, ORG_A, async () => {
      expect(await getAttendancePolicy(db, policy.ensembleId)).toEqual({
        ...policy,
        id: created.ladderId,
      });
      const { domainEvent } = schema;
      expect(
        await db
          .select({ source: domainEvent.source })
          .from(domainEvent)
          .where(
            and(
              eq(domainEvent.orgId, ORG_A),
              eq(domainEvent.type, 'attendance_policy.configured'),
            ),
          ),
      ).toEqual([{ source: 'admin' }]);
    });
  },
);

dbTest(
  'a foreign attendance value reference fails closed and rolls back the batch',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    await snapshot(f, 1);
    const plan = await f.map();
    const client = await freshDb.app();
    const db = drizzle({ client });
    const id = uuidv7(f.clock);
    await asTenant(client, ORG_B, () =>
      db.insert(attendanceValueDef).values({
        orgId: ORG_B,
        id,
        name: 'Foreign',
        color: '#123456',
        category: 'present',
        sortOrder: 1,
        credit: '1.000',
      }),
    );
    await asTenant(client, ORG_A, () =>
      db.insert(externalRef).values({
        orgId: ORG_A,
        id: uuidv7(f.clock),
        sourceId: f.cgId,
        externalType: 'import.attendance_value',
        externalId: 'Present',
        entityType: 'attendance_value_def',
        entityId: id,
      }),
    );
    await f.review();
    await f.beginCommit();
    await expect(f.commit(plan)).rejects.toMatchObject({ code: 'not_found' });
    await asTenant(client, ORG_A, async () => {
      expect(
        await db.select().from(event).where(eq(event.orgId, ORG_A)),
      ).toEqual([]);
    });
    await asTenant(client, ORG_B, async () => {
      const [row] = await db
        .select()
        .from(attendanceValueDef)
        .where(eq(attendanceValueDef.orgId, ORG_B));
      expect(row?.name).toBe('Foreign');
    });
  },
);

type Cell = '1' | '0';
async function gridSnapshot(
  f: Fixture,
  rows: { forecast: Cell; mark: Cell }[],
  ambiguous = false,
) {
  const writer = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
  const date = '2026-10-31';
  for (const [i, name] of ['Rehearsal', 'Social Event'].entries()) {
    await writer.write('choirgenius.event_type', {
      typeId: String(i + 1),
      name,
    });
  }
  for (const eventKey of ['1', '2', '3']) {
    await writer.write('choirgenius.event', {
      eventKey,
      typeId: eventKey === '3' ? '2' : '1',
      title: 'Event ' + eventKey,
      date,
      derived: false,
      cancelled: eventKey === '2',
      startsAt: date + 'T13:00:00',
      endsAt: date + 'T16:00:00',
    });
  }
  for (const [index, { forecast, mark }] of rows.entries()) {
    const accountId = String(index + 1);
    const rowName = ambiguous ? 'Shared Name' : 'Singer ' + accountId;
    const row = {
      rowKey: fingerprint(rowName),
      ...(!ambiguous && { accountId }),
    };
    await writer.write('choirgenius.account', {
      accountId,
      displayName: rowName,
      emails: ['shared@example.test'],
      phones: [],
      roles: [],
      labels: [],
      subgroups: [],
    });
    // The connector gives two people sharing a display name the same rowKey.
    if (!ambiguous || index === 0)
      await writer.write('choirgenius.grid_row', {
        ...row,
        rowName,
        resolution: ambiguous ? 'ambiguous' : 'resolved',
      });
    await writer.write('choirgenius.forecast', {
      ...row,
      eventKey: '1',
      value: forecast,
    });
    await writer.write('choirgenius.attendance', {
      ...row,
      eventKey: '1',
      value: mark,
    });
    for (const eventKey of ['2', '3']) {
      await writer.write('choirgenius.attendance', {
        ...row,
        eventKey,
        value: index ? '0' : '1',
      });
    }
  }
  await writer.close();
}

dbTest(
  'applied grid writes return the persisted IDs without a separate ID lookup on insert or update',
  async ({ freshDb }) => {
    const cells: {
      type: string;
      id: string;
      outcome: string;
      lookups: number;
    }[] = [];
    const writers = mapping.writers.map((writer): EntityWriter<unknown> => {
      if (writer.op !== 'rsvp.import' && writer.op !== 'attendance.import')
        return writer;
      const table = writer.op === 'rsvp.import' ? rsvp : attendance;
      return {
        ...writer,
        async write(tx, ctx, args) {
          const select = vi.spyOn(tx, 'select');
          try {
            const result = await writer.write(tx, ctx, args);
            const lookups = select.mock.calls.filter((call) => {
              const fields = call.at(0); // select() has no projection argument.
              return (
                fields?.id === table.id && Object.keys(fields).length === 1
              );
            }).length;
            cells.push({ type: writer.entityType, ...result, lookups });
            return result;
          } finally {
            select.mockRestore();
          }
        },
      };
    });
    const f = await peopleFixture(freshDb, undefined, { ...mapping, writers });
    const commit = async (value: Cell) => {
      await gridSnapshot(f, [{ forecast: value, mark: value }]);
      const plan = await f.map();
      await f.review();
      await f.beginCommit();
      return f.commit(plan);
    };
    await f.nextRun(await commit('1'));
    await commit('0');
    const client = await freshDb.app();
    const db = drizzle({ client });
    await asTenant(client, ORG_A, async () => {
      for (const [type, table] of [
        ['rsvp', rsvp],
        ['attendance', attendance],
      ] as const) {
        const rows = await db
          .select({ id: table.id })
          .from(table)
          .where(eq(table.orgId, ORG_A));
        expect(rows).toHaveLength(1);
        const { id } = required(rows[0]);
        expect(cells.filter((cell) => cell.type === type)).toEqual([
          { type, id, outcome: 'created', lookups: 0 },
          { type, id, outcome: 'updated', lookups: 0 },
        ]);
      }
    });
  },
);

dbTest(
  'merged accounts expose conflicting forecasts and marks for review, ignoring untracked and cancelled marks',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    const first = { forecast: '1', mark: '1' } as const;
    await gridSnapshot(f, [first, first]);
    await f.map();
    const item = async (kind: string) =>
      required((await f.items()).find((i) => i.kind === kind));
    await f.review();
    await f.save([
      { reviewItemId: (await item('identity.shared_email')).id, value: 'same' },
    ]);
    await f.map();
    await f.review();
    const keys = ['1', '2'].map((id) => ({
      sourceId: f.cgId,
      type: 'cg.account',
      id,
    }));
    await f.save([
      { reviewItemId: (await item('identity.partition')).id, value: [keys] },
    ]);
    const consistent = await f.map();
    expect(
      consistent.counts.reviews['attendance.unresolved_row'],
    ).toBeUndefined();
    expect((await review(f, 'attendance.skipped')).proposal).toEqual({
      cancelled: 2,
      untracked: 2,
    });
    expect(
      consistent.writes.filter((w) => w.op === 'attendance.import'),
    ).toHaveLength(1);
    expect(
      consistent.writes.filter((w) => w.op === 'rsvp.import'),
    ).toHaveLength(1);

    for (const second of [
      { forecast: '0', mark: '1' },
      { forecast: '1', mark: '0' },
    ] as const) {
      await gridSnapshot(f, [first, second]);
      const blocked = await f.map();
      expect(blocked.counts.reviews['attendance.unresolved_row']?.pending).toBe(
        2,
      );
      expect(blocked.writes.filter((w) => w.key === null)).toEqual([]);
      await expect(f.commit(blocked)).rejects.toMatchObject({
        code: 'commit_conflict',
      });
    }
    const conflicts = (await f.items()).filter(
      (r) => r.kind === 'attendance.unresolved_row',
    );
    for (const row of conflicts) {
      expect(row).toMatchObject({
        blocking: true,
        proposal: { conflict: true, resolution: 'resolved' },
      });
    }
    await f.review();
    const keep = { action: 'assign', clusterKey: required(keys[0]) };
    await f.save(
      conflicts.map(({ id }) => ({ reviewItemId: id, value: keep })),
    );
    expect(
      (await f.map()).counts.reviews['attendance.unresolved_row']?.pending,
    ).toBe(2);
    await f.review();
    await f.save([
      {
        reviewItemId: (
          await review(f, 'attendance.unresolved_row', fingerprint('Singer 1'))
        ).id,
        value: { action: 'drop' },
      },
      {
        reviewItemId: (
          await review(f, 'attendance.unresolved_row', fingerprint('Singer 2'))
        ).id,
        value: keep,
      },
    ]);
    const corrected = await f.map();
    expect(
      corrected.writes.filter((w) => w.op === 'attendance.import'),
    ).toMatchObject([
      {
        refs: { orgPersonId: keys[0], attendanceValueDefId: { id: 'Absent' } },
      },
    ]);
    await f.review();
    await f.beginCommit();
    expect((await f.commit(corrected)).entities.attendance?.created).toBe(1);
  },
);

dbTest(
  'contradictory cells under one ambiguous row key are reviewable and cannot be guessed on assignment',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    await gridSnapshot(
      f,
      [
        { forecast: '1', mark: '1' },
        { forecast: '0', mark: '0' },
      ],
      true,
    );
    const plan = await f.map();
    const row = await review(
      f,
      'attendance.unresolved_row',
      fingerprint('Shared Name'),
    );
    expect(row).toMatchObject({
      status: 'defaulted',
      defaultValue: { action: 'drop' },
      proposal: { resolution: 'ambiguous', conflict: true, cellCount: 8 },
    });
    expect(plan.writes.filter((w) => w.key === null)).toEqual([]);
    await f.review();
    await f.save([
      {
        reviewItemId: row.id,
        value: {
          action: 'assign',
          clusterKey: { sourceId: f.cgId, type: 'cg.account', id: '1' },
        },
      },
    ]);
    const invalid = await f.map();
    expect(invalid.counts.reviews['attendance.unresolved_row']?.pending).toBe(
      1,
    );
    expect(invalid.writes.filter((w) => w.key === null)).toEqual([]);
    await f.review();
    await f.save([{ reviewItemId: row.id, value: { action: 'drop' } }]);
    expect((await f.map()).writes).toEqual(plan.writes);
  },
);

dbTest(
  'retrying the same mark before and after event end preserves its initial clamp and emits only once',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    await gridSnapshot(f, [{ forecast: '1', mark: '1' }]);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    const first = Temporal.Instant.from('2026-10-31T18:00:00Z');
    const now = vi.spyOn(f.clock, 'now').mockReturnValue(first);
    try {
      expect((await f.commit(plan)).entities.attendance?.created).toBe(1);
      for (const minutes of [5, 125]) {
        now.mockReturnValue(first.add({ minutes }));
        expect((await f.commit(plan)).entities.attendance).toEqual({
          created: 0,
          updated: 0,
          unchanged: 1,
        });
      }
    } finally {
      now.mockRestore();
    }
    const client = await freshDb.app();
    const db = drizzle({ client });
    await asTenant(client, ORG_A, async () => {
      const [mark] = await db
        .select({ at: attendance.recordedAt, end: event.endsAt })
        .from(attendance)
        .innerJoin(
          event,
          and(
            eq(event.orgId, attendance.orgId),
            eq(event.id, attendance.eventId),
          ),
        )
        .where(eq(attendance.orgId, ORG_A));
      expect(mark?.end.toString()).toBe('2026-10-31T20:00:00Z');
      expect(mark?.at.equals(first)).toBe(true);
      const { domainEvent } = schema;
      expect(
        await db
          .select({ type: domainEvent.type })
          .from(domainEvent)
          .where(
            and(
              eq(domainEvent.orgId, ORG_A),
              eq(domainEvent.type, 'attendance.recorded'),
            ),
          ),
      ).toHaveLength(1);
    });
  },
);
