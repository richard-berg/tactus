import { readFileSync } from 'node:fs';
import { absencePoints } from '@tactus/domain';
import { expect, test } from 'vitest';
import {
  calibrationSheetSchema,
  compareToSheet,
  renderCalibrationReport,
  STAT_DEFINITIONS,
  type ShapeStats,
} from './calibration.ts';
import { generateOrg } from './generate.ts';
import { measureShape } from './measure.ts';
import { PRESETS } from './shape.ts';
import { at } from './testing/helpers.ts';

const sheet = calibrationSheetSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../calibration/example.json', import.meta.url),
      'utf8',
    ),
  ),
);
const stats = sheet.stats;
const invalid = (data: unknown) => {
  expect(calibrationSheetSchema.safeParse(data).success).toBe(false);
};

test('the sheet accepts only bounded anonymous metadata and explicit suppression', () => {
  for (const change of [
    { schemaVersion: 2 },
    { smallCellsSuppressed: false },
    { preparedOn: '2026-13' },
    { preparedOn: '2026-1' },
    { seasonCount: 1 },
    { seasonCount: 6 },
    { notes: 'x'.repeat(281) },
    { orgName: 'Synthetic' },
    { method: 'other' },
    { tolerances: { extra: 5 } },
    { tolerances: { returnRate: 0.02 } },
    { tolerances: { returnRate: 0.04 }, notes: ' ' },
  ])
    invalid({ ...sheet, ...change });
  expect(
    calibrationSheetSchema.parse({
      ...sheet,
      method: 'tactus-measure',
      seasonCount: 5,
      tolerances: { returnRate: 0.04 },
    }).stats,
  ).toEqual(stats);
});
test('statistics have a closed vocabulary, precision and core requirements', () => {
  for (const change of [
    { extra: 1 },
    { returnRate: 0.123 },
    { rsvpResponseRate: 1.01 },
    { nonSingers: 2.5 },
    { auditionsPerSeason: 5.55 },
    { rsvpMix: { yes: 0.88, no: 0.05, partial: 0.04 } },
    { sectionShares: { ...stats.sectionShares, S1: undefined, Other: 0.17 } },
    { sectionShares: { ...stats.sectionShares, Other: 0 } },
    { attendanceMix: { ...stats.attendanceMix, note: 'x' } },
    {
      absencePoints: { mean: 1, atLeast2: 0.1, atLeast3: 0.1, atLeast4: 0.111 },
    },
  ])
    invalid({ ...sheet, stats: { ...stats, ...change } });
  for (const [key, { core }] of Object.entries(STAT_DEFINITIONS)) {
    const rest = Object.fromEntries(
      Object.entries(stats).filter(([k]) => k !== key),
    );
    invalid({ ...sheet, stats: rest });
    const suppressed = { ...sheet, stats: { ...stats, [key]: null } };
    if (core) invalid(suppressed);
    else
      expect(calibrationSheetSchema.safeParse(suppressed).success).toBe(true);
  }
});

