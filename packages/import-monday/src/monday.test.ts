import { FixedClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { MondayConfig, MondayRecords } from '@tactus/domain';
import {
  createImportRegistry,
  createSnapshotStore,
  ImportError,
  importFlagsFromEnv,
} from '@tactus/import';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { generateOrg, PRESETS } from '@tactus/synthetic';
import { ORG_A, ORG_B, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';

import type { Context } from './client.ts';
import {
  fakeMonday,
  type FakeOptions,
  type FakeMondayScenario,
} from './fixtures/fake-monday.ts';
import { renderMonday } from './fixtures/render.ts';
import { mondayConnector } from './index.ts';
import { queries } from './protocol.ts';
import { cycleDates } from './records.ts';

const plan = generateOrg({ seed: 'monday', shape: 'tiny' });
const runId = '01920000-0000-7000-8000-000000007f01';
const sourceId = '01920000-0000-7000-8000-000000007f02';

async function collect<T>(records: AsyncIterable<T>) {
  const rows: T[] = [];
  for await (const record of records) rows.push(record);
  return rows;
}

function fixture(
  options: Partial<Omit<FakeOptions, 'clock'>> = {},
  scenario: FakeMondayScenario = renderMonday(plan),
) {
  const logs = captureLogs();
  const abort = new AbortController();
  const sleeps: number[] = [];
  const token = options.token ?? canary('token');
  let now = new FixedClock(SYNTHETIC_NOW);
  const clock = { now: () => now.now() };
  const fake = fakeMonday(scenario, { ...options, clock, token });
  const ctx: Context = {
    config: MondayConfig.parse({ workspaceId: scenario.workspaceId }),
    credentials: { token },
    signal: abort.signal,
    http: fake.http,
    clock,
    log: createLogger({
      clock,
      policy: redactionPolicy(sensitiveColumns(schema)),
      destination: logs.destination,
    }),
    sleep(ms) {
      sleeps.push(ms);
      now = new FixedClock(now.now().add({ milliseconds: ms }));
      return Promise.resolve();
    },
    progress: () => {},
  };
  async function snapshot() {
    const store = createSnapshotStore(createMemoryObjectStore(), ORG_A, runId);
    const writer = store.writer(sourceId, MondayRecords);
    try {
      await mondayConnector.fetch(ctx, writer);
      await writer.close();
    } catch (error) {
      await writer.abort();
      throw error;
    }
    const records = {
      boards: await collect(
        store.reader.read(sourceId, MondayRecords, 'monday.board'),
      ),
      roster: await collect(
        store.reader.read(sourceId, MondayRecords, 'monday.roster_item'),
      ),
      auditions: await collect(
        store.reader.read(sourceId, MondayRecords, 'monday.audition_item'),
      ),
    };
    expectNoCanaries([records, logs.text()], [token]);
    return records;
  }
  return {
    ctx,
    scenario,
    snapshot,
    logs,
    sleeps,
    token,
    abort,
    calls: fake.calls,
  };
}

test('the same org flag and schema gate Monday in the import registry', () => {
  const registration = { connectors: [mondayConnector], stages: [] };
  const off = createImportRegistry({
    ...registration,
    flags: importFlagsFromEnv({}),
  });
  expect(off.connectorEnabled(ORG_A, 'monday')).toBe(false);
  const on = createImportRegistry({
    ...registration,
    flags: importFlagsFromEnv({
      TACTUS_MONDAY_IMPORT_ORGS: ORG_A.toUpperCase(),
    }),
  });
  expect(on.connectorEnabled(ORG_A, 'monday')).toBe(true);
  expect(on.connectorEnabled(ORG_B, 'monday')).toBe(false);
  expect(on.configurations.get('monday')).toBe(MondayConfig);
  expect(() =>
    importFlagsFromEnv({ TACTUS_MONDAY_IMPORT_ORGS: 'invalid' }),
  ).toThrow();
});

test('generateOrg → Monday → snapshot preserves every item and the three strict record kinds', async () => {
  const f = fixture();
  const { boards, roster, auditions } = await f.snapshot();
  expect(boards).toHaveLength(plan.rows.season.length + 1);
  expect(roster).toHaveLength(plan.rows.sectionAssignment.length);
  expect(auditions).toHaveLength(plan.rows.audition.length);
  const records = new Map([...roster, ...auditions].map((r) => [r.itemId, r]));
  expect(records.size).toBe(roster.length + auditions.length);
  for (const board of f.scenario.boards) {
    const actual = boards.find((b) => b.boardId === board.id);
    expect(actual).toMatchObject({
      name: board.name,
      state: board.state,
      groups: board.groups.map(({ id, title, position }) => ({
        groupId: id,
        title,
        position,
      })),
    });
    if (board.name !== 'Auditions') {
      expect(actual?.role).toBe('roster');
      expect(actual?.seasonLabel).toBe(board.name.slice(7));
      expect(actual?.cycles).toHaveLength(
        board.columns.filter((c) => c.id.startsWith('cycle_')).length,
      );
    }
    for (const row of board.items) {
      const col = (id: string) => row.column_values.find((c) => c.id === id);
      const email = col('email')?.email;
      const expected = {
        boardId: board.id,
        itemId: row.id,
        name: row.name,
        groupId: row.group.id,
        ...(email ? { email } : {}),
        voicePart: { index: col('voice')?.index, label: col('voice')?.label },
      };
      expect(records.get(row.id)).toEqual(
        board.name === 'Auditions'
          ? {
              ...expected,
              groupTitle: board.groups.find((g) => g.id === row.group.id)
                ?.title,
              bio: col('bio')?.text,
              website: col('website')?.text,
              heardAbout: col('heard')?.text,
              inquiryDate: col('inquired')?.date,
              auditionDate: col('date')?.date,
              auditionTime: col('date')?.time,
              result: {
                index: col('result')?.index,
                label: col('result')?.label,
              },
              auditionNotes: col('notes')?.text,
            }
          : {
              ...expected,
              cycleStatuses: row.column_values
                .filter((c) => c.id.startsWith('cycle_'))
                .map((c) => ({ columnId: c.id, label: c.label })),
              flags: {
                chorusEmails: col('chorus')?.checked,
                socialEmails: col('social')?.text === 'yEs',
                sectionLeader: col('leader')?.label === 'Yes',
                sectionCoordinator: col('coordinator')?.checked,
              },
            },
      );
      expect(records.delete(row.id)).toBe(true);
    }
  }
  expect(records.size).toBe(0);
  expect(
    boards[0]?.statusColumns.find((c) => c.title === 'Voice Part')?.labels,
  ).toEqual(
    plan.rows.section
      .filter((s) => s.parentSectionId !== null)
      .map((s, i) => ({
        index: i,
        label: s.abbreviation,
        position: i + 1,
        color: s.color,
      })),
  );
  expect(
    boards
      .at(-1)
      ?.statusColumns.find((c) => c.title === 'Result')
      ?.labels.map((l) => l.label),
  ).toEqual([
    'Accepted',
    'Waitlist',
    'Rejected',
    'Cancelled',
    'Membership Offered',
  ]);
  expect(
    roster.some((r) => r.cycleStatuses.some((c) => c.label === null)),
  ).toBe(true);
  for (const flag of [
    'chorusEmails',
    'socialEmails',
    'sectionLeader',
    'sectionCoordinator',
  ] as const) {
    expect(new Set(roster.map((r) => r.flags[flag]))).toEqual(
      new Set([true, false]),
    );
  }
});

test('all workspace pages and archived seasons are included, only matching boards get items, all 1,234 rows survive seven cursor pages', async () => {
  const scenario = renderMonday(plan, { otherBoards: 48, largeBoard: true });
  const f = fixture({}, scenario);
  await mondayConnector.check(f.ctx);
  const { boards, roster } = await f.snapshot();
  expect(boards.map((b) => b.boardId)).toEqual(
    scenario.boards.map((b) => b.id),
  );
  expect(boards[0]).toMatchObject({
    state: 'archived',
    role: 'roster',
    seasonLabel: '2025-26',
  });
  expect(boards.filter((b) => b.role === 'other')).toHaveLength(48);
  const large = boards.find((b) => b.seasonLabel === '2001-02');
  expect(roster.filter((r) => r.boardId === large?.boardId)).toHaveLength(1234);
  expect(
    f.calls
      .filter((c) => c.operationName === 'Boards')
      .map((c) => c.variables.page),
  ).toEqual([1, 2]);
  expect(
    f.calls
      .filter((c) => c.operationName === 'Items')
      .map((c) => c.variables.board[0]),
  ).toEqual(boards.filter((b) => b.role !== 'other').map((b) => b.boardId));
  expect(f.calls.filter((c) => c.operationName === 'MoreItems')).toHaveLength(
    6,
  );
  for (const call of f.calls) {
    expect(call.url).toBe('https://api.monday.com/v2');
    expect(call.method).toBe('POST');
    expect(call.headers.get('authorization')).toBe(f.token);
    expect(call.headers.get('api-version')).toBe('2025-07');
    expect(call.headers.get('content-type')).toBe('application/json');
    expect(call.query).toContain('complexity { after reset_in_x_seconds }');
    expectNoCanaries([call.variables, call.query], [f.token]);
  }
  expect(queries.Boards).toContain('workspace_ids: $ws, state: all, limit: 50');
  expect(queries.Items).toContain('ids: $board, state: all');
  expect(queries.MoreItems).toContain(
    'next_items_page(cursor: $cursor, limit: $limit)',
  );
}, 30_000);

test('custom patterns and trimmed case-insensitive titles drive selection, including text fallback', async () => {
  const f = fixture();
  const board = f.scenario.boards[0];
  if (!board) throw new Error('Missing board');
  board.name = 'Singers 2025/26';
  board.columns.push({
    id: 'alternate',
    title: '  Mail To ',
    type: 'text',
    settings_str: '{}',
  });
  board.items[0]?.column_values.push({
    id: 'alternate',
    type: 'text',
    text: 'alternate@example.test',
  });
  f.ctx.config = MondayConfig.parse({
    workspaceId: f.scenario.workspaceId,
    rosterBoardPattern: '^Singers (\\d{4})/(\\d{2})$',
    auditionsBoardPattern: '^Other$',
    columns: { email: ' MAIL to ', sectionLeader: 'SOCIAL EMAILS' },
  });
  const result = await f.snapshot();
  expect(result.boards[0]).toMatchObject({
    role: 'roster',
    seasonLabel: '2025-26',
  });
  expect(result.roster[0]?.email).toBe('alternate@example.test');
  expect(result.roster[1]?.email).toBeUndefined();
  expect(
    result.roster.every((r) => r.flags.sectionLeader === r.flags.socialEmails),
  ).toBe(true);
  expect(result.auditions).toEqual([]);
});

test('labels observed outside settings survive with null position and color', async () => {
  const f = fixture();
  const col = f.scenario.boards[0]?.columns.find((c) => c.id === 'voice');
  if (!col) throw new Error('Missing column');
  col.settings_str = '{}';
  const result = await f.snapshot();
  expect(result.boards[0]?.statusColumns[0]?.labels[0]).toEqual({
    ...result.roster[0]?.voicePart,
    position: null,
    color: null,
  });
});

test.each([
  ['Dec 14, 2025', { endsOn: '2025-12-14' }],
  ['Dec 12-14, 2025', { startsOn: '2025-12-12', endsOn: '2025-12-14' }],
  ['Nov 30-Dec 2, 2025', { startsOn: '2025-11-30', endsOn: '2025-12-02' }],
  ['Spring: Apr 27, 2026', { endsOn: '2026-04-27' }],
  ['Notes', undefined],
  ['Status', undefined],
  ['Feb 29, 2025', undefined],
  ['Apr 30-1, 2026', undefined],
])('cycle title %s', (title, expected) => {
  expect(cycleDates(title)).toEqual(expected);
});

test('check requires a valid personal token and the requested workspace', async () => {
  const f = fixture();
  await mondayConnector.check(f.ctx);
  await expect(
    mondayConnector.check({ ...f.ctx, credentials: { token: 'other' } }),
  ).rejects.toMatchObject({ code: 'auth_failed' });
  await expect(
    mondayConnector.check({
      ...f.ctx,
      config: { ...f.ctx.config, workspaceId: '999999' },
    }),
  ).rejects.toMatchObject({ code: 'unexpected_response' });
  expect(f.calls).toHaveLength(3);
  expect(queries.Check).toContain('me { id }');
  expect(queries.Check).toContain('workspaces(ids: [$ws])');
});

test('fetch rejects an unknown workspace even when board discovery succeeds with no rows', async () => {
  const f = fixture();
  f.ctx.config.workspaceId = '999999';
  await expect(f.snapshot()).rejects.toMatchObject({
    code: 'unexpected_response',
  });
  expect(f.calls.map((c) => c.operationName)).toEqual(['Boards', 'Check']);
});

test('fetch shares the complexity budget when confirming an empty workspace', async () => {
  const f = fixture(
    { budget: 1_000_000, resetSeconds: 8 },
    { workspaceId: '700000', boards: [] },
  );
  expect(await f.snapshot()).toEqual({ boards: [], roster: [], auditions: [] });
  expect(f.calls.map((c) => c.operationName)).toEqual(['Boards', 'Check']);
  expect(f.sleeps).toEqual([8000]);
});

test('an empty page after 50 boards ends discovery without a workspace check', async () => {
  const scenario = renderMonday(plan, { otherBoards: 50 });
  scenario.boards = scenario.boards.slice(-50);
  const f = fixture({}, scenario);
  expect((await f.snapshot()).boards).toHaveLength(50);
  expect(f.calls.map((c) => c.operationName)).toEqual(['Boards', 'Boards']);
});

test('fake rejects unrecognized text even with a known operation name', async () => {
  const f = fixture();
  const response = await f.ctx.http.fetch('https://api.monday.com/v2', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: f.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationName: 'Check',
      query: 'query Check { me { id } }',
      variables: { ws: f.ctx.config.workspaceId },
    }),
  });
  expect(response.status).toBe(400);
});

