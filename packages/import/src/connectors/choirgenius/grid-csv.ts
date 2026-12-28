import { Temporal } from '@tactus/clock';
import { parse } from 'csv-parse/sync';
import { ImportError } from '../../framework/import-error.ts';

export interface GridCsv {
  eventIds: string[];
  titles: string[];
  dates: Temporal.PlainDate[];
  rows: { name: string; cells: (string | null)[] }[];
}

function invalid(row: number, column: number): never {
  throw Object.assign(new ImportError('unexpected_response'), { row, column });
}

function dateCell(value: string, column: number): Temporal.PlainDate {
  const match = /^(\d\d)-(\d\d)-(\d{4})$/u.exec(value);
  if (!match) invalid(2, column);
  try {
    return Temporal.PlainDate.from(value.slice(6) + '-' + value.slice(0, 5));
  } catch {
    invalid(2, column);
  }
}

function tokenize(input: string): string[][] {
  try {
    // A single LF often precedes an otherwise CR-only export. Keep the two
    // empty header records when there are no event columns.
    return parse(input.replace(/^(?:\r\n?|\n)/u, ''), {
      relax_column_count: true,
      record_delimiter: ['\r\n', '\n', '\r'],
    });
  } catch (error) {
    // csv-parse errors may echo the entire field. Retain only positions.
    const row =
      error instanceof Error &&
      'records' in error &&
      typeof error.records === 'number'
        ? error.records
        : 0;
    const column =
      error instanceof Error &&
      'index' in error &&
      typeof error.index === 'number'
        ? error.index
        : 0;
    invalid(row, column);
  }
}

export function parseGridCsv(input: string): GridCsv {
  const records = tokenize(input);
  const [ids, titles, dates] = records;
  if (!ids || ids[0]?.trim() !== 'whole_name') invalid(0, 0);
  if (!titles || titles[0]?.trim() !== '') invalid(1, 0);
  if (!dates || !['', 'Name'].includes(dates[0]?.trim() ?? '-')) invalid(2, 0);
  for (const [index, row] of records.entries()) {
    if (row.length !== ids.length)
      invalid(index, Math.min(row.length, ids.length));
  }
  const seen = new Set<string>();
  const eventIds = ids.slice(1).map((value, i) => {
    const id = value.trim();
    if (!/^\d{1,512}$/u.test(id) || seen.has(id)) invalid(0, i + 1);
    seen.add(id);
    return id;
  });
  return {
    eventIds,
    titles: titles.slice(1).map((value) => value.trim()),
    dates: dates.slice(1).map((cell, i) => dateCell(cell.trim(), i + 1)),
    rows: records.slice(3).map((row, i) => {
      const name = row[0]?.trim().normalize('NFC');
      if (!name) invalid(i + 3, 0);
      return { name, cells: row.slice(1).map((value) => value.trim() || null) };
    }),
  };
}