function controlled() {
  const org = generateOrg({ seed: 'calibration' });
  const { rows, handles } = org;
  const cycle = handles.pastProduction;
  for (const production of rows.production)
    if (production.state === 'cancelled') production.state = 'completed';
  for (const event of rows.event)
    if (event.title === 'Gig') event.status = 'scheduled';
  const events = rows.event.filter((event) => event.productionId === cycle);
  const ordinary = at(events.filter((event) => event.title === 'Rehearsal'));
  ordinary.status = 'scheduled';
  const retreat = at(events.filter((event) => event.title === 'Retreat'));
  // The other two rehearsals are cancelled and future, respectively.
  const other = events.filter(
    (event) => event.title === 'Rehearsal' && event !== ordinary,
  );
  at(other).status = 'cancelled';
  at(other, 1).startsAt = org.anchor.add({ hours: 1 });
  at(other, 1).endsAt = org.anchor.add({ hours: 2 });
  rows.rosterEventOverride = [];
  const entries = rows.rosterEntry.filter(
    (e) => e.productionId === cycle && e.validDuring.to === null,
  );
  rows.rosterEntry = entries;
  const state = (name: string) =>
    at(rows.rosterStateDef.filter((s) => s.name === name)).id;
  for (const [i, entry] of entries.entries()) {
    entry.validDuring.from = ordinary.startsAt.subtract({ hours: 24 });
    entry.rosterStateDefId = state(i < 7 ? 'Yes' : 'No');
  }
  const mark = at(rows.attendance);
  const rsvp = at(rows.rsvp);
  rows.attendance = [];
  rows.rsvp = [];
  rows.leave = [];
  for (const event of [ordinary, retreat]) {
    for (const [i, { orgPersonId }] of entries.slice(0, 7).entries()) {
      const name = [
        'Present',
        event === ordinary ? 'Late' : 'Partial',
        'Absent',
        'Excused',
        'Leave',
      ][i];
      if (name)
        rows.attendance.push({
          ...mark,
          orgPersonId,
          eventId: event.id,
          attendanceValueDefId: at(
            rows.attendanceValueDef.filter((v) => v.name === name),
          ).id,
        });
      if (i === 4 || i === 6) continue;
      rows.rsvp.push({
        ...rsvp,
        orgPersonId,
        eventId: event.id,
        value: i === 0 ? 'yes' : i === 1 ? 'partial' : 'no',
        recordedAt:
          i === 5 ? event.startsAt : event.startsAt.subtract({ hours: 1 }),
      });
    }
  }
  return org;
}

test('source-view cells, unmarked costs, declines at the start, and per-cycle totals', () => {
  const org = controlled();
  const cost = (credit: string, weight: string) =>
    Number(absencePoints({ credit, weight, rounding: 'floor' }));
  const half = cost('0.5', '1') + cost('0.5', '2');
  const missed = cost('0', '1') + cost('0', '2');
  expect([half, missed]).toEqual([1, 3]);
  const result = measureShape([org], { seasons: 1 });
  expect(result).toEqual({
    activeMembersPerSeason: 12,
    sectionShares: {
      S1: 2 / 12,
      S2: 2 / 12,
      A1: 2 / 12,
      A2: 2 / 12,
      T1: 1 / 12,
      T2: 1 / 12,
      B1: 1 / 12,
      B2: 1 / 12,
    },
    returnRate: null,
    auditionsPerSeason: 7,
    auditionAcceptRate: 3 / 7,
    concertCyclesPerSeason: 1,
    gigsPerSeason: 1,
    rehearsalsPerCycle: 2,
    retreatsPerSeason: 1,
    rosterMix: { yes: 7 / 12, no: 5 / 12, maybe: 0, partial: 0 },
    rsvpResponseRate: 5 / 7,
    rsvpMix: { yes: 1 / 5, partial: 1 / 5, no: 3 / 5 },
    attendanceMix: { full: 1 / 7, half: 1 / 7, zero: 1 / 7, blank: 4 / 7 },
    absentGivenNoRsvp: 1 / 3,
    awolShare: 2 / 3,
    absencePoints: {
      mean: (half + 3 * missed) / 7,
      atLeast2: 3 / 7,
      atLeast3: 3 / 7,
      atLeast4: 0,
    },
    leavesPerSeason: 0,
    chorusEmailsShare: 11 / 12,
    socialEmailsShare: 6 / 12,
    sectionLeadersPerSeason: 4,
    sectionCoordinatorsPerSeason: 4,
    nonSingers: 2,
  });
  const type = at(org.rows.eventType.filter((t) => t.name === 'Rehearsal'));
  type.tracksAttendance = false;
  expect(() => measureShape([org], { seasons: 1 })).toThrow(
    'Missing core statistic',
  );
});