function gqlError(
  code: string,
  message = 'Synthetic failure',
  retry_in_seconds = 5,
) {
  return Response.json({
    data: {},
    errors: [{ message, extensions: { code, retry_in_seconds } }],
  });
}

test.each([
  ['HTTP 401', () => [new Response(null, { status: 401 })], 'auth_failed', 1],
  ['HTTP 403', () => [new Response(null, { status: 403 })], 'auth_failed', 1],
  [
    'GraphQL permission',
    () => [gqlError('UserUnauthorizedException')],
    'auth_failed',
    1,
  ],
  [
    'GraphQL disabled user',
    () => [gqlError('USER_ACCESS_DENIED')],
    'auth_failed',
    1,
  ],
  [
    'GraphQL complexity',
    () =>
      Array.from({ length: 4 }, () => gqlError('COMPLEXITY_BUDGET_EXHAUSTED')),
    'rate_limited',
    4,
  ],
  [
    'HTTP 429',
    () => Array.from({ length: 4 }, () => new Response(null, { status: 429 })),
    'rate_limited',
    4,
  ],
  [
    'HTTP 502',
    () => Array.from({ length: 3 }, () => new Response(null, { status: 502 })),
    'unreachable',
    3,
  ],
  [
    'network',
    () => Array.from({ length: 3 }, () => 'network' as const),
    'unreachable',
    3,
  ],
  [
    'redirect',
    () => [
      new Response(null, {
        status: 302,
        headers: { Location: 'https://example.test' },
      }),
    ],
    'unexpected_response',
    1,
  ],
  ['missing data', () => [Response.json({})], 'unexpected_response', 1],
  ['invalid JSON', () => [new Response('{')], 'unexpected_response', 1],
  [
    'invalid schema',
    () => [
      Response.json({ data: { boards: [], complexity: { after: 'bad' } } }),
    ],
    'unexpected_response',
    1,
  ],
] as const)(
  '%s maps to a fixed code with a bounded attempt count',
  async (_label, failures, code, count) => {
    const f = fixture({ failures: failures() });
    await expect(f.snapshot()).rejects.toMatchObject({ code });
    expect(f.calls).toHaveLength(count);
    if (code === 'rate_limited') expect(f.sleeps).toHaveLength(3);
    expectNoCanaries(f.logs.text(), [f.token]);
  },
);

