import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import { runCommand, updateEventCommand } from '@tactus/commands';
import { effectiveWeight, schema, uuidv7 } from '@tactus/db';
import {
  ChoirGeniusRecords,
  MondayRecords,
  type ChoirGeniusEvent,
  type ChoirGeniusEventType,
} from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_B_EVENT_TYPES,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { fingerprint, type MappingResult } from '../framework/index.ts';
import {
  peopleStages,
  peopleWriters,
  scheduleStage,
  scheduleWriters,
} from './index.ts';
import { required } from './people.ts';
import { peopleFixture } from './testing.ts';

type Fixture = Awaited<ReturnType<typeof peopleFixture>>;
const mapping = {
  stages: [...peopleStages, scheduleStage],
  writers: [...peopleWriters, ...scheduleWriters],
};

const rehearsal = { typeId: '1', name: 'Rehearsal' };
const concert = { typeId: '2', name: 'Concert' };
const retreat: ChoirGeniusEvent = {
  eventKey: '10',
  typeId: '1',
  title: 'Fall Retreat',
  date: '2026-10-01',
  derived: true,
};
const performance: ChoirGeniusEvent = {
  eventKey: '11',
  typeId: '2',
  title: 'Concert',
  date: '2026-10-31',
  derived: true,
};

async function snapshot(
  f: Fixture,
  events: ChoirGeniusEvent[],
  types: ChoirGeniusEventType[] = [rehearsal, concert],
) {
  const writer = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
  for (const type of types) await writer.write('choirgenius.event_type', type);
  for (const event of events) await writer.write('choirgenius.event', event);
  await writer.close();
}

async function item(f: Fixture, kind: string, id = 'default') {
  return required(
    (await f.items()).find(
      (r) => r.kind === 'schedule.' + kind && r.subjectKey.endsWith('/' + id),
    ),
  );
}
function events(plan: MappingResult) {
  return plan.writes.filter((w) => w.op === 'event.upsert');
}

dbTest(
  'CG-only clusters respect seven-day and season boundaries, reviewed exclusions and calendar gaps',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    const records = [
      { ...performance, eventKey: '21', date: '2026-08-31' },
      { ...performance, eventKey: '22', date: '2026-09-01' },
      { ...performance, eventKey: '23', date: '2026-09-08' },
      { ...performance, eventKey: '24', date: '2026-09-16' },
      retreat,
      performance,
      {
        ...retreat,
        eventKey: '25',
        date: '2026-11-01',
        title: 'RETREAT day 2',
      },
    ];
    await snapshot(f, records);
    const initial = await f.map();
    await snapshot(f, records.toReversed(), [concert, rehearsal]);
    expect(await f.map()).toEqual(initial);
    expect(
      initial.writes
        .filter((w) => w.op === 'production.upsert')
        .map((w) => w.key?.id),
    ).toEqual(['21', '22', '24', '11']);
    expect(events(initial).map((w) => w.refs?.productionId?.id)).toEqual([
      '21',
      '22',
      '22',
      '24',
      '11',
      '11',
      undefined,
    ]);
    for (const write of events(initial))
      expect(write.input).toMatchObject({ weightOverride: null });
    expect(await item(f, 'unplaced_events')).toMatchObject({
      proposal: { count: 1 },
    });
    const first = await item(f, 'production', '22');
    const last = await item(f, 'production', '11');
    expect(last.proposal).toMatchObject({
      season: '2026-27',
      source: 'choirgenius',
      events: [
        {
          date: retreat.date,
          title: retreat.title,
          type: rehearsal.name,
          weight: '1.00',
        },
        {
          date: performance.date,
          title: performance.title,
          type: concert.name,
          weight: '1.00',
        },
      ],
    });
    const season = required(
      (await f.items()).find(
        (row) =>
          row.kind === 'structure.season' &&
          row.subjectKey.endsWith('/2026-27'),
      ),
    );
    await f.review();
    await f.save([
      {
        reviewItemId: first.id,
        value: { include: false, kind: 'cycle', name: 'Dropped' },
      },
      {
        reviewItemId: last.id,
        value: { include: false, kind: 'cycle', name: 'Dropped' },
      },
      {
        reviewItemId: season.id,
        value: {
          name: 'Revised',
          startsOn: '2026-09-02',
          endsOn: '2027-08-31',
        },
      },
    ]);
    const excluded = await f.map();
    expect(events(excluded).map((w) => w.refs?.productionId?.id)).toEqual([
      '21',
      undefined,
      '23',
      '24',
      undefined,
      undefined,
      undefined,
    ]);
    expect((await item(f, 'unplaced_events')).proposal).toEqual({ count: 4 });
    // Changing the calendar changed the cluster key. Exclude the new first cluster too.
    await f.review();
    await f.save([
      {
        reviewItemId: (await item(f, 'production', '23')).id,
        value: { include: false, kind: 'cycle', name: 'Drop new cluster' },
      },
    ]);
    const revised = await f.map();
    expect((await item(f, 'production', '23')).proposal).toMatchObject({
      season: 'Revised',
      events: [],
    });
    expect((await item(f, 'production', '24')).proposal).toMatchObject({
      season: 'Revised',
      events: [
        { date: '2026-09-08', type: 'Concert' },
        { date: '2026-09-16', type: 'Concert' },
      ],
    });
    expect(
      revised.writes
        .filter((w) => w.op === 'production.upsert')
        .map((w) => w.key?.id),
    ).toEqual(['21', '24']);
    expect(events(revised)[2]?.refs?.productionId?.id).toBe('24');
  },
);

