import { readFileSync } from 'node:fs';
import { FixedClock, Temporal } from '@tactus/clock';
import { ChoirGeniusRecords, type ChoirGeniusRecordKind } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { generateOrg } from '@tactus/synthetic';
import { expect, test } from 'vitest';
import { fingerprint } from '../../framework/canonical.ts';
import {
  ACCOUNTS,
  fakeCg,
  loginPage,
  type Exchange,
} from './fixtures/fake-cg.ts';
import {
  renderChoirGeniusSchedule,
  type FakeCgSchedule,
} from './fixtures/render.ts';
import { fetchChoirGenius } from './index.ts';
import { gridWindows } from './schedule.ts';

function required<T>(value: T | undefined) {
  if (value === undefined) throw new Error('Missing generated fixture');
  return value;
}

function tiny() {
  return renderChoirGeniusSchedule(
    generateOrg({ seed: 'cg-schedule', shape: 'tiny' }),
  );
}

const attendance = '/report/attendance_grid_report';
const forecast = '/report/attendance_grid_forecast_report';

function setup(
  schedule: FakeCgSchedule,
  override: (request: Exchange, response: Response) => Response = (
    _,
    response,
  ) => response,
  historyFrom = '2025-01-01',
  now = '2028-01-01T00:00:00Z',
) {
  const fake = fakeCg({ schedule, override });
  const clock = new FixedClock(Temporal.Instant.from(now));
  const writes = new Map<ChoirGeniusRecordKind, unknown[]>();
  const progress: unknown[] = [];
  function read(kind: ChoirGeniusRecordKind) {
    return (writes.get(kind) ?? []).map((value) =>
      ChoirGeniusRecords[kind].parse(value),
    );
  }
  async function run() {
    await fetchChoirGenius(
      {
        ...fake.ctx,
        clock,
        config: { ...fake.ctx.config, historyFrom },
        progress(update) {
          progress.push(update);
        },
      },
      {
        write(kind, record) {
          const records = writes.get(kind) ?? [];
          records.push(record);
          writes.set(kind, records);
          return Promise.resolve();
        },
      },
    );
  }
  return { run, fake, writes, read, progress };
}

test('captured synthetic forms, event listing and CSVs agree by ID, with catalog discrepancies counted', async () => {
  function response(name: string) {
    return new Response(
      readFileSync(
        new URL('./fixtures/shapes/' + name, import.meta.url),
        'utf8',
      ),
    );
  }
  const { run, read, progress } = setup(
    tiny(),
    (req, original) => {
      if (
        req.url.pathname === ACCOUNTS &&
        new URLSearchParams(req.body).get('class') === 'ManageEventsTable'
      ) {
        return response('events.json');
      }
      if (req.url.pathname !== attendance && req.url.pathname !== forecast)
        return original;
      const grid = req.url.pathname === attendance ? 'attendance' : 'forecast';
      return response(grid + (req.method === 'GET' ? '-filter.html' : '.csv'));
    },
    '2031-01-01',
    '2030-12-31T00:00:00Z',
  );
  await run();
  expect(progress).toContainEqual({ phase: 'cg.events.issues', done: 6 });
  expect(read('choirgenius.event_type')).toEqual([
    { typeId: '950001', name: 'Example Activity' },
  ]);
  expect(read('choirgenius.event')).toHaveLength(4);
  expect(read('choirgenius.forecast')).toHaveLength(11);
  expect(read('choirgenius.attendance')).toHaveLength(9);
});

test('every planned event and every rendered nonblank cell round-trips exactly once', async () => {
  const schedule = tiny();
  const { run, read } = setup(schedule);
  await run();
  const events = read('choirgenius.event');
  expect(events).toHaveLength(schedule.events.length);
  for (const event of schedule.events) {
    expect(events).toContainEqual({
      eventId: event.id,
      eventKey: event.id,
      typeId: event.type,
      title: event.title,
      date: event.start.slice(0, 10),
      startsAt: event.start.replace(' ', 'T'),
      endsAt: event.end.replace(' ', 'T'),
      derived: false,
      allDay: false,
    });
  }
  for (const grid of ['attendance', 'forecast'] as const) {
    const cells = [];
    for (const [name, values] of schedule.grids[grid]) {
      const matches = schedule.accounts.rows.filter(
        (a) => a.whole_name === name,
      );
      for (const [eventKey, value] of values) {
        cells.push({
          rowKey: fingerprint(name),
          eventKey,
          value,
          ...(matches.length === 1
            ? { accountId: required(matches[0]).uid }
            : {}),
        });
      }
    }
    const actual = read(
      grid === 'attendance' ? 'choirgenius.attendance' : 'choirgenius.forecast',
    );
    expect(actual).toHaveLength(cells.length);
    expect(actual).toEqual(expect.arrayContaining(cells));
  }
});