test('complexity and rate delays advance the injected clock, respect the 60s cap and retry the same operation', async () => {
  const f = fixture({
    failures: [
      gqlError('COMPLEXITY_BUDGET_EXHAUSTED'),
      new Response(null, { status: 429, headers: { 'Retry-After': '180' } }),
      Response.json({
        errors: [
          {
            extensions: { code: 'RATE_LIMIT_EXCEEDED', reset_in_x_seconds: 7 },
          },
        ],
      }),
    ],
  });
  await f.snapshot();
  expect(f.sleeps).toEqual([5000, 60000, 7000]);
  expect(
    f.calls.slice(0, 4).map((c) => c.at - SYNTHETIC_NOW.epochMilliseconds),
  ).toEqual([0, 5000, 65000, 72000]);
  expect(
    f.calls
      .slice(0, 4)
      .every((c) => c.operationName === 'Boards' && c.variables.page === 1),
  ).toBe(true);
});

test('a low complexity budget delays the next query until reset and never sleeps after the last one', async () => {
  const f = fixture({ budget: 1_001_000, cost: 1000, resetSeconds: 8 });
  await f.snapshot();
  expect(
    f.calls.slice(0, 4).map((c) => c.at - SYNTHETIC_NOW.epochMilliseconds),
  ).toEqual([0, 0, 8000, 8000]);
  expect(f.sleeps).toEqual([8000, 8000]);
});

