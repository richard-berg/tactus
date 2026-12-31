import { Temporal } from '@tactus/clock';
import { describe, expect, test } from 'vitest';
import {
  AssignSectionInput,
  CreateSectionInput,
  dateRangeToInstants,
  HexColor,
  IsoInstant,
  seasonRange,
  seasonTimeline,
  UpdateEnsembleInput,
  UpdateSeasonInput,
  UpdateSectionInput,
} from './structure.ts';

const ID = '01920000-0000-7000-8000-0000000006a1';
const date = (iso: string) => Temporal.PlainDate.from(iso);
const instant = (iso: string) => Temporal.Instant.from(iso);

describe('seasonRange()', () => {
  test('in America/New_York, a 2026-09-01 to 2027-08-31 season is [2026-09-01T04:00Z, 2027-09-01T04:00Z)', () => {
    const range = seasonRange(
      { startsOn: date('2026-09-01'), endsOn: date('2027-08-31') },
      'America/New_York',
    );
    expect(range.from.equals(instant('2026-09-01T04:00:00Z'))).toBe(true);
    expect(range.to.equals(instant('2027-09-01T04:00:00Z'))).toBe(true);
  });

  test('across a DST change mid-season, each end uses its own offset', () => {
    const range = seasonRange(
      { startsOn: date('2025-09-01'), endsOn: date('2026-01-31') },
      'America/New_York',
    );
    expect(range.from.toString()).toBe('2025-09-01T04:00:00Z');
    expect(range.to.toString()).toBe('2026-02-01T05:00:00Z');
  });

  test('in America/Santiago, where DST starts at midnight, the start is the first valid instant of the day', () => {
    // 2026-09-06 has no 00:00 there: clocks jump from 00:00 (-04:00) to 01:00 (-03:00).
    const range = seasonRange(
      { startsOn: date('2026-09-06'), endsOn: date('2026-09-06') },
      'America/Santiago',
    );
    expect(range.from.toString()).toBe('2026-09-06T04:00:00Z');
    expect(
      range.from
        .toZonedDateTimeISO('America/Santiago')
        .toPlainTime()
        .toString(),
    ).toBe('01:00:00');
    // The day is 23 hours long.
    expect(range.to.toString()).toBe('2026-09-07T03:00:00Z');
    expect(range.from.until(range.to).total('hours')).toBe(23);
  });

  test('is dateRangeToInstants()', () => {
    expect(seasonRange).toBe(dateRangeToInstants);
    const one = dateRangeToInstants(
      { startsOn: date('2026-03-08'), endsOn: date('2026-03-08') },
      'UTC',
    );
    expect(one.from.until(one.to).total('hours')).toBe(24);
  });
});

describe('HexColor', () => {
  test.each([
    ['#a1b2c3', '#a1b2c3'],
    ['#A1B2C3', '#a1b2c3'],
    [' #ffffff ', '#ffffff'],
  ])('accepts %j as %j', (input, output) => {
    expect(HexColor.parse(input)).toBe(output);
  });

  test.each(['a1b2c3', '#abc', '#a1b2c3d', '#g1b2c3', '', 'red'])(
    'rejects %j, without quoting it',
    (input) => {
      const result = HexColor.safeParse(input);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain(`"${input}"`);
    },
  );
});

describe('IsoInstant', () => {
  test('rejects more than nine fractional digits with a fixed message', () => {
    const result = IsoInstant.safeParse('2027-03-01T00:00:00.1234567890Z');
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      'Invalid instant',
    ]);
  });

  test('a missing offset still gives a single format error', () => {
    const result = IsoInstant.safeParse('2027-03-01T00:00:00');
    expect(result.error?.issues).toMatchObject([
      { code: 'invalid_format', message: 'Invalid instant' },
    ]);
  });

  test.each([
    '2027-03-01T00:00:00.123456789Z',
    '2027-03-01T00:00:00.123456789+05:30',
    '2027-03-01T00:00:00-04:00',
  ])('preserves %s unchanged', (value) => {
    expect(IsoInstant.parse(value)).toBe(value);
  });
});