function scenario() {
  const schedule = tiny();
  schedule.types.push({ value: 950007, label: 'Unused' });
  const type = String(required(schedule.types[0]).value);
  schedule.events = [
    '2016-08-31',
    '2016-09-01',
    '2016-09-01',
    '2016-09-02',
  ].map((date, i) => ({
    type,
    id: String(i + 1),
    title: 'Autumn, Retreat',
    start: date + ' 00:00:00',
    end: date + ' 23:59:00',
    listingOnly: i === 3,
  }));
  const [a, b, c] = schedule.accounts.rows;
  const alum = required(a);
  alum.status = { value: '0', label: 'Blocked' };
  const duplicate = required(b).whole_name;
  required(c).whole_name = duplicate;
  schedule.grids.attendance = new Map([
    [
      alum.whole_name,
      new Map([
        ['1', '1'],
        ['2', '.5'],
        ['3', '0'],
      ]),
    ],
    [duplicate, new Map([['1', '0']])],
    ['Grid Only', new Map([['3', '1']])],
  ]);
  schedule.grids.forecast = new Map([
    ['Grid Only', new Map([['2', 'v']])],
    [duplicate, new Map([['3', '0.5']])],
  ]);
  return schedule;
}

test('366-day windows cover the entire history, overfetch one day, and export every supported type', async () => {
  const start = Temporal.PlainDate.from('2015-09-01');
  const windows = gridWindows(start, Temporal.PlainDate.from('2026-11-01'));
  let cursor = start;
  for (const window of windows) {
    expect(window.from.equals(cursor)).toBe(true);
    cursor = window.to.add({ days: 1 });
    expect(window.from.until(cursor).days).toBeLessThanOrEqual(366);
    expect(window.end).toBe(
      cursor.toString().slice(5) + '-' + String(cursor.year),
    );
  }
  expect(cursor.toString()).toBe('2027-11-02');
  const schedule = scenario();
  const { run, fake, read, progress } = setup(
    schedule,
    undefined,
    '2015-09-01',
    '2026-11-01T00:00:00Z',
  );
  await run();
  expect(read('choirgenius.event_type')).toHaveLength(7);
  for (const path of [attendance, forecast]) {
    const posts = fake.requests(path).filter((r) => r.method === 'POST');
    expect(
      posts.map((p) => new URLSearchParams(p.body).get('range_end[date]')),
    ).toEqual(schedule.types.flatMap(() => windows.map((w) => w.end)));
    expect(progress).toContainEqual({
      phase: path === attendance ? 'cg.attendance' : 'cg.forecast',
      done: posts.length,
      total: posts.length,
    });
  }
});

test('closed and half-open exports agree on the boundary, same-day IDs, listing-only events and unresolved rows', async () => {
  const schedule = scenario();
  const first = setup(
    schedule,
    undefined,
    '2015-09-01',
    '2016-01-01T00:00:00Z',
  );
  await first.run();
  schedule.mode = 'closed';
  const second = setup(
    schedule,
    undefined,
    '2015-09-01',
    '2016-01-01T00:00:00Z',
  );
  await second.run();
  expect(second.writes).toEqual(first.writes);
  const [a, b] = schedule.accounts.rows;
  const alum = required(a);
  const resolved = {
    rowKey: fingerprint(alum.whole_name),
    accountId: alum.uid,
  };
  const ambiguous = { rowKey: fingerprint(required(b).whole_name) };
  const unknown = { rowKey: fingerprint('Grid Only') };
  expect(first.read('choirgenius.account')).toContainEqual(
    expect.objectContaining({ accountId: alum.uid, status: 'Blocked' }),
  );
  expect(first.read('choirgenius.grid_row')).toEqual([
    { ...resolved, rowName: alum.whole_name, resolution: 'resolved' },
    { ...ambiguous, rowName: required(b).whole_name, resolution: 'ambiguous' },
    { ...unknown, rowName: 'Grid Only', resolution: 'no_account' },
  ]);
  expect(first.read('choirgenius.event')).toMatchObject(
    ['1', '2', '3', '4'].map((eventKey) => ({
      eventKey,
      title: 'Autumn, Retreat',
      allDay: true,
      derived: false,
    })),
  );
  const cells = first.read('choirgenius.attendance');
  expect(cells).toEqual([
    { ...resolved, eventKey: '1', value: '1' },
    { ...ambiguous, eventKey: '1', value: '0' },
    { ...resolved, eventKey: '2', value: '0.5' },
    { ...resolved, eventKey: '3', value: '0' },
    { ...unknown, eventKey: '3', value: '1' },
  ]);
  expect(first.read('choirgenius.forecast')).toEqual([
    { ...unknown, eventKey: '2', value: 'v' },
    { ...ambiguous, eventKey: '3', value: '0.5' },
  ]);
  schedule.events.reverse();
  const replay = setup(
    schedule,
    undefined,
    '2015-09-01',
    '2016-01-01T00:00:00Z',
  );
  await replay.run();
  expect(replay.read('choirgenius.attendance')).toEqual(
    expect.arrayContaining(cells),
  );
});