test('network and server failures recover within two retries', async () => {
  const f = fixture({
    failures: ['network', new Response(null, { status: 502 })],
  });
  await mondayConnector.check(f.ctx);
  expect(f.calls).toHaveLength(3);
});

test('guard violations and cancellation never retry', async () => {
  const f = fixture();
  let calls = 0;
  f.ctx.http.fetch = () => {
    calls++;
    return Promise.reject(new ImportError('blocked_address'));
  };
  await expect(mondayConnector.check(f.ctx)).rejects.toMatchObject({
    code: 'blocked_address',
  });
  expect(calls).toBe(1);
  f.abort.abort(new Error(f.token));
  const error: unknown = await mondayConnector
    .check(f.ctx)
    .catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'cancelled' });
  expect(calls).toBe(1);
  expectNoCanaries([error, f.logs.text()], [f.token]);
});

test('the 100th non-terminal page fails without sending a 101st query', async () => {
  const f = fixture({ endlessPages: true });
  await expect(f.snapshot()).rejects.toMatchObject({
    code: 'unexpected_response',
  });
  expect(f.calls.filter((c) => c.operationName === 'Items')).toHaveLength(1);
  expect(f.calls.filter((c) => c.operationName === 'MoreItems')).toHaveLength(
    99,
  );
});

