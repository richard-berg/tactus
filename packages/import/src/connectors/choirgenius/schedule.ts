import { Temporal } from '@tactus/clock';
import {
  ChoirGeniusAttendance,
  ChoirGeniusEvent,
  ChoirGeniusForecast,
  type ChoirGeniusAccount,
  type ChoirGeniusGridRow,
  type ChoirGeniusRecords,
} from '@tactus/domain';
import { z } from 'zod';
import { fingerprint } from '../../framework/canonical.ts';
import type { ConnectorContext } from '../../framework/connector.ts';
import { ImportError } from '../../framework/import-error.ts';
import type { SnapshotWriter } from '../../framework/snapshot.ts';
import { parseGridCsv, type GridCsv } from './grid-csv.ts';
import { parseCatalog, type Report } from './parser.ts';
import type {
  ChoirGeniusSession,
  ChoirGeniusSessionContext,
} from './session.ts';

type Context = ChoirGeniusSessionContext &
  Pick<ConnectorContext<unknown, unknown>, 'progress'>;
type Writer = SnapshotWriter<typeof ChoirGeniusRecords>;
type Day = Temporal.PlainDate;

function wireDay(day: Day): string {
  const iso = day.toString();
  return iso.slice(5) + '-' + iso.slice(0, 4);
}

export function gridWindows(start: Day, today: Day) {
  const through = today.add({ years: 1 });
  const windows = [];
  let from = start;
  while (Temporal.PlainDate.compare(from, through) <= 0) {
    const last = from.add({ days: 365 });
    const to = Temporal.PlainDate.compare(last, through) > 0 ? through : last;
    const next = to.add({ days: 1 });
    windows.push({ from, to, start: wireDay(from), end: wireDay(next) });
    from = next;
  }
  return windows;
}

const count = z
  .string()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.int().nonnegative());
const local = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u)
  .transform((v) => v.replace(' ', 'T'));
const pageSchema = z.object({
  draw: z.int(),
  recordsTotal: count,
  recordsFiltered: count,
  data: z
    .array(
      z.object({
        event_id: z.string(),
        DT_RowId: z.string(),
        event_type: z.string(),
        label: z.string(),
        date: z.string(),
        start: local,
        end: local,
      }),
    )
    .max(100),
});

async function inventory(
  ctx: Context,
  session: ChoirGeniusSession,
  start: Day,
) {
  const events = new Map<string, ChoirGeniusEvent>();
  const ids = new Set<string>();
  let total: number | undefined;
  let issues = 0;
  // Overlap the listing by a day too. The source's start predicate has
  // varied between exclusive and inclusive versions.
  const search = 'start>' + wireDay(start.subtract({ days: 1 }));
  for (let draw = 1; draw <= 200; draw++) {
    const body = await session.accounts(
      new URLSearchParams({
        class: 'ManageEventsTable',
        'search[value]': search,
        'search[regex]': 'false',
        draw: String(draw),
        start: String(ids.size),
        length: '100',
      }),
    );
    const page = pageSchema.parse(JSON.parse(body));
    total ??= page.recordsFiltered;
    if (
      page.draw !== draw ||
      page.recordsFiltered !== total ||
      page.recordsTotal < total ||
      total > 20000 ||
      ids.size + page.data.length > total ||
      (page.data.length === 0 && ids.size !== total)
    )
      throw new ImportError('unexpected_response');
    for (const row of page.data) {
      const id = row.event_id;
      if (id !== row.DT_RowId || ids.has(id))
        throw new ImportError('unexpected_response');
      ids.add(id);
      const begins = Temporal.PlainDateTime.from(row.start);
      const ends = Temporal.PlainDateTime.from(row.end);
      const date = begins.toPlainDate();
      const dateOnly = row.date === wireDay(date);
      const fullDay =
        date.equals(ends.toPlainDate()) &&
        row.start.endsWith('T00:00:00') &&
        row.end.endsWith('T23:59:00');
      if (fullDay !== dateOnly) issues++;
      const event = ChoirGeniusEvent.parse({
        eventKey: id,
        eventId: id,
        typeId: row.event_type,
        title: row.label,
        date: date.toString(),
        startsAt: row.start,
        endsAt: row.end,
        derived: false,
        ...(fullDay === dateOnly ? { allDay: fullDay } : {}),
      });
      if (Temporal.PlainDate.compare(date, start) >= 0) events.set(id, event);
    }
    ctx.progress({ phase: 'cg.events', done: ids.size, total });
    if (ids.size === total) return { events, issues };
  }
  throw new ImportError('unexpected_response');
}

