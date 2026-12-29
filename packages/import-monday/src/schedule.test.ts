import { schema, sensitiveColumns } from '@tactus/db';
import { ChoirGeniusRecords, MondayRecords } from '@tactus/domain';
import {
  choirGeniusConnector,
  defineStage,
  fingerprint,
  peopleStages,
  peopleWriters,
  scheduleStage,
  scheduleWriters,
  type ScheduleResult,
} from '@tactus/import';
import {
  fakeCg,
  peopleFixture,
  renderChoirGeniusSchedule,
} from '@tactus/import/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { generateOrg } from '@tactus/synthetic';
import { dbTest } from '@tactus/test-db';
import { asTenant, ORG_A } from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { fakeMonday } from './fixtures/fake-monday.ts';
import { renderMonday } from './fixtures/render.ts';
import { mondayConnector } from './index.ts';

function required<T>(value: T | undefined): T {
  if (value === undefined)
    throw new Error('Missing synthetic schedule fixture');
  return value;
}

function scenario() {
  const org = generateOrg({ seed: 'hybrid-schedule', shape: 'tiny' });
  const monday = renderMonday(org);
  const board = required(
    monday.boards.find((b) => b.name === 'Roster 2026-27'),
  );
  const template = required(board.columns.find((c) => c.id === 'cycle_0'));
  board.columns = [
    ...board.columns.filter((c) => !c.id.startsWith('cycle_')),
    { ...template, id: 'two', title: 'Winter Nov 19-20, 2026' },
    { ...template, id: 'one', title: 'Autumn Oct 10, 2026' },
    { ...template, id: 'gig', title: 'Gig Oct 20, 2026' },
  ];
  monday.boards = [board];

  const schedule = renderChoirGeniusSchedule(org);
  schedule.types.push(
    { value: 950007, label: 'Public Workshop' },
    { value: 950008, label: 'Studio' },
  );
  function event(
    id: string,
    type: string,
    date: string,
    title = type,
    start = '19:00:00',
    end = '20:30:00',
  ) {
    return {
      id,
      type: String(
        required(schedule.types.find((t) => t.label === type)).value,
      ),
      title,
      start: date + ' ' + start,
      end: date + ' ' + end,
    };
  }
  schedule.events = [
    event('1', 'Concert', '2025-11-01', 'Opening'),
    event('2', 'Concert', '2025-11-05'),
    event('3', 'Rehearsal', '2025-11-06'),
    event('4', 'Gig', '2025-11-26'),
    event('5', 'Social Event', '2025-11-18'),
    event('6', 'Rehearsal', '2026-09-01', 'Fall Retreat'),
    event('7', 'Rehearsal', '2026-10-10'),
    event('8', 'Concert', '2026-10-10'),
    event('9', 'Rehearsal', '2026-10-11', 'RETREAT day 2'),
    event('10', 'Gig', '2026-10-20'),
    event('11', 'Rehearsal', '2026-10-20'),
    event('12', 'Rehearsal', '2026-10-21'),
    event('13', 'Studio', '2026-11-01', 'Clock change', '00:30:00', '03:30:00'),
    event('14', 'Meeting', '2026-11-01', 'Whole day', '00:00:00', '23:59:00'),
    event('15', 'Concert', '2026-11-20'),
    event('16', 'Rehearsal', '2026-11-21'),
  ];
  return { board, monday, schedule, event };
}

