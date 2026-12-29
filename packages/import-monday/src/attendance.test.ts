import { schema, sensitiveColumns } from '@tactus/db';
import { ChoirGeniusRecords, MondayRecords } from '@tactus/domain';
import {
  choirGeniusConnector,
  fingerprint,
  importMapping,
  type MappingResult,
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
import { dbTest, type FreshDb } from '@tactus/test-db';
import { asTenant, ORG_A } from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { fakeMonday } from './fixtures/fake-monday.ts';
import { renderMonday } from './fixtures/render.ts';
import { mondayConnector } from './index.ts';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing synthetic roster fixture');
  return value;
}

function scenario(rowName: string, secondLabel: string) {
  const org = generateOrg({ seed: 'attendance-import', shape: 'tiny' });
  const monday = renderMonday(org);
  const board = required(
    monday.boards.find((b) => b.name === 'Roster 2026-27'),
  );
  const auditions = required(monday.boards.find((b) => b.name === 'Auditions'));
  monday.boards = [board, auditions];
  const cycle = required(board.columns.find((c) => c.id === 'cycle_0'));
  board.columns = board.columns.filter(
    (c) => c.id === cycle.id || !c.id.startsWith('cycle_'),
  );
  const labels = [secondLabel, 'Partial', 'Maybe', 'No', 'Sub'];
  cycle.title = 'Autumn Oct 10, 2026';
  cycle.settings_str = JSON.stringify({
    labels: Object.fromEntries(labels.entries()),
    labels_positions_v2: { 0: 2, 1: 1, 2: 3, 3: 4, 4: 5 },
    labels_colors: {
      0: { color: '#ABCDEF' },
      1: { color: '#654321' },
      2: { color: '#112233' },
      3: { color: '#334455' },
    },
  });
  const schedule = renderChoirGeniusSchedule(org);
  const account = (i: number) => required(schedule.accounts.rows[i]);
  board.items = [1, 0, 2, 3, 4, null].map((index, i) => {
    const person = account(i);
    const label = index === null ? null : required(labels[index]);
    return {
      id: String(800010 + i),
      name: person.whole_name,
      group: { id: 'current' },
      column_values: [
        { id: 'email', type: 'email', text: '', email: person.primary_email },
        { id: cycle.id, type: 'status', text: label, index, label },
      ],
    };
  });
  // Keep an audition, a Monday roster row and CG grid cells on one person.
  const applicant = required(auditions.items[0]);
  applicant.name = account(0).whole_name;
  required(applicant.column_values.find((v) => v.id === 'email')).email =
    account(0).primary_email;
  auditions.items = [applicant];
  const ambiguous = 'Shared Example';
  account(7).whole_name = ambiguous;
  account(8).whole_name = ambiguous;
  const event = (id: string, day: string, type: string, title = type) => ({
    id,
    title,
    type: String(required(schedule.types.find((t) => t.label === type)).value),
    start: day + ' 18:00:00',
    end: day + ' 20:00:00',
  });
  schedule.events = [
    event('1', '2026-10-10', 'Concert'),
    event('2', '2026-09-02', 'Rehearsal'),
    event('3', '2026-09-03', 'Rehearsal', 'Retreat'),
    event('4', '2026-09-04', 'Social Event'),
    ...Array.from({ length: 10 }, (_, i) =>
      event(String(i + 5), '2026-09-' + String(i + 10), 'Rehearsal'),
    ),
  ];
  schedule.grids.forecast = new Map([
    [
      account(0).whole_name,
      new Map([
        ['1', '0'],
        ['2', '0'],
        ['3', '0.5'],
        ['5', '1'],
        ['6', 'v'],
        ['7', 'LR'],
        ['8', 'LA'],
        ['9', 'LD'],
        ['10', 'I'],
        ['11', 'A'],
        ['12', 'AA'],
        ['13', 'AD'],
      ]),
    ],
    [account(1).whole_name, new Map([['1', '0']])],
    [account(6).whole_name, new Map([['2', 'v']])],
    [rowName, new Map([['3', '1']])],
  ]);
  schedule.grids.attendance = new Map([
    [
      account(0).whole_name,
      new Map([
        ['2', '0.5'],
        ['3', '0.5'],
        ['4', '1'],
        ['5', '0'],
      ]),
    ],
    [account(1).whole_name, new Map([['2', '1']])],
    [account(6).whole_name, new Map([['3', '1']])],
    [ambiguous, new Map([['1', '1']])],
    [rowName, new Map([['2', '0']])],
  ]);
  return { monday, schedule, account, ambiguous, board };
}

