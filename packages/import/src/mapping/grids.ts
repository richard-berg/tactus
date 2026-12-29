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
import {
  normalizeName,
  type IdentityCluster,
  type IdentityResult,
} from '../identity/index.ts';
import { unresolvedRow, type rsvpValues } from './attendance-reviews.ts';
import { accountKey, required } from './people.ts';
import type { ScheduleResult } from './schedule.ts';

type Forecast = keyof z.infer<typeof rsvpValues.value>;
type Mark = z.infer<typeof ChoirGeniusAttendance>['value'];

interface Cells {
  forecast: Map<string, Forecast>;
  attendance: Map<string, Mark>;
  skipped: { cancelled: number; untracked: number };
}
interface Row extends Cells, ChoirGeniusGridRow {
  cellCount: number;
  conflict: boolean;
}

export interface PersonGrid extends Cells {
  orgPersonId: ExternalKey;
}

function add<T extends string>(
  row: Row,
  cells: Map<string, T>,
  eventKey: string,
  value: T,
) {
  // Identical display names share one source row key. If the same cell has
  // incompatible values, there is no safe assignment for this row.
  if (cells.has(eventKey) && cells.get(eventKey) !== value) row.conflict = true;
  else cells.set(eventKey, value);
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
      skipped: { cancelled: 0, untracked: 0 },
      cellCount: 0,
      conflict: false,
    });
  }
  function rowOf(cell: {
    rowKey: string;
    eventKey: string;
    accountId?: string | undefined;
  }) {
    const row = required(rows.get(cell.rowKey));
    if (cell.accountId !== undefined && cell.accountId !== row.accountId)
      throw new ImportError('unexpected_response');
    row.cellCount++;
    return { row, event: required(schedule.events.get(cell.eventKey)) };
  }
  for await (const cell of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.forecast',
  )) {
    const { row } = rowOf(cell);
    const { value } = cell;
    // Leave, invitation and application codes are distinct in the snapshot. None imply intent.
    if (value === '1' || value === '0.5' || value === '0' || value === 'v')
      add(row, row.forecast, cell.eventKey, value);
  }
  for await (const cell of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.attendance',
  )) {
    const { row, event } = rowOf(cell);
    // A mark we will never write cannot contradict another row's mark.
    if (event.isCancelled) row.skipped.cancelled++;
    else if (!event.tracksAttendance) row.skipped.untracked++;
    else add(row, row.attendance, cell.eventKey, cell.value);
  }
  return rows;
}

/** Find every participant, including equal copies of one side of a dispute.
 * No row wins by appearing first in the export. */
function conflicts(targets: Map<Row, IdentityCluster>) {
  const result = new Set<Row>();
  const groups = Map.groupBy(targets, ([, cluster]) => cluster);
  for (const [cluster, group] of groups) {
    if (cluster.skipped || group.length < 2) continue;
    for (const kind of ['forecast', 'attendance'] as const) {
      const values = new Map<string, string | null>();
      for (const [row] of group) {
        if (row.conflict) continue;
        for (const [event, value] of row[kind]) {
          const previous = values.get(event);
          values.set(
            event,
            previous === undefined || previous === value ? value : null,
          );
        }
      }
      for (const [row] of group) {
        for (const event of row[kind].keys()) {
          if (values.get(event) === null) {
            result.add(row);
            break;
          }
        }
      }
    }
  }
  return result;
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
  const targets = new Map<Row, IdentityCluster>();
  for (const row of rows.values()) {
    if (row.accountId)
      targets.set(
        row,
        required(identity.clusterOf(accountKey(sourceId, row.accountId))),
      );
  }
  // A reviewed identity merge may combine conflicting CG accounts. Offer
  // each such row for review, restricted to its linked person or drop.
  const merged = conflicts(targets);
  const reviews = [];
  for (const row of rows.values()) {
    const linked = targets.get(row);
    if (linked?.skipped) continue;
    // A renamed account can leave a previously ambiguous row with one
    // match. Its saved drop or assignment still applies to this row name.
    const key = subjectKey(sourceId, unresolvedRow.kind, row.rowKey);
    const saved = input.savedDecision?.(unresolvedRow, key, row.rowName);
    const conflict = row.conflict || merged.has(row);
    if (linked && !conflict && !saved) continue;
    targets.delete(row);
    if (!row.conflict && saved?.action === 'assign') {
      const target = identity.clusterOf(saved.clusterKey);
      if (target && (!linked || target === linked)) targets.set(row, target);
    }
    reviews.push({ row, key, linked, saved, conflict });
  }
  // Compare all saved assignments together, without displacing established facts.
  const assigned = conflicts(targets);
  const byName = Map.groupBy(
    identity.clusters.filter((c) => !c.skipped),
    (c) => normalizeName(c.displayName)?.full,
  );
  for (const { row, key, linked, saved, conflict } of reviews) {
    const { rowKey, rowName, resolution, cellCount } = row;
    const full = normalizeName(rowName)?.full;
    const matches = linked ? [linked] : full ? (byName.get(full) ?? []) : [];
    const reopen =
      saved?.action === 'assign' && (!targets.has(row) || assigned.has(row));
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
        ...((reopen || conflict) && { conflict: true }),
      },
      blocking: linked !== undefined && conflict,
      reopen,
      defaultValue: { action: 'drop' },
      sortKey: rowKey,
    });
    if (choice.action === 'drop') targets.delete(row);
  }

  const grids = new Map<string, PersonGrid>();
  for (const [row, { clusterId, primaryKey, skipped }] of targets) {
    if (skipped) continue;
    const current = grids.get(clusterId);
    if (!current) {
      grids.set(clusterId, {
        orgPersonId: primaryKey,
        forecast: row.forecast,
        attendance: row.attendance,
        skipped: row.skipped,
      });
      continue;
    }
    for (const [event, value] of row.forecast)
      current.forecast.set(event, value);
    for (const [event, value] of row.attendance)
      current.attendance.set(event, value);
    current.skipped.cancelled += row.skipped.cancelled;
    current.skipped.untracked += row.skipped.untracked;
  }
  return grids;
}