describe('the command inputs', () => {
  test('section.create lower-cases the color and trims the name', () => {
    expect(
      CreateSectionInput.parse({
        ensembleId: ID,
        name: ' Soprano 1 ',
        color: '#E57373',
      }),
    ).toEqual({ ensembleId: ID, name: 'Soprano 1', color: '#e57373' });
  });

  const mixedId = '01920000-0000-7000-8000-00000000aBcD';

  test('section.create normalizes ensemble and parent UUIDs', () => {
    expect(
      CreateSectionInput.parse({
        ensembleId: mixedId,
        parentSectionId: ID.toUpperCase(),
        name: 'Soprano 1',
        color: '#123456',
      }),
    ).toMatchObject({ ensembleId: mixedId.toLowerCase(), parentSectionId: ID });
  });

  test('section.update normalizes section and parent UUIDs', () => {
    expect(
      UpdateSectionInput.parse({
        sectionId: ID.toUpperCase(),
        parentSectionId: mixedId,
      }),
    ).toEqual({ sectionId: ID, parentSectionId: mixedId.toLowerCase() });
  });

  test('section.assign normalizes person, ensemble and section UUIDs', () => {
    const orgPersonId = '01920000-0000-7000-8000-0000000004a1';
    expect(
      AssignSectionInput.parse({
        orgPersonId: orgPersonId.toUpperCase(),
        ensembleId: mixedId,
        sectionId: ID.toUpperCase(),
      }),
    ).toEqual({
      orgPersonId,
      ensembleId: mixedId.toLowerCase(),
      sectionId: ID,
    });
  });

  test('the update inputs need at least one field besides the ID', () => {
    expect(UpdateEnsembleInput.safeParse({ ensembleId: ID }).success).toBe(
      false,
    );
    expect(UpdateSectionInput.safeParse({ sectionId: ID }).success).toBe(false);
    expect(UpdateSeasonInput.safeParse({ seasonId: ID }).success).toBe(false);
    expect(
      UpdateSectionInput.safeParse({ sectionId: ID, parentSectionId: null })
        .success,
    ).toBe(true);
  });

  test('section.update ignores undefined and unknown fields but accepts false and zero', () => {
    const sectionId = ID;
    for (const fields of [{ retired: undefined }, { unknown: true }]) {
      expect(
        UpdateSectionInput.safeParse({ sectionId, ...fields }).success,
      ).toBe(false);
    }
    for (const fields of [{ retired: false }, { sortOrder: 0 }]) {
      const input = { sectionId, ...fields };
      expect(UpdateSectionInput.parse(input)).toEqual(input);
    }
  });

  test('section.assign takes a null section and an instant with an offset', () => {
    expect(
      AssignSectionInput.safeParse({
        orgPersonId: ID,
        ensembleId: ID,
        sectionId: null,
        at: '2026-09-01T00:00:00-04:00',
      }).success,
    ).toBe(true);
    expect(
      AssignSectionInput.safeParse({
        orgPersonId: ID,
        ensembleId: ID,
        sectionId: ID,
        at: '2026-09-01',
      }).success,
    ).toBe(false);
  });

  test('season dates must be real calendar dates', () => {
    expect(
      UpdateSeasonInput.safeParse({ seasonId: ID, endsOn: '2027-02-30' })
        .success,
    ).toBe(false);
  });
});

test('the current season advances at local midnight and holds through gaps', () => {
  const old = { id: 'a', startsOn: '2025-09-01', endsOn: '2026-06-30' };
  const next = { id: 'b', startsOn: '2026-09-01', endsOn: '2027-06-30' };
  const at = (value: string) =>
    seasonTimeline([next, old], instant(value), 'America/New_York');
  expect(at('2025-01-01T00:00:00Z').currentIndex).toBe(-1);
  expect(at('2026-09-01T03:59:59Z')).toEqual({
    ordered: [old, next],
    currentIndex: 0,
  });
  expect(at('2026-09-01T04:00:00Z').currentIndex).toBe(1);
});