function writes(plan: MappingResult, op: string) {
  return plan.writes.filter((w) => w.op === op);
}

async function fixture(freshDb: FreshDb, secondLabel = 'Yes') {
  const missing = canary('grid-row');
  const { monday, schedule, account, ambiguous, board } = scenario(
    missing,
    secondLabel,
  );
  const f = await peopleFixture(freshDb, monday.workspaceId, {
    preset: 'cantori',
    ...importMapping,
  });
  const logs = captureLogs();
  const log = createLogger({
    clock: f.clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: logs.destination,
  });
  const token = canary('token');
  const password = canary('password');
  async function fetchSources() {
    const cg = fakeCg({ schedule, password });
    const grids = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
    await choirGeniusConnector.fetch(
      { ...cg.ctx, clock: f.clock, log, progress: () => {} },
      grids,
    );
    await grids.close();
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

  return {
    f,
    account,
    ambiguous,
    board,
    schedule,
    missing,
    token,
    password,
    logs,
    fetchSources,
  };
}

dbTest(
  'a partial override preserves the exact nonblank Monday label selected by the admin',
  async ({ freshDb }) => {
    const { f, account, fetchSources } = await fixture(freshDb, 'Partial ');
    await fetchSources();
    const initial = await f.map();
    expect(writes(initial, 'roster_override.upsert')).toMatchObject([
      { refs: { orgPersonId: { id: account(0).uid } } },
    ]);
    const items = await f.items();
    const rule = required(
      items.find((i) => i.kind === 'rosters.partial_override'),
    );
    const spaced = required(
      items.find(
        (i) =>
          i.kind === 'rosters.status_label' &&
          i.fingerprint === fingerprint('Partial '),
      ),
    );
    await f.review();
    await expect(
      f.save([
        { reviewItemId: rule.id, value: { enabled: true, label: '   ' } },
      ]),
    ).rejects.toMatchObject({ code: 'invalid_value' });
    await f.save([
      {
        reviewItemId: spaced.id,
        value: {
          action: 'state',
          name: 'Alternate',
          category: 'on_roster',
          color: '#123456',
        },
      },
      { reviewItemId: rule.id, value: { enabled: true, label: 'Partial ' } },
    ]);
    expect(writes(await f.map(), 'roster_override.upsert')).toMatchObject([
      { refs: { orgPersonId: { id: account(1).uid } } },
    ]);
  },
);

dbTest(
  'a unique CG match on replay respects a saved drop and reopens a different assignment before writing cells or a Partial override',
  async ({ freshDb }) => {
    const { f, account, ambiguous, schedule, fetchSources } =
      await fixture(freshDb);
    const partial = account(0).whole_name;
    const dropped = account(1).whole_name;
    account(7).whole_name = partial;
    account(8).whole_name = dropped;
    await fetchSources();
    await f.map();
    const kind = 'attendance.unresolved_row';
    const row = async (name: string) =>
      required(
        (await f.items()).find(
          (r) => r.kind === kind && r.fingerprint === fingerprint(name),
        ),
      );
    const person = (i: number) => ({
      sourceId: f.cgId,
      type: 'cg.account',
      id: account(i).uid,
    });
    const assigned = await row(partial);
    expect(assigned.proposal).toMatchObject({ resolution: 'ambiguous' });
    expect((await row(dropped)).proposal).toMatchObject({
      resolution: 'ambiguous',
    });
    await f.review();
    await f.save([
      ...(await f.items())
        .filter((r) => r.status === 'pending')
        .map((r) => ({ reviewItemId: r.id, value: r.defaultValue })),
      {
        reviewItemId: assigned.id,
        value: { action: 'assign', clusterKey: person(7) },
      },
      { reviewItemId: (await row(dropped)).id, value: { action: 'drop' } },
      {
        reviewItemId: (await row(ambiguous)).id,
        value: { action: 'assign', clusterKey: person(4) },
      },
    ]);
    const first = await f.map();
    expect(
      writes(first, 'rsvp.import').some(
        (w) => w.refs?.orgPersonId?.id === account(7).uid,
      ),
    ).toBe(true);
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(first));
    await f.wipe();

    // The two ambiguous row names survive. A third row changes its name and key.
    account(7).whole_name = 'Renamed Singer';
    account(8).whole_name = 'Other Singer';
    const renamed = 'Renamed Guest';
    const marks = schedule.grids.attendance;
    marks.set(renamed, required(marks.get(ambiguous)));
    marks.delete(ambiguous);
    await fetchSources();
    const replay = await f.map();
    expect(writes(replay, 'roster_override.upsert')).toEqual([]);
    for (const op of ['rsvp.import', 'attendance.import'])
      expect(writes(replay, op)).toMatchObject([
        { refs: { orgPersonId: person(6) } },
      ]);
    const conflict = await row(partial);
    expect(conflict).toMatchObject({
      subjectKey: assigned.subjectKey,
      blocking: true,
      status: 'pending',
      proposal: {
        resolution: 'resolved',
        conflict: true,
        matches: [{ clusterKey: person(0) }],
      },
    });
    expect(await row(dropped)).toMatchObject({
      status: 'decided',
      proposal: { resolution: 'resolved' },
    });
    expect(await row(renamed)).toMatchObject({
      status: 'defaulted',
      defaultValue: { action: 'drop' },
    });
    await f.review();
    await expect(f.beginCommit()).rejects.toMatchObject({
      code: 'review_pending',
    });
    await f.save([
      {
        reviewItemId: conflict.id,
        value: { action: 'assign', clusterKey: person(0) },
      },
    ]);
    const fixed = await f.map();
    expect(writes(fixed, 'roster_override.upsert')).toMatchObject([
      { refs: { orgPersonId: person(0) } },
    ]);
    await f.review();
    await f.beginCommit();
    expect(
      (await f.commit(fixed)).entities.roster_event_override?.created,
    ).toBe(1);
  },
);

