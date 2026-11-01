import { Temporal } from '@tactus/clock';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { dataClass, tenantTable } from './conventions.ts';
import {
  decodeInstant,
  decodeInstantRange,
  decodePlainDate,
  decodePlainDateTime,
  decodePlainTime,
  encodeInstant,
  encodeInstantRange,
  encodePlainDate,
  encodePlainDateTime,
  encodePlainTime,
  instant,
  instantRange,
  plainDate,
  plainDateTime,
  plainTime,
  type InstantRange,
} from './temporal.ts';

// Synthetic values only.
const EPOCH = Temporal.Instant.fromEpochMilliseconds(0);
const IN_2026 = Temporal.Instant.from('2026-10-31T12:34:56.123456Z');
const NANOS_2026 = Temporal.Instant.from('2026-10-31T12:34:56.123456789Z');
const PRE_1900 = Temporal.Instant.from('1850-06-01T12:00:00Z');

describe('instant', () => {
  test.each([
    [EPOCH, '1970-01-01 00:00:00.000000+00'],
    [IN_2026, '2026-10-31 12:34:56.123456+00'],
    [PRE_1900, '1850-06-01 12:00:00.000000+00'],
    [
      Temporal.Instant.from('-000001-01-01T00:00:00Z'),
      '0002-01-01 00:00:00.000000+00 BC',
    ],
    [
      Temporal.Instant.from('+010000-01-01T00:00:00Z'),
      '10000-01-01 00:00:00.000000+00',
    ],
  ])('encodes %s as %s, and decodes it back', (value, encoded) => {
    expect(encodeInstant(value)).toBe(encoded);
    expect(decodeInstant(encoded).equals(value)).toBe(true);
  });

  test('truncates to microseconds, toward the past even before 1970', () => {
    expect(encodeInstant(NANOS_2026)).toBe('2026-10-31 12:34:56.123456+00');
    expect(encodeInstant(Temporal.Instant.fromEpochNanoseconds(-1n))).toBe(
      '1969-12-31 23:59:59.999999+00',
    );
  });

  test.each([
    ['2026-10-31 08:34:56.123456-04', IN_2026],
    ['2026-10-31 18:04:56.123456+05:30', IN_2026],
    ['2026-10-31 12:34:56.123456+00', IN_2026],
    ['1970-01-01 00:00:00+00', EPOCH],
    ['1850-06-01 07:03:58-04:56:02', PRE_1900],
    ['1850-06-01 17:53:28+05:53:28', PRE_1900],
  ])('decodes %s in any session offset', (encoded, value) => {
    expect(decodeInstant(encoded).equals(value)).toBe(true);
  });

  test.each([
    'infinity',
    '-infinity',
    '2026-10-31T12:34:56Z',
    '2026-10-31 12:34:56',
    '2026-10-31 12:34:56.1234567+00',
    '2026-02-30 00:00:00+00',
    '2026-10-31 24:00:00+00',
    '0000-01-01 00:00:00+00',
    '2026-10-31 12:34:56+05:60',
    ' 2026-10-31 12:34:56+00',
  ])('rejects %j', (encoded) => {
    expect(() => decodeInstant(encoded)).toThrow(RangeError);
  });
});

describe('plainDateTime', () => {
  test.each([
    // A wall-clock time that doesn't exist in New York (spring forward); it has no zone, so it's kept.
    [
      Temporal.PlainDateTime.from('2026-03-08T02:30:00'),
      '2026-03-08 02:30:00.000000',
    ],
    [
      Temporal.PlainDateTime.from('2026-11-01T01:30:00.000001'),
      '2026-11-01 01:30:00.000001',
    ],
    [
      Temporal.PlainDateTime.from('0000-12-31T23:59:59'),
      '0001-12-31 23:59:59.000000 BC',
    ],
  ])('encodes %s as %s, and decodes it back', (value, encoded) => {
    expect(encodePlainDateTime(value)).toBe(encoded);
    expect(decodePlainDateTime(encoded).equals(value)).toBe(true);
  });

  test('truncates to microseconds', () => {
    expect(
      encodePlainDateTime(
        Temporal.PlainDateTime.from('2026-10-31T12:34:56.123456789'),
      ),
    ).toBe('2026-10-31 12:34:56.123456');
  });

  test.each([
    'infinity',
    '-infinity',
    '2026-10-31T12:34:56',
    '2026-10-31 12:34:56+00',
    '2026-13-01 00:00:00',
  ])('rejects %j', (encoded) => {
    expect(() => decodePlainDateTime(encoded)).toThrow(RangeError);
  });
});

describe('plainDate', () => {
  test.each([
    [Temporal.PlainDate.from('2028-02-29'), '2028-02-29'],
    [Temporal.PlainDate.from('0000-01-01'), '0001-01-01 BC'],
    [Temporal.PlainDate.from('+012345-06-07'), '12345-06-07'],
  ])('encodes %s as %s, and decodes it back', (value, encoded) => {
    expect(encodePlainDate(value)).toBe(encoded);
    expect(decodePlainDate(encoded).equals(value)).toBe(true);
  });

  test.each(['infinity', '-infinity', '2027-02-29', '2026-1-01', '0000-01-01'])(
    'rejects %j',
    (encoded) => {
      expect(() => decodePlainDate(encoded)).toThrow(RangeError);
    },
  );
});

