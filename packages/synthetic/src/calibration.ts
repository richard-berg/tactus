import { z } from 'zod';
import { PRESETS } from './shape.ts';

const count = z.int().nonnegative();
const mean = z
  .number()
  .nonnegative()
  .refine((n) => Math.round(n * 10) / 10 === n);
const rate = z
  .number()
  .min(0)
  .max(1)
  .refine((n) => Math.round(n * 100) / 100 === n);
function balanced(values: Record<string, number>) {
  const sum = Object.values(values).reduce(
    (total, n) => total + Math.round(100 * n),
    0,
  );
  return Math.abs(sum - 100) <= 2;
}
const sections = PRESETS.reference.sections.flatMap((parent) =>
  parent.sections.map((s) => s.abbreviation),
);
const stats = z.strictObject({
  activeMembersPerSeason: mean,
  sectionShares: z.record(z.enum(sections), rate).refine(balanced),
  returnRate: rate.nullable(),
  auditionsPerSeason: mean.nullable(),
  auditionAcceptRate: rate.nullable(),
  concertCyclesPerSeason: mean,
  gigsPerSeason: mean.nullable(),
  rehearsalsPerCycle: mean,
  retreatsPerSeason: mean.nullable(),
  rosterMix: z
    .strictObject({ yes: rate, partial: rate, maybe: rate, no: rate })
    .refine(balanced)
    .nullable(),
  rsvpResponseRate: rate,
  rsvpMix: z
    .strictObject({ yes: rate, partial: rate, no: rate })
    .refine(balanced),
  attendanceMix: z
    .strictObject({ full: rate, half: rate, zero: rate, blank: rate })
    .refine(balanced),
  absentGivenNoRsvp: rate.nullable(),
  awolShare: rate.nullable(),
  absencePoints: z
    .strictObject({ mean, atLeast2: rate, atLeast3: rate, atLeast4: rate })
    .nullable(),
  leavesPerSeason: mean.nullable(),
  chorusEmailsShare: rate.nullable(),
  socialEmailsShare: rate.nullable(),
  sectionLeadersPerSeason: mean.nullable(),
  sectionCoordinatorsPerSeason: mean.nullable(),
  nonSingers: count.nullable(),
});
export type ShapeStats = z.infer<typeof stats>;
export type StatKey = keyof ShapeStats;
const keys = stats.keyof().options;

interface Definition {
  kind: 'count' | 'mean' | 'rate' | 'mix' | 'absencePoints';
  core: boolean;
  /** For counts and ordinary means, a fraction of the target with a floor of one. */
  defaultTolerance: number;
}
const optionalRate = {
  kind: 'rate',
  core: false,
  defaultTolerance: 0.03,
} as const;
const ordinary = { kind: 'mean', core: false, defaultTolerance: 0.1 } as const;
const structure = { ...ordinary, defaultTolerance: 0.5 };
const mix = { kind: 'mix', core: true, defaultTolerance: 0.03 } as const;
export const STAT_DEFINITIONS: Record<StatKey, Definition> = {
  activeMembersPerSeason: { ...ordinary, core: true },
  sectionShares: mix,
  returnRate: optionalRate,
  auditionsPerSeason: ordinary,
  auditionAcceptRate: optionalRate,
  concertCyclesPerSeason: { ...structure, core: true },
  gigsPerSeason: structure,
  rehearsalsPerCycle: { ...structure, core: true },
  retreatsPerSeason: structure,
  rosterMix: { ...mix, core: false },
  rsvpResponseRate: { ...optionalRate, core: true },
  rsvpMix: mix,
  attendanceMix: mix,
  absentGivenNoRsvp: optionalRate,
  awolShare: optionalRate,
  absencePoints: { kind: 'absencePoints', core: false, defaultTolerance: 0.15 },
  leavesPerSeason: ordinary,
  chorusEmailsShare: optionalRate,
  socialEmailsShare: optionalRate,
  sectionLeadersPerSeason: ordinary,
  sectionCoordinatorsPerSeason: ordinary,
  nonSingers: { ...ordinary, kind: 'count' },
};