dbTest(
  'an overnight performance stays confirmed until it ends without extending the placement window',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      firstStartedAt: Temporal.Instant.from('2026-10-31T04:30Z'),
    });
    const records = [
      { ...performance, eventKey: '20', date: '2026-10-01' },
      {
        ...performance,
        date: '2026-10-30',
        startsAt: '2026-10-30T23:30',
        endsAt: '2026-10-31T01:30',
      },
      // A later start in the same cluster has already finished.
      {
        ...performance,
        eventKey: '21',
        date: '2026-10-30',
        startsAt: '2026-10-30T23:50',
        endsAt: '2026-10-31T00:20',
      },
      { ...retreat, date: '2026-10-31' },
      { ...performance, eventKey: '22', date: '2026-11-10' },
    ];
    const productions = (plan: MappingResult) =>
      plan.writes.filter((w) => w.op === 'production.upsert');
    await snapshot(f, records);
    const during = await f.map();
    expect(productions(during)).toMatchObject([
      { key: { id: '20' }, input: { state: 'completed' } },
      { key: { id: '11' }, input: { state: 'confirmed' } },
      { key: { id: '22' }, input: { state: 'confirmed' } },
    ]);
    expect(events(during)[1]?.input).toMatchObject({
      timing: {
        startsAt: '2026-10-31T03:30:00Z',
        endsAt: '2026-10-31T05:30:00Z',
      },
    });
    expect(events(during).map((w) => w.refs?.productionId?.id)).toEqual([
      '20',
      '11',
      '11',
      '22',
      '22',
    ]);
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(during));
    await snapshot(f, records);
    const after = await f.map();
    expect(productions(after)[1]?.input).toMatchObject({ state: 'completed' });
    expect(events(after)).toEqual(events(during));
    await f.review();
    await f.beginCommit();
    expect((await f.commit(after)).entities.production).toEqual({
      created: 0,
      updated: 1,
      unchanged: 2,
    });
  },
);

dbTest(
  'a timed finale is past at its end instant while an all-day finale remains current',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      firstStartedAt: Temporal.Instant.from('2026-10-31T04:30Z'),
    });
    const timed = {
      ...performance,
      startsAt: '2026-10-31T00:10',
      endsAt: '2026-10-31T00:30',
    };
    for (const [event, state] of [
      [timed, 'completed'],
      [{ ...timed, endsAt: '2026-10-31T00:30:01' }, 'confirmed'],
      [performance, 'confirmed'],
    ] as const) {
      await snapshot(f, [event]);
      const plan = await f.map();
      expect(
        plan.writes.find((w) => w.op === 'production.upsert')?.input,
      ).toMatchObject({ state });
    }
  },
);

