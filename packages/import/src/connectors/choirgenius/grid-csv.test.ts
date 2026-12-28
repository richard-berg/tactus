import { readFileSync } from 'node:fs';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { parseGridCsv } from './grid-csv.ts';

function shape(name: string) {
  return readFileSync(
    new URL('./fixtures/shapes/' + name + '.csv', import.meta.url),
    'utf8',
  );
}

test.each(['\r', '\n', '\r\n'])(
  'preserves event IDs and repeated dates in quoted CSV with %j separators',
  (ending) => {
    const grid = parseGridCsv(shape('attendance').replaceAll('\r', ending));
    expect(grid.eventIds).toEqual(['960001', '960002', '960003']);
    expect(grid.titles).toEqual([
      'Example, Open',
      'Example, Open',
      'Example Workshop',
    ]);
    expect(grid.dates.map((d) => d.toString())).toEqual([
      '2031-05-04',
      '2031-05-04',
      '2031-05-05',
    ]);
    expect(grid.rows[1]).toEqual({
      name: 'Bo Example',
      cells: ['0', null, '1'],
    });
    expect(grid.rows[2]?.cells).toEqual([null, null, null]);
  },
);

test('retains forecast legend codes and trims the Name header and values', () => {
  const parsed = parseGridCsv(shape('forecast'));
  expect(parsed.rows.flatMap((r) => r.cells).filter(Boolean)).toEqual([
    '1',
    '0.5',
    'v',
    '0',
    'LR',
    'LA',
    'LD',
    'I',
    'A',
    'AA',
    'AD',
  ]);
  expect(
    parseGridCsv('whole_name,1\n, Title \n Name ,02-29-2024\n Person , .5 ')
      .rows,
  ).toEqual([{ name: 'Person', cells: ['.5'] }]);
});

test('zero events retain both empty header records and every name', () => {
  const grid = parseGridCsv(shape('empty'));
  expect(grid.rows).toHaveLength(6);
  expect(grid.rows.every((r) => !r.cells.length)).toBe(true);
  expect(grid.eventIds).toEqual([]);
});

test.each([
  '',
  'whole_name,123\n,12-25-2026',
  'whole_name,1\n,SECRET\n,02-29-2025',
  'whole_name,1\n,SECRET\n,12-25-2026\nName,1,0',
  'whole_name,1\n,SECRET\n,12-25-2026\nName',
  'whole_name,\n,SECRET\n,12-25-2026',
  'whole_name,1,1\n,SECRET,B\n,12-25-2026,12-26-2026',
  'whole_name,1\n,"SECRET\n,12-25-2026',
])('malformed export %# exposes only row and column indexes', (input) => {
  const title = canary('title');
  try {
    parseGridCsv(input.replace('SECRET', title));
  } catch (error) {
    expect(error).toMatchObject({ code: 'unexpected_response' });
    expect(error).toHaveProperty('row', expect.any(Number));
    expect(error).toHaveProperty('column', expect.any(Number));
    expectNoCanaries(error, [title]);
    return;
  }
  throw new Error('Accepted a malformed grid');
});