dbTest(
  'rendered Monday cycles and CG grids share identity decisions, per-date overrides and replay-safe facts',
  async ({ freshDb }) => {
    const {
      f,
      account,
      ambiguous,
      board,
      schedule,
      missing,
      token,
      password,
      logs,
      fetchSources,
    } = await fixture(freshDb);
    await fetchSources();
    const initial = await f.map();
    expect(await f.map()).toEqual(initial);
    const items = await f.items();
    function item(kind: string, suffix: string) {
      return required(
        items.find(
          (i) => i.kind === kind && i.subjectKey.endsWith('/' + suffix),
        ),
      );
    }
    const sub = item('rosters.status_label', 'Sub');
    expect(sub).toMatchObject({
      fingerprint: fingerprint('Sub'),
      blocking: true,
      status: 'pending',
      defaultValue: { action: 'none' },
    });
    await expect(f.commit(initial)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    expect(
      writes(initial, 'roster_state_def.upsert').map((w) => w.input),
    ).toEqual([
      {
        name: 'Partial',
        category: 'on_roster',
        color: '#654321',
        sortOrder: 1,
      },
      { name: 'Yes', category: 'on_roster', color: '#abcdef', sortOrder: 2 },
      { name: 'Maybe', category: 'candidate', color: '#112233', sortOrder: 3 },
      { name: 'No', category: 'off_roster', color: '#334455', sortOrder: 4 },
    ]);
    const person = (i: number) => ({
      sourceId: f.cgId,
      type: 'cg.account',
      id: account(i).uid,
    });
    expect(writes(initial, 'audition.upsert')).toMatchObject([
      { refs: { orgPersonId: person(0) } },
    ]);
    expect(initial.counts.planned).toMatchObject({
      audition: 1,
      custom_field_def: 2,
      production: 1,
      event: schedule.events.length,
      roster_entry: 4,
      roster_event_override: 1,
      attendance: 5,
    });
    const entries = writes(initial, 'roster_entry.record');
    expect(entries).toHaveLength(4);
    for (const [i, label] of ['Partial', 'Yes', 'Maybe', 'No'].entries()) {
      expect(entries).toContainEqual(
        expect.objectContaining({
          input: { validDuring: { from: '2026-09-01T04:00:00Z', to: null } },
          refs: {
            orgPersonId: person(i),
            productionId: {
              sourceId: f.mondayId,
              type: 'monday.cycle',
              id: board.id + '/cycle_0',
            },
            rosterStateDefId: {
              sourceId: f.mondayId,
              type: 'monday.status_label',
              id: label,
            },
          },
        }),
      );
    }
    expect(writes(initial, 'roster_override.upsert')).toMatchObject([
      {
        input: { category: 'off_roster' },
        refs: { orgPersonId: person(0), eventId: { id: '1' } },
      },
    ]);
    expect(
      item('attendance.unresolved_row', fingerprint(ambiguous)),
    ).toMatchObject({
      proposal: {
        rowName: ambiguous,
        resolution: 'ambiguous',
        cellCount: 1,
        matches: [
          { displayName: ambiguous, clusterKey: person(7) },
          { displayName: ambiguous, clusterKey: person(8) },
        ],
      },
    });
    const unresolved = item('attendance.unresolved_row', fingerprint(missing));
    expect(unresolved).toMatchObject({
      proposal: {
        rowName: missing,
        cellCount: 2,
        resolution: 'no_account',
        matches: [],
      },
      fingerprint: fingerprint(missing),
      defaultValue: { action: 'drop' },
      blocking: false,
    });
    expect(writes(initial, 'attendance.import')).toHaveLength(5);
    expect(item('attendance.skipped', 'default').proposal).toEqual({
      untracked: 1,
      cancelled: 0,
    });
    const rule = item('rosters.partial_override', 'default');
    await f.review();
    // An explicit assignment must not silently replace another row's marks.
    await f.save([
      {
        reviewItemId: sub.id,
        value: item('rosters.status_label', 'Yes').defaultValue,
      },
      {
        reviewItemId: unresolved.id,
        value: { action: 'assign', clusterKey: person(0) },
      },
    ]);
    const conflict = await f.map();
    expect(conflict.counts.reviews['rosters.status_label']?.pending).toBe(2);
    expect(conflict.counts.reviews['attendance.unresolved_row']?.pending).toBe(
      1,
    );
    await f.review();
    await f.save([
      ...items
        .filter((i) => i.status === 'pending')
        .map((i) => ({ reviewItemId: i.id, value: i.defaultValue })),
      {
        reviewItemId: item('identity.unmatched', account(6).uid).id,
        value: 'skip',
      },
      {
        reviewItemId: unresolved.id,
        value: { action: 'assign', clusterKey: person(4) },
      },
      { reviewItemId: rule.id, value: { enabled: false, label: 'Partial' } },
    ]);
    const disabled = await f.map();
    expect(writes(disabled, 'roster_override.upsert')).toEqual([]);
    await f.review();
    await f.reset([rule.id]);
    const plan = await f.map();
    expect(await f.map()).toEqual(plan);
    expect(writes(plan, 'roster_override.upsert')).toEqual(
      writes(initial, 'roster_override.upsert'),
    );
    expect(writes(plan, 'roster_entry.record')).toEqual(entries);
    const marks = writes(plan, 'attendance.import');
    const answers = writes(plan, 'rsvp.import');
    expect(marks).toHaveLength(5);
    expect(answers).toHaveLength(7);
    expect(
      [...marks, ...answers].every(
        (w) => w.key === null && w.refs?.orgPersonId?.id !== account(6).uid,
      ),
    ).toBe(true);
    expect(
      marks.find((w) => w.refs?.orgPersonId?.id === account(4).uid)?.refs,
    ).toMatchObject({
      eventId: { id: '2' },
      attendanceValueDefId: { id: 'Absent' },
    });
    expect(
      answers.find((w) => w.refs?.orgPersonId?.id === account(4).uid)?.input,
    ).toEqual({ value: 'yes' });
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(plan);
    expect(counts.planned).toBeUndefined();
    expect(plan.counts.planned).toEqual(
      Object.fromEntries(
        Object.entries(counts.entities).map(([entity, totals]) => [
          entity,
          totals.created + totals.updated + totals.unchanged,
        ]),
      ),
    );
    expect(counts.entities.audition?.created).toBe(1);
    const retry = await f.commit(plan);
    const bound = required(
      entries.find((entry) => entry.refs?.orgPersonId?.id === account(0).uid),
    );
    await expect(
      f.commit({
        ...plan,
        writes: [{ ...bound, refs: { ...bound.refs, orgPersonId: person(1) } }],
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    for (const name of [
      'audition',
      'roster_state_def',
      'roster_entry',
      'roster_event_override',
      'attendance',
      'rsvp',
    ]) {
      expect(retry.entities[name]).toEqual({
        created: 0,
        updated: 0,
        unchanged: counts.entities[name]?.created,
      });
    }
    const client = await freshDb.app();
    await asTenant(client, ORG_A, async () => {
      const entries = await client.query<{ name: string; valid: boolean }>(
        `select s.name, lower(r.valid_during) = $2::timestamptz and upper_inf(r.valid_during) as valid
       from roster_entry r join roster_state_def s on s.org_id = r.org_id and s.id = r.roster_state_def_id
       where r.org_id = $1 order by s.sort_order`,
        [ORG_A, '2026-09-01T04:00:00Z'],
      );
      expect(entries.rows).toEqual(
        ['Partial', 'Yes', 'Maybe', 'No'].map((name) => ({
          name,
          valid: true,
        })),
      );
      const overrides = await client.query<{
        category: string;
        name: string;
        title: string;
      }>(
        `select o.category, s.name, e.title from roster_event_override o
       join roster_entry r on r.org_id = o.org_id and r.org_person_id = o.org_person_id and r.production_id = o.production_id
       join roster_state_def s on s.org_id = r.org_id and s.id = r.roster_state_def_id
       join event e on e.org_id = o.org_id and e.id = o.event_id where o.org_id = $1`,
        [ORG_A],
      );
      expect(overrides.rows).toEqual([
        { category: 'off_roster', name: 'Partial', title: 'Concert' },
      ]);
      const events = await client.query<{ type: string }>(
        `select type from domain_event where org_id = $1 and actor_kind = 'system' and source = 'import' and actor_purpose = 'import.commit'`,
        [ORG_A],
      );
      const types = events.rows.map((r) => r.type);
      expect(
        types.filter((type) => type === 'roster_entry.state_changed'),
      ).toHaveLength(4);
      expect(
        types.filter((type) => type === 'roster_event_override.changed'),
      ).toHaveLength(1);
      expect(
        types.filter((type) => type === 'attendance.recorded'),
      ).toHaveLength(5);
      expect(types.filter((type) => type === 'rsvp.changed')).toHaveLength(7);
    });
    expectNoCanaries(
      [plan, counts, retry, logs.text()],
      [missing, token, password],
    );
  },
);