test('zero answers and zero eligible cells have different denominators', () => {
  const org = generateOrg({
    seed: 'without-responses',
    shape: { ...PRESETS.tiny, pastSeasons: 2 },
  });
  const first = at(org.rows.season);
  const productions = new Set(
    org.rows.production.filter((p) => p.seasonId === first.id).map((p) => p.id),
  );
  const events = org.rows.event.filter(
    (e) => e.productionId !== null && productions.has(e.productionId),
  );
  const ids = new Set(events.map((e) => e.id));
  org.rows.rsvp = org.rows.rsvp.filter((row) => !ids.has(row.eventId));
  for (const row of org.rows.rsvp) row.value = 'yes';
  const recent = measureShape([org], { seasons: 1 });
  const both = measureShape([org], { seasons: 2 });
  expect(both.rsvpResponseRate).toBe(recent.rsvpResponseRate / 2);
  expect(both.rsvpMix).toEqual({ yes: 1, partial: 0, no: 0 });
  for (const event of events) event.status = 'cancelled';
  const onlyRecent = measureShape([org], { seasons: 2 });
  expect(onlyRecent.rsvpResponseRate).toBe(recent.rsvpResponseRate);
  expect(onlyRecent.attendanceMix).toEqual(recent.attendanceMix);
  expect(onlyRecent.rehearsalsPerCycle).toBe(recent.rehearsalsPerCycle);
  org.rows.rsvp = [];
  expect(() => measureShape([org], { seasons: 2 })).toThrow(
    'Missing core statistic',
  );
});

test('multiple organizations require the same set of leaf abbreviations in either order', () => {
  const first = controlled();
  const other = controlled();
  other.rows.section.reverse();
  const shares = measureShape([first, other], { seasons: 1 }).sectionShares;
  expect(Object.values(shares).reduce((sum, n) => sum + n, 0)).toBeCloseTo(1);
  expect(shares).toEqual(
    measureShape([other, first], { seasons: 1 }).sectionShares,
  );
  const leaf = at(other.rows.section.filter((s) => s.parentSectionId !== null));
  leaf.abbreviation = 'X';
  for (const pair of [
    [first, other],
    [other, first],
  ]) {
    expect(() => measureShape(pair, { seasons: 1 })).toThrow(
      'Incompatible statistic components',
    );
  }
});

test('leave starts include unsuccessful requests but only approvals cover attendance', () => {
  const org = generateOrg({ seed: 'leave-starts' });
  const first = at(org.rows.season);
  const starts = org.rows.leave.filter(
    (leave) =>
      first.startsOn.until(leave.startsOn).sign >= 0 &&
      leave.startsOn.until(first.endsOn).sign >= 0,
  );
  expect(starts).toHaveLength(2);
  const approved = at(starts.filter((l) => l.status === 'approved'));
  const rejected = at(starts.filter((l) => l.status !== 'approved'));
  rejected.status = 'denied';
  const both = measureShape([org], { seasons: 1 });
  expect(both.leavesPerSeason).toBe(2);
  org.rows.leave = [approved];
  const one = measureShape([org], { seasons: 1 });
  expect(one.leavesPerSeason).toBe(1);
  expect(one.attendanceMix).toEqual(both.attendanceMix);
  expect(one.absencePoints).toEqual(both.absencePoints);
});

test('requests for incomplete seasons fail, and returns stay inside each organization', () => {
  const plan = generateOrg({ seed: 'a' });
  expect(() => measureShape([plan], { seasons: 2 })).toThrow(
    'Not enough complete seasons',
  );
  expect(() => measureShape([plan], { seasons: 0 })).toThrow();
  expect(() => measureShape([], { seasons: 1 })).toThrow();
  const orgs = ['a', 'b'].map((seed) =>
    generateOrg({ seed, shape: { ...PRESETS.tiny, pastSeasons: 2 } }),
  );
  expect(measureShape(orgs, { seasons: 2 }).returnRate).toBe(
    PRESETS.tiny.returnRate,
  );
});