dbTest(
  'schedule decisions and commit retries retain the reviewed zone and the run’s local date',
  async ({ freshDb }) => {
    // October 30 in New York, October 31 in UTC and at the worker clock.
    const f = await peopleFixture(freshDb, undefined, {
      ...mapping,
      firstStartedAt: SYNTHETIC_NOW.subtract({ hours: 10 }),
    });
    await snapshot(f, [
      { ...retreat, startsAt: '2026-10-01T19:00', endsAt: '2026-10-01T21:00' },
      { ...performance, date: '2026-10-30' },
    ]);
    const preview = await f.map();
    expect(events(preview)[0]?.input).toMatchObject({
      timing: {
        startsAt: '2026-10-01T23:00:00Z',
        timeZone: 'America/New_York',
      },
    });
    expect(
      preview.writes.find((w) => w.op === 'production.upsert')?.input,
    ).toMatchObject({ state: 'confirmed' });
    const rules = await item(f, 'weight_rules');
    await f.review();
    await f.updateOrg('Changed during review', 'UTC');
    await f.save([{ reviewItemId: rules.id, value: rules.defaultValue }]);
    const approved = await f.map();
    expect(approved.writes).toEqual(preview.writes);
    await f.review();
    await f.beginCommit();
    await f.commit({
      ...approved,
      writes: approved.writes.filter((w) => w.op !== 'event.upsert'),
    });
    await f.updateOrg('Changed during commit', 'Europe/London');
    const retry = await f.map('job.import.commit');
    expect(retry.writes).toEqual(approved.writes);
    expect(retry.reviewRevision).toBe(approved.reviewRevision);
    expect((await f.commit(retry)).entities.event?.created).toBe(2);
  },
);

dbTest(
  'retry leaves a local call untouched and a reschedule keeps it at the new start',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    const client = await freshDb.app();
    const db = drizzle({ client });
    const { event, domainEvent } = schema;
    async function stored() {
      const [row] = await asTenant(client, ORG_A, () =>
        db.select().from(event).where(eq(event.orgId, ORG_A)),
      );
      return required(row);
    }
    const timed = {
      ...retreat,
      startsAt: '2026-10-01T19:00',
      endsAt: '2026-10-01T21:00',
    };
    await snapshot(f, [timed]);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    await f.commit(plan);

    const original = await stored();
    const callAt = '2026-10-01T22:30:00Z';
    const edit = new FixedClock(SYNTHETIC_NOW.add({ minutes: 1 }));
    await runCommand(
      freshDb.appPool(),
      {
        ...timeContext(edit, null),
        orgId: ORG_A,
        actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
        source: 'admin',
        requestId: uuidv7(edit),
      },
      updateEventCommand,
      {
        eventId: original.id,
        timing: {
          allDay: false,
          startsAt: original.startsAt.toString(),
          endsAt: original.endsAt.toString(),
          callAt,
        },
      },
    );
    const retry = await f.commit(await f.map('job.import.commit'));
    expect(retry.entities.event).toEqual({
      created: 0,
      updated: 0,
      unchanged: 1,
    });
    const unchanged = await stored();
    expect(unchanged.callAt?.toString()).toBe(callAt);
    expect(unchanged.scheduleChangedAt?.toString()).toBe(edit.now().toString());
    const changes = () =>
      asTenant(client, ORG_A, () =>
        db
          .select({ payload: domainEvent.payload })
          .from(domainEvent)
          .where(
            and(
              eq(domainEvent.orgId, ORG_A),
              eq(domainEvent.source, 'import'),
              eq(domainEvent.type, 'event.changed'),
            ),
          ),
      );
    expect(await changes()).toEqual([]);

    await f.nextRun(retry);
    // 18:30 in New York is the existing call instant.
    await snapshot(f, [{ ...timed, startsAt: '2026-10-01T18:30' }]);
    const moved = await f.map();
    await f.review();
    await f.beginCommit();
    expect((await f.commit(moved)).entities.event?.updated).toBe(1);
    const rescheduled = await stored();
    expect(rescheduled.callAt?.toString()).toBe(callAt);
    expect(rescheduled.scheduleChangedAt?.toString()).toBe(
      SYNTHETIC_NOW.toString(),
    );
    expect(await changes()).toEqual([
      {
        payload: {
          eventId: original.id,
          changedFields: ['starts_at'],
          scheduleChanged: true,
        },
      },
    ]);
  },
);

