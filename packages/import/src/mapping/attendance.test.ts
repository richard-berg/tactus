import { Temporal } from '@tactus/clock';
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
  stepFor,
} from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, vi } from 'vitest';
import { fingerprint } from '../framework/index.ts';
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