test('keeps each forecast legend code distinct', async () => {
  const schedule = scenario();
  const codes = ['1', '0.5', '0', 'v', 'LR', 'LA', 'LD', 'I', 'A', 'AA', 'AD'];
  schedule.grids.forecast = new Map(
    codes.map((value) => [value, new Map([['1', value]])]),
  );
  const { run, read } = setup(
    schedule,
    undefined,
    '2015-09-01',
    '2016-01-01T00:00:00Z',
  );
  await run();
  expect(read('choirgenius.forecast')).toEqual(
    codes.map((value) => ({
      rowKey: fingerprint(value),
      eventKey: '1',
      value,
    })),
  );
});

test('zero-event exports preserve names and write no cells', async () => {
  const schedule = tiny();
  schedule.events = [];
  const { run, read } = setup(schedule);
  await run();
  expect(read('choirgenius.grid_row')).toHaveLength(
    schedule.grids.attendance.size,
  );
  expect(read('choirgenius.attendance')).toEqual([]);
  expect(read('choirgenius.forecast')).toEqual([]);
});

test('session loss mid-export refreshes both the session and the report tokens once', async () => {
  let posts = 0;
  const { run, fake, read } = setup(tiny(), (req, response) =>
    req.url.pathname === attendance && req.method === 'POST' && ++posts === 3
      ? loginPage()
      : response,
  );
  await run();
  expect(fake.loginAttempts).toBe(2);
  expect(fake.maximumActive).toBe(1);
  expect(read('choirgenius.attendance').length).toBeGreaterThan(0);
});

test.each(['', '1,1', '4321'])(
  'missing, duplicate or unknown column ID %j fails without guessing',
  async (id) => {
    const { run } = setup(
      scenario(),
      (req, response) => {
        if (req.url.pathname !== attendance || req.method !== 'POST')
          return response;
        const width = id.split(',').length;
        return new Response(
          'whole_name,' +
            id +
            '\r' +
            ',T'.repeat(width) +
            '\r' +
            ',08-31-2016'.repeat(width) +
            '\r',
        );
      },
      '2015-09-01',
      '2016-01-01T00:00:00Z',
    );
    await expect(run()).rejects.toMatchObject({
      code: 'unexpected_response',
      grid: 'attendance',
    });
  },
);

test('invariant 10: invalid values report the grid and column without source content', async () => {
  const schedule = scenario();
  const title = canary('title');
  const person = canary('name');
  required(schedule.events[0]).title = title;
  schedule.grids.attendance.set(person, new Map([['1', 'X']]));
  const { run, progress } = setup(
    schedule,
    undefined,
    '2015-09-01',
    '2016-01-01T00:00:00Z',
  );
  const failure: unknown = await run().catch((error: unknown) => error);
  expect(failure).toMatchObject({
    code: 'unexpected_response',
    grid: 'attendance',
    column: 1,
  });
  expectNoCanaries([failure, progress], [title, person]);
});

test('a CSV larger than 32 MiB is refused before parsing', async () => {
  const { run } = setup(tiny(), (req, response) =>
    req.url.pathname === forecast && req.method === 'POST'
      ? new Response('', {
          headers: { 'content-length': String(32 * 1024 * 1024 + 1) },
        })
      : response,
  );
  await expect(run()).rejects.toMatchObject({ code: 'too_large' });
});

test('ten seasons of seven types and 150 people fit the import job', async () => {
  const schedule = scenario();
  schedule.events = Array.from({ length: 140 }, (_, i) => {
    const date = String(2016 + Math.floor(i / 14)) + '-06-15';
    return {
      id: String(i + 1),
      type: String(required(schedule.types[i % 7]).value),
      title: 'Example',
      start: date + ' 09:00:00',
      end: date + ' 10:00:00',
    };
  });
  for (const report of ['attendance', 'forecast'] as const) {
    schedule.grids[report] = new Map(
      Array.from({ length: 150 }, (_, i) => [
        'Person ' + String(i),
        new Map(schedule.events.map((e) => [e.id, '1'])),
      ]),
    );
  }
  const { run, writes } = setup(
    schedule,
    undefined,
    '2016-01-01',
    '2025-01-01T00:00:00Z',
  );
  await run();
  expect(writes.get('choirgenius.event')).toHaveLength(140);
  expect(writes.get('choirgenius.attendance')).toHaveLength(21000);
  expect(writes.get('choirgenius.forecast')).toHaveLength(21000);
}, 30000);