test('a mean can pass even when one seed falls outside the threefold limit', () => {
  const sample = (value: number): ShapeStats => ({
    ...stats,
    rsvpResponseRate: value,
  });
  const row = (samples: ShapeStats[]) =>
    at(
      compareToSheet(sheet, samples).filter(
        (r) => r.key === 'rsvpResponseRate',
      ),
    );
  expect(row([sample(0.73)]).pass).toBe(true);
  expect(row([sample(0.731)]).pass).toBe(false);
  expect(row([sample(0.6), sample(0.8)])).toMatchObject({
    mean: 0.7,
    min: 0.6,
    max: 0.8,
    tolerance: 0.03,
    pass: false,
  });
  expect(row([]).pass).toBe(false);
  expect(
    compareToSheet(sheet, [stats, { ...stats, returnRate: null }]).find(
      (r) => r.key === 'returnRate',
    ),
  ).toMatchObject({ pass: false, mean: null, min: null, max: null });
  expect(
    compareToSheet(sheet, [{ ...stats, returnRate: null }]).find(
      (r) => r.key === 'returnRate',
    )?.pass,
  ).toBe(false);
});
test('structural means, count floors, absence tails and justified overrides use their own tolerances', () => {
  const points = { mean: 2, atLeast2: 0.55, atLeast3: 0.3, atLeast4: 0.15 };
  const target = calibrationSheetSchema.parse({
    ...sheet,
    stats: { ...stats, absencePoints: points },
    tolerances: { returnRate: 0.05 },
  });
  const rows = compareToSheet(target, [
    {
      ...stats,
      absencePoints: { ...points, mean: 2.3, atLeast3: 0.35 },
      returnRate: 0.79,
    },
  ]);
  const row = (key: keyof ShapeStats) => at(rows.filter((r) => r.key === key));
  expect(row('returnRate')).toMatchObject({ tolerance: 0.05, pass: true });
  expect(row('gigsPerSeason').tolerance).toBe(0.5);
  expect(row('nonSingers').tolerance).toBe(1);
  expect(row('absencePoints').components['mean']).toMatchObject({
    tolerance: 0.3,
    pass: true,
  });
  expect(row('absencePoints').components['atLeast3']).toMatchObject({
    tolerance: 0.04,
    pass: false,
  });
  expect(row('absencePoints').pass).toBe(false);
});
test('reports include components, suppression, safe metadata and deterministic rows', () => {
  const rows = compareToSheet(sheet, [stats]);
  const report = renderCalibrationReport(rows, {
    ...sheet,
    notes: '<tag>\n# untrusted',
  });
  expect(report).toContain('    <tag>\n    # untrusted');
  expect(report).toContain(
    '| activeMembersPerSeason | 12 | 12 | 12–12 | 1.2 | Pass |',
  );
  expect(report).toContain('| awolShare | — | — | —–— | — | Suppressed |');
  expect(report).toContain('S1 0.17');
  expect(
    report.split('\n').filter((line) => line.startsWith('| ')),
  ).toHaveLength(Object.keys(stats).length + 2);
  expect(rows.every((row) => row.pass)).toBe(true);
  expect(renderCalibrationReport(rows, sheet)).toBe(
    renderCalibrationReport(compareToSheet(sheet, [stats]), sheet),
  );
});

test('twenty small samples expose both the aggregate signal and outlying seeds', () => {
  const plans = Array.from({ length: 20 }, (_, i) =>
    generateOrg({ seed: String(i) }),
  );
  const samples = plans.map((org) => measureShape([org], { seasons: 1 }));
  const rows = compareToSheet(sheet, samples);
  const row = (key: keyof ShapeStats) => at(rows.filter((r) => r.key === key));
  expect(row('activeMembersPerSeason').pass).toBe(true);
  expect(row('sectionShares').pass).toBe(true);
  const average = measureShape(plans, { seasons: 1 });
  expect(
    Math.abs(average.rsvpResponseRate - PRESETS.tiny.rsvp.responseRate),
  ).toBeLessThanOrEqual(0.03);
  for (const key of ['yes', 'partial', 'no'] as const) {
    expect(
      Math.abs(average.rsvpMix[key] - PRESETS.tiny.rsvp.valueMix[key]),
    ).toBeLessThanOrEqual(0.03);
  }
  // Final board states include deliberate roster changes. The tiny sample has
  // individual outliers and seasons without a single decline. Never pass these
  // against a sheet just because the reply mean is close.
  expect(row('rsvpResponseRate').pass).toBe(false);
  expect(row('rosterMix').pass).toBe(false);
  expect(samples.some((s) => s.absentGivenNoRsvp === null)).toBe(true);
  expect(row('absentGivenNoRsvp').pass).toBe(false);
});