test.each(['bad JSON', 'bad schema'])(
  'status settings reject %s without leaking the source',
  async (kind) => {
    const f = fixture();
    const col = f.scenario.boards[0]?.columns.find((c) => c.id === 'voice');
    if (!col) throw new Error('Missing column');
    col.settings_str =
      kind === 'bad JSON'
        ? f.token
        : JSON.stringify({ labels: { bad: f.token } });
    const error: unknown = await f.snapshot().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unexpected_response' });
    expectNoCanaries([error, f.logs.text()], [f.token]);
  },
);

test('invariant 10: notes survive in the snapshot only, neither provider errors nor tokens cross the diagnostics boundary', async () => {
  const note = canary('audition-notes');
  const token = canary('token');
  const marker = canary('provider');
  const f = fixture({
    token,
    failures: [gqlError('COMPLEXITY_BUDGET_EXHAUSTED', note)],
  });
  const input = f.scenario.boards
    .at(-1)
    ?.items[0]?.column_values.find((c) => c.id === 'notes');
  if (!input) throw new Error('Missing notes');
  input.text = note;
  const snapshot = await f.snapshot();
  expect(snapshot.auditions[0]?.auditionNotes).toBe(note);
  expect(f.logs.text()).toContain('COMPLEXITY_BUDGET_EXHAUSTED');
  expectNoCanaries(
    [f.logs.text(), snapshot.boards, snapshot.roster],
    [note, token],
  );
  const g = fixture({ token, failures: [gqlError(marker, note + token)] });
  const error: unknown = await g.snapshot().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'unexpected_response' });
  expectNoCanaries([error, g.logs.text()], [marker, token, note]);
});

