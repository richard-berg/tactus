import {
  ChoirGeniusRecords,
  type ChoirGeniusAttendance,
  type ChoirGeniusGridRow,
  type ExternalKey,
} from '@tactus/domain';
import type { z } from 'zod';
import {
  ImportError,
  subjectKey,
  type StageInput,
} from '../framework/index.ts';
import { normalizeName, type IdentityResult } from '../identity/index.ts';
import { unresolvedRow, type rsvpValues } from './attendance-reviews.ts';
import { accountKey, required } from './people.ts';
import type { ScheduleResult } from './schedule.ts';

type Forecast = keyof z.infer<typeof rsvpValues.value>;
type Mark = z.infer<typeof ChoirGeniusAttendance>['value'];

interface Cells {
  forecast: Map<string, Forecast>;
  attendance: Map<string, Mark>;
}
interface Row extends Cells, ChoirGeniusGridRow {
  cellCount: number;
}

export interface PersonGrid extends Cells {
  orgPersonId: ExternalKey;
}

function add<T extends string>(
  cells: Map<string, T>,
  eventKey: string,
  value: T,
) {
  if (cells.has(eventKey) && cells.get(eventKey) !== value)
    throw new ImportError('unexpected_response');
  cells.set(eventKey, value);
}

async function readRows(
  input: StageInput,
  sourceId: string,
  schedule: ScheduleResult,
) {
  const rows = new Map<string, Row>();
  for await (const row of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.grid_row',
  )) {
    if (
      rows.has(row.rowKey) ||
      (row.resolution === 'resolved') !== (row.accountId !== undefined)
    )
      throw new ImportError('unexpected_response');
    rows.set(row.rowKey, {
      ...row,
      forecast: new Map(),
      attendance: new Map(),
      cellCount: 0,
    });
  }
  function rowOf(cell: {
    rowKey: string;
    eventKey: string;
    accountId?: string | undefined;
  }) {
    const row = required(rows.get(cell.rowKey));
    if (
      !schedule.events.has(cell.eventKey) ||
      (cell.accountId !== undefined && cell.accountId !== row.accountId)
    )
      throw new ImportError('unexpected_response');
    row.cellCount++;
    return row;
  }
  for await (const cell of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.forecast',
  )) {
    const row = rowOf(cell);
    const { value } = cell;
    // Leave, invitation and application codes are distinct in the snapshot. None imply intent.
    if (value === '1' || value === '0.5' || value === '0' || value === 'v')
      add(row.forecast, cell.eventKey, value);
  }
  for await (const cell of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.attendance',
  )) {
    add(rowOf(cell).attendance, cell.eventKey, cell.value);
  }
  return rows;
}

function conflicts(current: PersonGrid, row: Row) {
  for (const kind of ['forecast', 'attendance'] as const) {
    for (const [event, value] of row[kind]) {
      const existing = current[kind].get(event);
      if (existing !== undefined && value !== existing) return true;
    }
  }
  return false;
}

/** Resolve once so an explicitly assigned row drives both a Partial override and the
 * corresponding RSVP. Never use a suggested name match to choose a person. */
export async function mapGrids(
  input: StageInput,
  sourceId: string,
  schedule: ScheduleResult,
) {
  const identity = input.prior<IdentityResult>('identity');
  const rows = await readRows(input, sourceId, schedule);
  const grids = new Map<string, PersonGrid>();
  function merge(row: Row, key: ExternalKey) {
    const cluster = required(identity.clusterOf(key));
    if (cluster.skipped) return;
    const { clusterId, primaryKey } = cluster;
    const current = grids.get(clusterId);
    if (!current) {
      grids.set(clusterId, {
        orgPersonId: primaryKey,
        forecast: row.forecast,
        attendance: row.attendance,
      });
      return;
    }
    for (const [event, value] of row.forecast)
      add(current.forecast, event, value);
    for (const [event, value] of row.attendance)
      add(current.attendance, event, value);
  }
  // Establish known facts before checking any manual assignments.
  for (const row of rows.values()) {
    if (row.accountId) merge(row, accountKey(sourceId, row.accountId));
  }
  const byName = Map.groupBy(
    identity.clusters.filter((c) => !c.skipped),
    (c) => normalizeName(c.displayName)?.full,
  );
  for (const row of rows.values()) {
    const { rowKey, rowName, resolution, cellCount } = row;
    if (resolution === 'resolved') continue;
    const full = normalizeName(rowName)?.full;
    const matches = full ? (byName.get(full) ?? []) : [];
    const key = subjectKey(sourceId, unresolvedRow.kind, rowKey);
    const saved = input.savedDecision?.(unresolvedRow, key, rowName);
    const target =
      saved?.action === 'assign'
        ? identity.clusterOf(saved.clusterKey)
        : undefined;
    const current = target && grids.get(target.clusterId);
    const reopen =
      saved?.action === 'assign' &&
      (!target || (current !== undefined && conflicts(current, row)));
    const choice = input.decide(unresolvedRow, {
      subjectKey: key,
      subject: rowName,
      proposal: {
        rowName,
        resolution,
        cellCount,
        matches: matches.map(({ primaryKey, displayName }) => ({
          clusterKey: primaryKey,
          displayName,
        })),
        ...(reopen && { conflict: true }),
      },
      blocking: false,
      reopen,
      defaultValue: { action: 'drop' },
      sortKey: rowKey,
    });
    if (choice.action === 'assign') merge(row, choice.clusterKey);
  }
  return grids;
}