dbTest(
  'a literal admin weight rule, explicit status, local all-day dates and existing production states survive retry and replay',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    const client = await freshDb.app();
    const db = drizzle({ client });
    const { event, eventType, production, domainEvent } = schema;
    const state = () =>
      asTenant(client, ORG_A, () =>
        db
          .select({
            id: event.id,
            title: event.title,
            production: event.productionId,
            status: event.status,
            weight: effectiveWeight(event, eventType),
            override: event.weightOverride,
            date: event.startDate,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
          })
          .from(event)
          .innerJoin(
            eventType,
            and(
              eq(eventType.orgId, ORG_A),
              eq(eventType.id, event.eventTypeId),
            ),
          )
          .where(eq(event.orgId, ORG_A))
          .orderBy(event.title),
      );
    const states = () =>
      asTenant(client, ORG_A, () =>
        db
          .select({ state: production.state })
          .from(production)
          .where(eq(production.orgId, ORG_A)),
      );
    const source = {
      ...retreat,
      title: 'A [.*] <b>Retreat</b>',
      date: '2026-10-29',
      cancelled: true,
    };
    await snapshot(f, [source, performance]);
    const initial = await f.map();
    expect(events(initial)[0]?.input).toMatchObject({
      weightOverride: null,
      status: 'cancelled',
    });
    expect(await item(f, 'production', '11')).toMatchObject({
      defaultValue: { name: 'Concert Oct 2026', kind: 'cycle', include: true },
      fingerprint: fingerprint({
        title: 'Concert',
        startsOn: performance.date,
        endsOn: performance.date,
      }),
    });
    const rules = await item(f, 'weight_rules');
    expect(rules).toMatchObject({
      defaultValue: { rules: [] },
      fingerprint: fingerprint('generic'),
    });
    await f.review();
    for (const rule of [
      { titleContains: ' ', weight: 2 },
      { titleContains: '+', weight: 1.001 },
      { titleContains: 'a', weight: -1 },
    ]) {
      await expect(
        f.save([{ reviewItemId: rules.id, value: { rules: [rule] } }]),
      ).rejects.toMatchObject({ code: 'invalid_value' });
    }
    await f.save([
      {
        reviewItemId: rules.id,
        value: {
          rules: [
            { titleContains: '[.*]', weight: 2.75 },
            { titleContains: 'retreat', weight: 0 },
          ],
        },
      },
    ]);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    await f.commit({
      ...plan,
      writes: plan.writes.filter((w) => w.op !== 'event.upsert'),
    });
    const retry = await f.map('job.import.commit');
    expect(retry.writes).toEqual(plan.writes);
    expect(retry.reviewRevision).toBe(plan.reviewRevision);
    const counts = await f.commit(retry);
    expect(counts.entities.production).toEqual({
      created: 0,
      updated: 0,
      unchanged: 1,
    });
    expect(counts.entities.event?.created).toBe(2);
    expect(await states()).toEqual([{ state: 'confirmed' }]);
    const [day, show] = await state();
    expect(day).toMatchObject({
      title: source.title,
      status: 'cancelled',
      weight: '2.75',
      override: '2.75',
    });
    expect(day?.date?.toString()).toBe(source.date);
    expect(day?.startsAt.toString()).toBe('2026-10-29T04:00:00Z');
    expect(day?.endsAt.toString()).toBe('2026-10-30T04:00:00Z');
    expect(show).toMatchObject({
      status: 'scheduled',
      weight: '1.00',
      override: null,
    });
    expect(day?.production).toBe(show?.production);

    await f.nextRun(counts);
    const earlier = { ...performance, date: '2026-10-30', cancelled: true };
    await snapshot(f, [{ ...source, cancelled: false }, earlier]);
    await f.map();
    expect((await item(f, 'weight_rules')).status).toBe('decided');
    await f.review();
    await f.save([
      {
        reviewItemId: (await item(f, 'weight_rules')).id,
        value: { rules: [] },
      },
      {
        reviewItemId: (await item(f, 'event_type', '1')).id,
        value: {
          name: 'Practice',
          color: '#ABCDEF',
          tracksAttendance: false,
          defaultWeight: 1.5,
          productionRole: 'standalone',
        },
      },
    ]);
    const edited = await f.map();
    await f.review();
    await f.beginCommit();
    const changed = await f.commit(edited);
    expect(changed.entities.production?.updated).toBe(1);
    expect(changed.entities.event_type?.updated).toBe(1);
    expect(changed.entities.event?.updated).toBe(2);
    expect(await states()).toEqual([{ state: 'completed' }]);
    expect(await state()).toMatchObject([
      {
        id: day?.id,
        production: null,
        status: 'scheduled',
        weight: '1.50',
        override: null,
      },
      { id: show?.id, production: show?.production, status: 'cancelled' },
    ]);
    const emitted = await asTenant(client, ORG_A, () =>
      db
        .select({ type: domainEvent.type })
        .from(domainEvent)
        .where(
          and(eq(domainEvent.orgId, ORG_A), eq(domainEvent.source, 'import')),
        ),
    );
    expect(emitted.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'event.cancelled',
        'event.changed',
        'production.state_changed',
        'event_type.changed',
      ]),
    );

    await f.nextRun(changed);
    await snapshot(f, [source, { ...performance, date: '2026-11-01' }]);
    const later = await f.map();
    await f.review();
    await f.beginCommit();
    expect((await f.commit(later)).entities.production?.updated).toBe(1);
    expect(await states()).toEqual([{ state: 'completed' }]);
    expect((await state())[1]?.status).toBe('cancelled');
  },
);