test('invariant 10: a successful response reflecting the token cannot persist it in a record', async () => {
  const f = fixture();
  const item = f.scenario.boards[0]?.items[0];
  if (!item) throw new Error('Missing item');
  item.name = 'Echo ' + f.token;
  const error: unknown = await f.snapshot().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'unexpected_response' });
  expectNoCanaries([error, f.logs.text()], [f.token]);
});

test('invariant 10: a title override cannot copy notes into a personal field', async () => {
  const f = fixture();
  f.ctx.config.columns.bio = 'NOTES';
  await expect(f.snapshot()).rejects.toMatchObject({
    code: 'unexpected_response',
  });
});

test.each([
  ['Notes', undefined],
  ['  Panel Comments ', 'panel comments'],
  ['  NOTES ', 'Panel Comments'],
] as const)(
  'invariant 10: an unmatched archived board keeps %s labels private with notes override %s',
  async (title, override) => {
    const f = fixture();
    const marker = canary('archived-note');
    const board = f.scenario.boards.at(-1);
    const notes = board?.columns.find((c) => c.id === 'notes');
    if (!board || !notes) throw new Error('Missing notes');
    board.name = 'Auditions 2024';
    board.state = 'archived';
    if (override) f.ctx.config.columns.notes = override;
    notes.title = title;
    notes.type = 'status';
    notes.settings_str = JSON.stringify({ labels: { 0: marker } });
    const snapshot = await f.snapshot();
    const archived = snapshot.boards.at(-1);
    expect(archived).toMatchObject({ role: 'other', state: 'archived' });
    expect(snapshot.auditions).toEqual([]);
    expectNoCanaries([snapshot, f.logs.text()], [marker]);
    expect(archived?.statusColumns.map((c) => c.columnId)).toEqual([
      'voice',
      'result',
    ]);
  },
);

test('invariant 10: a roster cannot turn date-titled notes into a cycle or observed directory labels', async () => {
  const f = fixture();
  const configured = canary('roster-note');
  const observed = canary('observed-roster-note');
  const board = f.scenario.boards[0];
  const row = board?.items[0];
  if (!board || !row) throw new Error('Missing roster');
  f.ctx.config.columns.notes = 'Panel Dec 14, 2025';
  board.columns.push({
    id: 'panel',
    title: '  PANEL Dec 14, 2025 ',
    type: 'status',
    settings_str: JSON.stringify({ labels: { 0: configured } }),
  });
  row.column_values.push({
    id: 'panel',
    type: 'status',
    index: 1,
    label: observed,
    text: observed,
  });
  const snapshot = await f.snapshot();
  expectNoCanaries([snapshot, f.logs.text()], [configured, observed]);
  expect(snapshot.boards[0]?.cycles.some((c) => c.columnId === 'panel')).toBe(
    false,
  );
  expect(
    snapshot.roster[0]?.cycleStatuses.some((c) => c.columnId === 'panel'),
  ).toBe(false);
});

test.each(['email', 'voicePart', 'sectionLeader'] as const)(
  'invariant 10: a roster cannot read notes as %s',
  async (field) => {
    const f = fixture();
    const marker = canary('aliased-note');
    const board = f.scenario.boards.at(-1);
    const value = board?.items[0]?.column_values.find((c) => c.id === 'notes');
    if (!board || !value) throw new Error('Missing notes');
    board.name = 'Roster 2023-24';
    value.text = marker;
    f.ctx.config.columns[field] = ' NOTES ';
    const error: unknown = await f.snapshot().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unexpected_response' });
    expectNoCanaries([error, f.logs.text()], [marker]);
  },
);