describe('plainTime', () => {
  test.each([
    [Temporal.PlainTime.from('00:00'), '00:00:00.000000'],
    [Temporal.PlainTime.from('23:59:59.999999'), '23:59:59.999999'],
    [Temporal.PlainTime.from('19:30:00.000123'), '19:30:00.000123'],
  ])('encodes %s as %s, and decodes it back', (value, encoded) => {
    expect(encodePlainTime(value)).toBe(encoded);
    expect(decodePlainTime(encoded).equals(value)).toBe(true);
  });

  test('decodes the short forms Postgres prints', () => {
    expect(decodePlainTime('19:30:00').toString()).toBe('19:30:00');
    expect(decodePlainTime('19:30:00.5').toString()).toBe('19:30:00.5');
  });

  test('truncates to microseconds', () => {
    expect(encodePlainTime(Temporal.PlainTime.from('23:59:59.999999999'))).toBe(
      '23:59:59.999999',
    );
  });

  test.each(['24:00:00', '12:00', '12:00:00+00', '12:60:00'])(
    'rejects %j',
    (encoded) => {
      expect(() => decodePlainTime(encoded)).toThrow(RangeError);
    },
  );
});

describe('instantRange', () => {
  const finite: InstantRange = { from: EPOCH, to: IN_2026 };
  const open: InstantRange = { from: IN_2026, to: null };
  // `toEqual` can't see inside Temporal objects, so compare their strings.
  const text = (range: InstantRange) => ({
    from: range.from.toString(),
    to: range.to?.toString() ?? null,
  });

  test('encodes [from,to) and [from,), and decodes them back', () => {
    const finiteText =
      '["1970-01-01 00:00:00.000000+00","2026-10-31 12:34:56.123456+00")';
    const openText = '["2026-10-31 12:34:56.123456+00",)';
    expect(encodeInstantRange(finite)).toBe(finiteText);
    expect(encodeInstantRange(open)).toBe(openText);
    expect(text(decodeInstantRange(finiteText))).toEqual(text(finite));
    expect(text(decodeInstantRange(openText))).toEqual(text(open));
  });

  test('truncates both bounds', () => {
    expect(
      encodeInstantRange({
        from: NANOS_2026,
        to: NANOS_2026.add({ hours: 1 }),
      }),
    ).toBe('["2026-10-31 12:34:56.123456+00","2026-10-31 13:34:56.123456+00")');
  });

  test('throws unless to is after from, after truncation', () => {
    expect(() => encodeInstantRange({ from: IN_2026, to: IN_2026 })).toThrow(
      RangeError,
    );
    expect(() => encodeInstantRange({ from: IN_2026, to: EPOCH })).toThrow(
      RangeError,
    );
    expect(() => encodeInstantRange({ from: IN_2026, to: NANOS_2026 })).toThrow(
      RangeError,
    );
  });

  const a = '"2026-01-01 00:00:00+00"';
  const b = '"2027-01-01 00:00:00+00"';
  test.each([
    'empty',
    `(${a},${b})`,
    `[${a},${b}]`,
    `(${a},${b}]`,
    `(,${b})`,
    `[,${b})`,
    `(,)`,
    `[${a},infinity)`,
    `[-infinity,${b})`,
    `["infinity",)`,
    `[${a},"-infinity")`,
    `[${a}, ${b})`,
  ])('rejects %j', (encoded) => {
    expect(() => decodeInstantRange(encoded)).toThrow(RangeError);
  });
});

test('tables built from the builders infer exactly the Temporal types', () => {
  const table = tenantTable('typed_temporal', {
    at: dataClass('directory', instant('at').notNull()),
    localAt: dataClass('directory', plainDateTime('local_at').notNull()),
    on: dataClass('directory', plainDate('on').notNull()),
    callTime: dataClass('directory', plainTime('call_time').notNull()),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
    maybeAt: dataClass('directory', instant('maybe_at')),
  });
  const row = expectTypeOf(table.$inferSelect);
  row.toHaveProperty('at').toEqualTypeOf<Temporal.Instant>();
  row.toHaveProperty('localAt').toEqualTypeOf<Temporal.PlainDateTime>();
  row.toHaveProperty('on').toEqualTypeOf<Temporal.PlainDate>();
  row.toHaveProperty('callTime').toEqualTypeOf<Temporal.PlainTime>();
  row.toHaveProperty('validDuring').toEqualTypeOf<InstantRange>();
  row.toHaveProperty('maybeAt').toEqualTypeOf<Temporal.Instant | null>();
  expectTypeOf(table.$inferInsert)
    .toHaveProperty('validDuring')
    .toEqualTypeOf<InstantRange>();
});