dbTest(
  'a missing CG type and conflicting saved names block the preview without leaking invalid source data',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    await snapshot(f, [retreat], []);
    const initial = await f.map();
    expect(await item(f, 'event_type', '1')).toMatchObject({
      status: 'pending',
      proposal: { name: null },
    });
    await expect(f.commit(initial)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await snapshot(f, [retreat], [rehearsal]);
    await f.map();
    await f.review();
    await f.save([
      {
        reviewItemId: (await item(f, 'event_type', '1')).id,
        value: {
          name: 'Concert',
          color: '#123456',
          tracksAttendance: true,
          defaultWeight: 2,
          productionRole: 'performance',
        },
      },
    ]);
    await snapshot(f, [retreat, performance]);
    expect((await f.map()).counts.reviews['schedule.event_type']?.pending).toBe(
      2,
    );
    expect((await item(f, 'event_type', '1')).proposal).toMatchObject({
      conflictingTarget: { name: 'Concert' },
    });
    const text = canary('invalid-event');
    await snapshot(f, [
      { ...retreat, title: text, startsAt: retreat.date + 'T01:00:00' },
    ]);
    const error: unknown = await f.map().catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'unexpected_response' });
    expectNoCanaries(error, [text]);
  },
);

dbTest(
  'schedule mapping rejects unstorable titles and names before review without exposing source text',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1', mapping);
    const text = canary('invalid-schedule');
    async function rejected() {
      const error: unknown = await f.map().catch((error: unknown) => error);
      expect(error).toMatchObject({ code: 'unexpected_response' });
      expectNoCanaries(error, [text]);
      expect(await f.items()).toEqual([]);
    }
    await f.snapshot.writer(f.mondayId, MondayRecords).close();
    for (const title of [text + '\0day', text + '\ud800day']) {
      await snapshot(f, [{ ...retreat, title }]);
      await rejected();
      await snapshot(f, [retreat], [{ ...rehearsal, name: title }]);
      await rejected();
    }
    await snapshot(f, [retreat]);
    const monday = f.snapshot.writer(f.mondayId, MondayRecords);
    await monday.write('monday.board', {
      boardId: '1',
      name: 'Roster 2026-27',
      seasonLabel: '2026-27',
      state: 'active',
      role: 'roster',
      groups: [],
      statusColumns: [],
      cycles: [
        { columnId: '1', title: text + '\0show', endsOn: performance.date },
      ],
    });
    await monday.close();
    await rejected();
  },
);

dbTest(
  'a foreign event type binding fails as not found and rolls back the batch',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, undefined, mapping);
    const client = await freshDb.app();
    const db = drizzle({ client });
    const id = ORG_B_EVENT_TYPES.rehearsal;
    await asTenant(client, ORG_B, () =>
      db.insert(schema.eventType).values({
        orgId: ORG_B,
        id,
        name: 'Foreign',
        color: '#aabbcc',
        tracksAttendance: false,
        defaultWeight: '0.00',
        defaultInvitationMode: 'rsvp',
      }),
    );
    await asTenant(client, ORG_A, () =>
      db.insert(schema.externalRef).values({
        orgId: ORG_A,
        id: uuidv7(f.clock),
        sourceId: f.cgId,
        externalType: 'cg.event_type',
        externalId: rehearsal.typeId,
        entityType: 'event_type',
        entityId: id,
      }),
    );
    await snapshot(f, [retreat], [rehearsal]);
    const plan = await f.map();
    await f.review();
    await f.beginCommit();
    await expect(f.commit(plan)).rejects.toMatchObject({ code: 'not_found' });
    await asTenant(client, ORG_A, async () => {
      expect(
        await db
          .select()
          .from(schema.ensemble)
          .where(eq(schema.ensemble.orgId, ORG_A)),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(schema.event)
          .where(eq(schema.event.orgId, ORG_A)),
      ).toEqual([]);
    });
    await asTenant(client, ORG_B, async () => {
      expect(
        await db
          .select({ name: schema.eventType.name })
          .from(schema.eventType)
          .where(eq(schema.eventType.orgId, ORG_B)),
      ).toEqual([{ name: 'Foreign' }]);
    });
  },
);