test.each([
  ['title', 'other_notes', ' NOTES '],
  ['ID', 'notes', 'Unrelated status'],
] as const)(
  'invariant 10: a duplicate audition notes column %s fails before reading items',
  async (_kind, id, title) => {
    const f = fixture();
    const marker = canary('ambiguous-note');
    const board = f.scenario.boards.at(-1);
    if (!board) throw new Error('Missing board');
    board.columns.push({
      id,
      title,
      type: 'status',
      settings_str: JSON.stringify({ labels: { 0: marker } }),
    });
    const error: unknown = await f.snapshot().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unexpected_response' });
    expect(
      f.calls.some(
        (c) => c.operationName === 'Items' && c.variables.board[0] === board.id,
      ),
    ).toBe(false);
    expectNoCanaries([error, f.logs.text()], [marker]);
  },
);

test.each(['Notes', '  Panel Comments  '])(
  'invariant 10: %s status labels stay out of directory records, including labels absent from settings',
  async (title) => {
    const f = fixture();
    const configured = canary('configured-note');
    const observed = canary('observed-note');
    const board = f.scenario.boards.at(-1);
    const notes = board?.columns.find((c) => c.id === 'notes');
    if (!board || !notes) throw new Error('Missing notes');
    if (title !== 'Notes') f.ctx.config.columns.notes = 'panel comments';
    notes.title = title;
    notes.type = 'status';
    notes.settings_str = JSON.stringify({ labels: { 0: configured } });
    for (const [i, row] of board.items.entries()) {
      const value = row.column_values.find((c) => c.id === notes.id);
      if (!value) throw new Error('Missing note value');
      const label = i === 0 ? configured : observed;
      Object.assign(value, {
        type: 'status',
        index: i === 0 ? 0 : 1,
        label,
        text: label,
      });
    }
    const { boards, roster, auditions } = await f.snapshot();
    expect(auditions[0]?.auditionNotes).toBe(configured);
    expect(auditions[1]?.auditionNotes).toBe(observed);
    const publicFields = auditions.map((row) => ({
      ...row,
      auditionNotes: undefined,
    }));
    expectNoCanaries(
      [boards, roster, publicFields, f.logs.text()],
      [configured, observed],
    );
  },
);

test('invariant 10: a reflected token in a cursor never enters a continuation request', async () => {
  const token = canary('cursor-token');
  const f = fixture({
    token,
    endlessPages: true,
    cursorPrefix: 'opaque-' + token + '-',
  });
  const error: unknown = await f.snapshot().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'unexpected_response' });
  expect(f.calls.map((c) => c.operationName)).toEqual(['Boards', 'Items']);
  expectNoCanaries(
    [error, f.logs.text(), f.calls.map((c) => c.variables)],
    [token],
  );
});

test('a cancelled gig still has a cycle ending on its scheduled performance date', async () => {
  const org = generateOrg({ seed: 'monday-7', shape: 'tiny' });
  const gig = org.rows.production.find((p) => p.state === 'cancelled');
  if (!gig) throw new Error('Missing cancelled gig');
  const event = org.rows.event.find((e) => e.productionId === gig.id);
  if (!event) throw new Error('Missing scheduled performance');
  expect(event.status).toBe('cancelled');
  const { boards } = await fixture({}, renderMonday(org)).snapshot();
  const seasonIndex = org.rows.season.findIndex((s) => s.id === gig.seasonId);
  const cycle = org.rows.production
    .filter((p) => p.seasonId === gig.seasonId)
    .indexOf(gig);
  expect(boards[seasonIndex]?.cycles[cycle]?.endsOn).toBe(
    event.startsAt.toZonedDateTimeISO(event.timeZone).toPlainDate().toString(),
  );
});