function rowResolver(accounts: readonly ChoirGeniusAccount[]) {
  const ids = new Map<string, string | null>();
  for (const { displayName, accountId } of accounts) {
    ids.set(displayName, ids.has(displayName) ? null : accountId);
  }
  const rows = new Map<string, ChoirGeniusGridRow>();
  return async (rowName: string, out: Writer) => {
    const known = rows.get(rowName);
    if (known) return known;
    const id = ids.get(rowName);
    const row: ChoirGeniusGridRow = {
      rowKey: fingerprint(rowName),
      rowName,
      ...(id === undefined
        ? { resolution: 'no_account' }
        : id === null
          ? { resolution: 'ambiguous' }
          : { resolution: 'resolved', accountId: id }),
    };
    rows.set(rowName, row);
    await out.write('choirgenius.grid_row', row);
    return row;
  };
}

function problem(grid: Report, column: number) {
  return Object.assign(new ImportError('unexpected_response'), {
    grid,
    column,
  });
}

async function writeWindow(
  ctx: Context,
  out: Writer,
  resolve: ReturnType<typeof rowResolver>,
  events: ReadonlyMap<string, ChoirGeniusEvent>,
  report: Report,
  typeId: string,
  window: ReturnType<typeof gridWindows>[number],
  body: string,
): Promise<ImportError | undefined> {
  let parsed: GridCsv;
  try {
    parsed = parseGridCsv(body);
  } catch (error) {
    if (error instanceof ImportError)
      return Object.assign(error, { grid: report });
    throw error;
  }
  const columns: { index: number; eventKey: string }[] = [];
  for (const [index, eventKey] of parsed.eventIds.entries()) {
    const date = parsed.dates[index];
    const event = events.get(eventKey);
    if (
      !date ||
      !event ||
      event.typeId !== typeId ||
      event.date !== date.toString() ||
      Temporal.PlainDate.compare(date, window.from) < 0
    )
      return problem(report, index + 1);
    if (Temporal.PlainDate.compare(date, window.to) <= 0)
      columns.push({ index, eventKey });
  }
  for (const { name, cells } of parsed.rows) {
    if (ctx.signal.aborted) throw new ImportError('cancelled');
    const { rowKey, accountId } = await resolve(name, out);
    for (const { index, eventKey } of columns) {
      const raw = cells[index];
      if (raw === null) continue;
      const value = raw === '.5' ? '0.5' : raw;
      const identity = {
        rowKey,
        eventKey,
        ...(accountId === undefined ? {} : { accountId }),
      };
      if (report === 'attendance') {
        const code = ChoirGeniusAttendance.shape.value.safeParse(value);
        if (!code.success) return problem(report, index + 1);
        await out.write('choirgenius.attendance', {
          ...identity,
          value: code.data,
        });
      } else {
        const code = ChoirGeniusForecast.shape.value.safeParse(value);
        if (!code.success) return problem(report, index + 1);
        await out.write('choirgenius.forecast', {
          ...identity,
          value: code.data,
        });
      }
    }
  }
  return undefined;
}

export async function fetchSchedule(
  ctx: Context,
  session: ChoirGeniusSession,
  accounts: readonly ChoirGeniusAccount[],
  out: Writer,
): Promise<ImportError | undefined> {
  const start = Temporal.PlainDate.from(ctx.config.historyFrom);
  const windows = gridWindows(
    start,
    ctx.clock.now().toZonedDateTimeISO('UTC').toPlainDate(),
  );
  const forms = {
    attendance: await session.reportTypes('attendance'),
    forecast: await session.reportTypes('forecast'),
  };
  const types = new Map([...forms.forecast, ...forms.attendance]);
  const catalog = new Map(
    parseCatalog('event_type', await session.vocabulary('event_type')).map(
      ({ id, name }) => [id, name],
    ),
  );
  const { events, issues } = await inventory(ctx, session, start);
  const discrepancies = new Set(
    [...catalog.keys(), ...types.keys()].filter(
      (id) =>
        catalog.get(id) !== forms.attendance.get(id) ||
        catalog.get(id) !== forms.forecast.get(id),
    ),
  );
  for (const event of events.values()) {
    if (!types.has(event.typeId)) discrepancies.add(event.typeId);
  }
  if (issues + discrepancies.size)
    ctx.progress({
      phase: 'cg.events.issues',
      done: issues + discrepancies.size,
    });
  for (const [typeId, name] of types)
    await out.write('choirgenius.event_type', { typeId, name });
  for (const event of events.values())
    await out.write('choirgenius.event', event);
  const resolve = rowResolver(accounts);
  for (const report of ['attendance', 'forecast'] as const) {
    const total = windows.length * forms[report].size;
    let done = 0;
    for (const typeId of forms[report].keys()) {
      for (const window of windows) {
        const body = await session.exportGrid(
          report,
          typeId,
          window.start,
          window.end,
        );
        const error = await writeWindow(
          ctx,
          out,
          resolve,
          events,
          report,
          typeId,
          window,
          body,
        );
        if (error) return error;
        ctx.progress({ phase: 'cg.' + report, done: ++done, total });
      }
    }
  }
  return undefined;
}