function tolerance(key: StatKey, part: string, target: number) {
  const { kind, defaultTolerance: t } = STAT_DEFINITIONS[key];
  if (kind === 'absencePoints') return part === 'mean' ? t * target : 0.04;
  if (kind === 'count' || (kind === 'mean' && t === ordinary.defaultTolerance))
    return Math.max(1, target * t);
  return t;
}
function entries(value: ShapeStats[StatKey]): [string, number][] {
  if (value === null) return [];
  return typeof value === 'number' ? [['', value]] : Object.entries(value);
}
export const calibrationSheetSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    preparedOn: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    method: z.enum(['by-hand', 'tactus-measure']),
    seasonCount: z.int().min(2).max(5),
    smallCellsSuppressed: z.literal(true),
    notes: z.string().max(280),
    stats,
    tolerances: z.partialRecord(stats.keyof(), z.number().nonnegative()),
  })
  .refine(
    (sheet) =>
      Object.keys(sheet.tolerances).length === 0 ||
      sheet.notes.trim().length > 0,
    { error: 'Explain tolerance changes in notes' },
  )
  .refine(
    (sheet) =>
      keys.every((key) => {
        const override = sheet.tolerances[key];
        if (override === undefined) return true;
        const targets = entries(sheet.stats[key]);
        return (
          targets.length > 0 &&
          targets.every(
            ([part, target]) => override >= tolerance(key, part, target),
          )
        );
      }),
    { error: 'Only loosen tolerances on measured statistics' },
  );
export type CalibrationSheet = z.infer<typeof calibrationSheetSchema>;

export interface CalibrationRow {
  key: StatKey;
  target: number | null;
  mean: number | null;
  min: number | null;
  max: number | null;
  tolerance: number | null;
  pass: boolean;
  /** The components of a mix or of absence points, each with its own comparison. */
  components: Record<string, CalibrationRow>;
}
const empty = {
  target: null,
  mean: null,
  min: null,
  max: null,
  tolerance: null,
};
function compare(
  key: StatKey,
  part: string,
  target: number,
  seeds: ShapeStats[],
  override: number | undefined,
): CalibrationRow {
  const limit = override ?? tolerance(key, part, target);
  const values = seeds.flatMap((seed) =>
    entries(seed[key])
      .filter(([label]) => label === part)
      .map(([, n]) => n),
  );
  if (!values.length || values.length !== seeds.length)
    return {
      ...empty,
      key,
      target,
      tolerance: limit,
      pass: false,
      components: {},
    };
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const pass =
    Math.abs(average - target) <= limit + 1e-12 &&
    values.every((value) => Math.abs(value - target) <= 3 * limit + 1e-12);
  return {
    key,
    target,
    mean: average,
    min: Math.min(...values),
    max: Math.max(...values),
    tolerance: limit,
    pass,
    components: {},
  };
}
export function compareToSheet(
  sheet: CalibrationSheet,
  perSeed: ShapeStats[],
): CalibrationRow[] {
  return keys.map((key) => {
    const target = sheet.stats[key];
    const override = sheet.tolerances[key];
    if (typeof target === 'number')
      return compare(key, '', target, perSeed, override);
    const components = Object.fromEntries(
      entries(target).map(([part, n]) => [
        part,
        compare(key, part, n, perSeed, override),
      ]),
    );
    return {
      ...empty,
      key,
      pass: Object.values(components).every((c) => c.pass),
      components,
    };
  });
}
function format(n: number | null) {
  return n === null ? '—' : String(Number(n.toFixed(5)));
}
function cell(row: CalibrationRow, read: (part: CalibrationRow) => string) {
  const components = Object.entries(row.components);
  return components.length
    ? components.map(([name, part]) => name + ' ' + read(part)).join('<br>')
    : read(row);
}
/** Render operator-entered prose as indented code, never as markup. */
export function renderCalibrationReport(
  rows: CalibrationRow[],
  sheet: CalibrationSheet,
): string {
  return [
    '# Reference choir calibration',
    '',
    'Sheet v1 · ' +
      sheet.preparedOn +
      ' · ' +
      sheet.method +
      ' · ' +
      String(sheet.seasonCount) +
      ' complete seasons · small cells suppressed',
    '',
    ...sheet.notes.split(/\r\n?|\n/).map((line) => '    ' + line),
    '',
    '| Statistic | Target | Mean | Min–max | Tolerance | Result |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) =>
      [
        '',
        row.key,
        cell(row, (p) => format(p.target)),
        cell(row, (p) => format(p.mean)),
        cell(row, (p) => format(p.min) + '–' + format(p.max)),
        cell(row, (p) => format(p.tolerance)),
        sheet.stats[row.key] === null
          ? 'Suppressed'
          : row.pass
            ? 'Pass'
            : 'Fail',
        '',
      ]
        .join(' | ')
        .trim(),
    ),
    '',
  ].join('\n');
}