test('calendar-year seasons render as discoverable roster boards under the default pattern', async () => {
  const org = generateOrg({
    seed: 'monday',
    shape: { ...PRESETS.tiny, seasonStartMonth: 1 },
  });
  const { boards, roster } = await fixture({}, renderMonday(org)).snapshot();
  expect(
    boards.filter((b) => b.role === 'roster').map((b) => b.seasonLabel),
  ).toEqual(['2026-26', '2027-27', '2028-28']);
  expect(roster).toHaveLength(org.rows.sectionAssignment.length);
});

function interruptedBody(code: string, marker: string) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":'));
      },
      pull(controller) {
        // The guarded response can fail after some bytes have been read.
        controller.error(Object.assign(new Error(marker), { code }));
      },
    }),
  );
}

test('mid-stream timeout and disconnect recover by replaying the same query', async () => {
  const marker = canary('stream');
  const f = fixture({
    failures: [
      interruptedBody('timeout', marker),
      interruptedBody('connect_failed', marker),
    ],
  });
  await mondayConnector.check(f.ctx);
  expect(f.calls.map((c) => c.operationName)).toEqual([
    'Check',
    'Check',
    'Check',
  ]);
  expectNoCanaries(f.logs.text(), [marker, f.token]);
});

test.each(['timeout', 'connect_failed'])(
  'mid-stream %s shares the network and server retry budget',
  async (code) => {
    const marker = canary('stream');
    const f = fixture({
      failures: [
        'network',
        new Response(null, { status: 502 }),
        interruptedBody(code, marker),
      ],
    });
    const error: unknown = await f.snapshot().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unreachable', retryable: true });
    expect(f.calls).toHaveLength(3);
    expectNoCanaries([error, f.logs.text()], [marker, f.token]);
  },
);

test('a mid-stream guard size violation stops immediately without leaking the body error', async () => {
  const marker = canary('size');
  const f = fixture({
    failures: [interruptedBody('response_too_large', marker)],
  });
  const error: unknown = await f.snapshot().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'too_large', retryable: false });
  expect(f.calls).toHaveLength(1);
  expectNoCanaries([error, f.logs.text()], [marker, f.token]);
});

test.each([401, 403, 502])(
  'HTTP %i cancels the unread stream before returning or retrying',
  async (status) => {
    const marker = canary('discard');
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled++;
        return Promise.reject(new Error(marker));
      },
    });
    const f = fixture({ failures: [new Response(body, { status })] });
    const result: unknown = await mondayConnector
      .check(f.ctx)
      .catch((e: unknown) => e);
    if (status === 502) expect(result).toBeUndefined();
    else expect(result).toMatchObject({ code: 'auth_failed' });
    expect(f.calls).toHaveLength(status === 502 ? 2 : 1);
    expect(cancelled).toBe(1);
    expectNoCanaries([result, f.logs.text()], [marker, f.token]);
  },
);

test('invariant 10: a board matching both name patterns fails before notes can be treated as roster fields', async () => {
  const note = canary('overlap');
  const f = fixture();
  const board = f.scenario.boards.at(-1);
  const notes = board?.columns.find((c) => c.id === 'notes');
  if (!board || !notes) throw new Error('Missing notes');
  notes.type = 'status';
  notes.settings_str = JSON.stringify({ labels: { 0: note } });
  f.ctx.config.rosterBoardPattern = '^.*$';
  f.ctx.config.columns.email = 'Notes';
  const error: unknown = await f.snapshot().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'unexpected_response' });
  expect(
    f.calls.some(
      (c) => c.operationName === 'Items' && c.variables.board[0] === board.id,
    ),
  ).toBe(false);
  expectNoCanaries([error, f.logs.text()], [note, f.token]);
});

test('roster and audition boards cannot share a monday.item identity in one fetch', async () => {
  const f = fixture();
  const singer = f.scenario.boards[0]?.items[0];
  const applicant = f.scenario.boards.at(-1)?.items[0];
  if (!singer || !applicant) throw new Error('Missing synthetic items');
  applicant.id = singer.id;
  await expect(f.snapshot()).rejects.toMatchObject({
    code: 'unexpected_response',
  });
});
