import { readFileSync, writeFileSync } from 'node:fs';
import {
  calibrationSheetSchema,
  compareToSheet,
  renderCalibrationReport,
} from '../calibration.ts';
import { generateOrg } from '../generate.ts';
import { measureShape } from '../measure.ts';

const source = new URL(
  '../../calibration/reference-choir.json',
  import.meta.url,
);
function readSheet() {
  const text = readFileSync(source, 'utf8');
  try {
    return calibrationSheetSchema.parse(JSON.parse(text));
  } catch {
    throw new Error('Invalid aggregate calibration sheet');
  }
}
const sheet = readSheet();
const perSeed = Array.from({ length: 20 }, (_, n) =>
  measureShape([generateOrg({ seed: String(n), shape: 'reference' })], {
    seasons: sheet.seasonCount,
  }),
);
const rows = compareToSheet(sheet, perSeed);
writeFileSync(
  new URL('reference-choir-report.md', source),
  renderCalibrationReport(rows, sheet),
);
if (rows.some((row) => !row.pass)) process.exitCode = 1;