dbTest(
  'rendered sources combine historical CG clusters and reviewed Monday windows, then replay the profile with a new event',
  async ({ freshDb }) => {
    const { board, monday, schedule, event } = scenario();
    let data: ScheduleResult | undefined;
    const downstream = defineStage({
      name: 'downstream',
      after: ['schedule'],
      kinds: [],
      run(input) {
        data = input.prior<ScheduleResult>('schedule');
        return Promise.resolve({ writes: [] });
      },
    });
    const f = await peopleFixture(freshDb, monday.workspaceId, {
      preset: 'cantori',
      stages: [...peopleStages, scheduleStage, downstream],
      writers: [...peopleWriters, ...scheduleWriters],
    });
    const token = canary('token');
    const password = canary('password');
    const logs = captureLogs();
    const log = createLogger({
      clock: f.clock,
      policy: redactionPolicy(sensitiveColumns(schema)),
      destination: logs.destination,
    });
    async function fetch() {
      const cg = fakeCg({ schedule, password });
      const writer = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
      await choirGeniusConnector.fetch(
        { ...cg.ctx, clock: f.clock, log, progress: () => {} },
        writer,
      );
      await writer.close();
      const fake = fakeMonday(monday, { clock: f.clock, token });
      const boards = f.snapshot.writer(f.mondayId, MondayRecords);
      await mondayConnector.fetch(
        {
          config: f.config,
          credentials: { token },
          signal: new AbortController().signal,
          clock: f.clock,
          http: fake.http,
          log,
          sleep: () => Promise.resolve(),
          progress: () => {},
        },
        boards,
      );
      await boards.close();
    }
    await fetch();
    const preview = await f.map();
    expect(await f.map()).toEqual(preview);
    const items = await f.items();
    function item(kind: string, id: string) {
      return required(
        items.find(
          (row) =>
            row.kind === 'schedule.' + kind &&
            row.subjectKey.endsWith('/' + encodeURIComponent(id)),
        ),
      );
    }
    const tracked = new Set(['Rehearsal', 'Concert', 'Gig']);
    for (const { value, label } of schedule.types) {
      expect(item('event_type', String(value))).toMatchObject({
        fingerprint: fingerprint(label),
        blocking: label === 'Studio',
        status: label === 'Studio' ? 'pending' : 'defaulted',
        defaultValue: {
          name: label,
          tracksAttendance: tracked.has(label),
          defaultWeight: '1.00',
          productionRole:
            label === 'Rehearsal'
              ? 'rehearsal'
              : tracked.has(label)
                ? 'performance'
                : 'standalone',
        },
      });
    }
    expect(preview.counts.reviews['schedule.event_type']).toEqual({
      pending: 1,
      decided: 0,
      defaulted: 7,
    });
    await expect(f.commit(preview)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    const cycle = (column: string) => board.id + '/' + column;
    const first = item('production', '1');
    expect(first).toMatchObject({
      defaultValue: { name: 'Opening Nov 2025', kind: 'cycle', include: true },
      fingerprint: fingerprint({
        title: 'Opening',
        startsOn: '2025-11-01',
        endsOn: '2025-11-05',
      }),
    });
    const gig = item('production', cycle('gig'));
    expect(gig).toMatchObject({
      proposal: {
        title: 'Gig Oct 20, 2026',
        season: '2026-27',
        source: 'monday',
        events: [
          {
            date: '2026-10-11',
            title: 'RETREAT day 2',
            type: 'Rehearsal',
            weight: '2.00',
          },
          { date: '2026-10-20', title: 'Gig', type: 'Gig', weight: '1.00' },
          {
            date: '2026-10-20',
            title: 'Rehearsal',
            type: 'Rehearsal',
            weight: '1.00',
          },
        ],
      },
      defaultValue: { name: 'Gig Oct 20, 2026', kind: 'cycle', include: true },
    });
    expect(required(data).productionOf('13')).toBeUndefined();
    expect(required(data).productionOf('9')?.id).toBe(cycle('gig'));
    expect(item('weight_rules', 'default')).toMatchObject({
      fingerprint: fingerprint('cantori'),
      defaultValue: { rules: [{ titleContains: 'retreat', weight: 2 }] },
    });
    const unknown = item('event_type', '950008');
    await f.review();
    await f.save([
      ...items
        .filter((r) => r.status === 'pending' && r.id !== unknown.id)
        .map((r) => ({ reviewItemId: r.id, value: r.defaultValue })),
      {
        reviewItemId: unknown.id,
        value: {
          name: 'Studio',
          productionRole: 'rehearsal',
          tracksAttendance: true,
          color: '#abcd01',
          defaultWeight: 1,
        },
      },
      {
        reviewItemId: gig.id,
        value: { name: 'Single gig', kind: 'one_off', include: true },
      },
    ]);
    const plan = await f.map();
    const remapped = await f.items();
    expect(remapped.find((r) => r.id === gig.id)?.proposal).toMatchObject({
      events: [{ title: 'Gig' }, { title: 'Rehearsal' }],
    });
    const winter = item('production', cycle('two'));
    expect(remapped.find((r) => r.id === winter.id)?.proposal).toMatchObject({
      events: [
        { title: 'RETREAT day 2', weight: '2.00' },
        { title: 'Rehearsal' },
        { title: 'Clock change', type: 'Studio' },
        { title: 'Concert' },
      ],
    });
    expectNoCanaries([items, plan, logs.text()], [password, token]);
    const mapped = required(data);
    const one = mapped.cycleFor(board.id, 'one');
    const two = mapped.cycleFor(board.id, 'two');
    const oneOff = mapped.cycleFor(board.id, 'gig');
    expect(oneOff).toEqual({
      sourceId: f.mondayId,
      type: 'monday.cycle',
      id: cycle('gig'),
    });
    const history = (id: string) => ({
      sourceId: f.cgId,
      type: 'cg.production',
      id,
    });
    expect(schedule.events.map(({ id }) => mapped.productionOf(id))).toEqual([
      history('1'),
      history('1'),
      history('4'),
      history('4'),
      undefined,
      one,
      one,
      one,
      two,
      oneOff,
      oneOff,
      two,
      two,
      undefined,
      two,
      undefined,
    ]);
    expect(
      (await f.items()).find((r) => r.kind === 'schedule.unplaced_events')
        ?.proposal,
    ).toEqual({ count: 1 });
    expect(
      plan.writes.filter((w) => w.op === 'production.upsert').map((w) => w.key),
    ).toEqual([history('1'), history('4'), one, oneOff, two]);
    for (const id of ['6', '9']) {
      expect(mapped.events.get(id)).toMatchObject({
        productionRole: 'rehearsal',
        eventTypeKey: { type: 'cg.event_type', id: '950001' },
        weightOverride: '2.00',
      });
    }
    expect(mapped.events.get('13')?.timing).toEqual({
      allDay: false,
      timeZone: 'America/New_York',
      startsAt: '2026-11-01T04:30:00Z',
      endsAt: '2026-11-01T08:30:00Z',
    });
    expect(mapped.events.get('14')?.timing).toEqual({
      allDay: true,
      timeZone: 'America/New_York',
      startDate: '2026-11-01',
      endDate: '2026-11-01',
    });
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(plan);
    expect(counts.entities.event_type?.created).toBe(8);
    expect(counts.entities.production?.created).toBe(5);
    expect(counts.entities.event?.created).toBe(16);
    const repeated = await f.commit(plan);
    for (const entity of ['event_type', 'production', 'event']) {
      expect(repeated.entities[entity]).toEqual({
        created: 0,
        updated: 0,
        unchanged: counts.entities[entity]?.created,
      });
    }
    const client = await freshDb.app();
    await asTenant(client, ORG_A, async () => {
      const productions = await client.query<{
        id: string;
        name: string;
        state: string;
      }>(
        `select p.id, p.name, p.state from production p
       join season s on s.org_id = p.org_id and s.id = p.season_id
       join ensemble a on a.org_id = p.org_id and a.id = p.ensemble_id
       where p.org_id = $1 and a.is_default and s.name = $2 order by p.name`,
        [ORG_A, '2026-27'],
      );
      expect(productions.rows).toMatchObject([
        { name: 'Autumn Oct 10, 2026', state: 'completed' },
        { name: 'Single gig', state: 'completed' },
        { name: 'Winter Nov 19-20, 2026', state: 'confirmed' },
      ]);
      const emissions = await client.query<{ type: string; xact_id: string }>(
        `select type, xact_id from domain_event
       where org_id=$1 and source='import' and actor_kind='system'
       and actor_purpose='import.commit' and payload->>'productionId'=$2
       and type like 'production.%' order by seq`,
        [ORG_A, required(productions.rows[0]).id],
      );
      expect(emissions.rows.map((r) => r.type)).toEqual([
        'production.created',
        'production.state_changed',
      ]);
      expect(emissions.rows[0]?.xact_id).toBe(emissions.rows[1]?.xact_id);
      const saved = await client.query<{
        title: string;
        hours: number;
        all_day: boolean;
        production: string | null;
      }>(
        `select e.title, (extract(epoch from e.ends_at - e.starts_at) / 3600)::integer as hours,
                e.all_day, p.name as production
         from event e left join production p
           on p.org_id = e.org_id and p.id = e.production_id
         where e.org_id = $1 and e.title in ($2, $3) order by e.title`,
        [ORG_A, 'Clock change', 'Whole day'],
      );
      expect(saved.rows).toEqual([
        {
          title: 'Clock change',
          hours: 4,
          all_day: false,
          production: 'Winter Nov 19-20, 2026',
        },
        { title: 'Whole day', hours: 25, all_day: true, production: null },
      ]);
    });
    await f.nextRun(counts);
    await f.wipe();
    schedule.events.push(event('17', 'Rehearsal', '2026-10-12'));
    await fetch();
    const replay = await f.map();
    expect((await f.items()).filter((r) => r.status === 'pending')).toEqual([]);
    expect(replay.counts.reviews['schedule.production']?.decided).toBe(1);
    expect(replay.counts.reviews['schedule.event_type']?.decided).toBe(1);
    expect(
      replay.writes.filter((w) => w.stage === 'schedule' && w.key?.id !== '17'),
    ).toEqual(plan.writes.filter((w) => w.stage === 'schedule'));
    expect(required(data).productionOf('17')).toEqual(two);
    await f.review();
    await f.beginCommit();
    const replayed = await f.commit(replay);
    expect(replayed.entities.event?.created).toBe(17);

    // A changed type requires review again. A changed cycle uses the new
    // default under the same external key and drops its saved one-off choice.
    await f.nextRun(replayed);
    required(schedule.types.find((t) => t.value === 950008)).label = 'Stage';
    required(board.columns.find((c) => c.id === 'gig')).title =
      'Gig Oct 21, 2026';
    await fetch();
    const changed = await f.map();
    expect(changed.counts.reviews['schedule.event_type']?.pending).toBe(1);
    expect(changed.counts.reviews['schedule.production']?.decided).toBe(0);
    expect(required(data).productionOf('9')).toEqual(oneOff);
  },
);
