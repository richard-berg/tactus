import { Temporal } from '@tactus/clock';
import { customType } from 'drizzle-orm/pg-core';

/**
 * A half-open `[from, to)` span of time, stored as `tstzrange` (domain model conventions).
 * `to: null` is an open upper bound.
 */
export type InstantRange = {
  from: Temporal.Instant;
  to: Temporal.Instant | null;
};

// Postgres's text output with `DateStyle = ISO` (its default), which is what the driver returns.
const DATE = String.raw`(\d{4,})-(\d{2})-(\d{2})`;
const TIME = String.raw`(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?`;
const OFFSET = String.raw`([+-])(\d{2})(?::(\d{2})(?::(\d{2}))?)?`;
const ERA = '( BC)?';

const PLAIN_DATE = new RegExp(`^${DATE}${ERA}$`);
const PLAIN_TIME = new RegExp(`^${TIME}$`);
const PLAIN_DATE_TIME = new RegExp(`^${DATE} ${TIME}${ERA}$`);
const INSTANT = new RegExp(`^${DATE} ${TIME}${OFFSET}${ERA}$`);
// Bounds containing spaces are always quoted, so a finite bound is too. An unquoted bound (`infinity`) isn't accepted.
const INSTANT_RANGE = /^\["([^"]*)",(?:"([^"]*)")?\)$/;

class DecodeError extends RangeError {
  /** The decoder that refused the value, such as `'decodeInstant'`. */
  readonly fn: string;
  /** What it accepts, such as `'a finite ISO timestamptz'`. */
  readonly expected: string;
  constructor(fn: string, expected: string) {
    // The value isn't included: a column of any data class can reach here, and errors get logged.
    super('a Postgres value could not be decoded');
    this.name = 'DecodeError';
    this.fn = fn;
    this.expected = expected;
  }
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function encodeDateParts(date: { year: number; month: number; day: number }) {
  // ISO year 0 is 1 BC, and Postgres doesn't take signed years.
  const bc = date.year < 1;
  const year = bc ? 1 - date.year : date.year;
  return {
    date: `${pad(year, 4)}-${pad(date.month)}-${pad(date.day)}`,
    era: bc ? ' BC' : '',
  };
}

/** Always six fractional digits; anything finer than a microsecond is dropped (truncated). */
function encodeTimePart(time: {
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
  microsecond: number;
}) {
  const micros = time.millisecond * 1000 + time.microsecond;
  return `${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}.${pad(micros, 6)}`;
}

type Match = (string | undefined)[];

function decodeDateParts(m: Match, at: number, bc: boolean) {
  const year = Number(m[at]);
  if (year === 0) return undefined;
  return {
    year: bc ? 1 - year : year,
    month: Number(m[at + 1]),
    day: Number(m[at + 2]),
  };
}

function decodeTimeParts(m: Match, at: number) {
  const fraction = (m[at + 3] ?? '').padEnd(6, '0');
  return {
    hour: Number(m[at]),
    minute: Number(m[at + 1]),
    second: Number(m[at + 2]),
    millisecond: Number(fraction.slice(0, 3)),
    microsecond: Number(fraction.slice(3)),
  };
}

const reject = { overflow: 'reject' } as const;

/** Rounds down (toward the past) to whole microseconds, Postgres's precision. */
export function truncateInstant(value: Temporal.Instant): Temporal.Instant {
  return value.round({ smallestUnit: 'microsecond', roundingMode: 'floor' });
}

/** A `Temporal.PlainDate` as a Postgres `date` parameter. */
export function encodePlainDate(value: Temporal.PlainDate): string {
  const { date, era } = encodeDateParts(value);
  return `${date}${era}`;
}

/** A Postgres `date` value as a `Temporal.PlainDate`. Throws on `±infinity` and anything non-canonical. */
export function decodePlainDate(value: string): Temporal.PlainDate {
  const m = PLAIN_DATE.exec(value);
  const date = m && decodeDateParts(m, 1, m[4] !== undefined);
  if (!date) throw new DecodeError('decodePlainDate', 'a finite ISO date');
  return Temporal.PlainDate.from(date, reject);
}

/** A `Temporal.PlainTime` as a Postgres `time` parameter, truncated to microseconds. */
export function encodePlainTime(value: Temporal.PlainTime): string {
  return encodeTimePart(value);
}

/** A Postgres `time` value as a `Temporal.PlainTime`. Throws on `24:00:00` and anything non-canonical. */
export function decodePlainTime(value: string): Temporal.PlainTime {
  const m = PLAIN_TIME.exec(value);
  if (!m) throw new DecodeError('decodePlainTime', 'an ISO time of day');
  return Temporal.PlainTime.from(decodeTimeParts(m, 1), reject);
}

/** A `Temporal.PlainDateTime` as a Postgres `timestamp` parameter, truncated to microseconds. */
export function encodePlainDateTime(value: Temporal.PlainDateTime): string {
  const { date, era } = encodeDateParts(value);
  return `${date} ${encodeTimePart(value)}${era}`;
}

/** A Postgres `timestamp` value as a `Temporal.PlainDateTime`. Throws on `±infinity` and anything non-canonical. */
export function decodePlainDateTime(value: string): Temporal.PlainDateTime {
  const m = PLAIN_DATE_TIME.exec(value);
  const date = m && decodeDateParts(m, 1, m[8] !== undefined);
  if (!m || !date) {
    throw new DecodeError('decodePlainDateTime', 'a finite ISO timestamp');
  }
  return Temporal.PlainDateTime.from(
    { ...date, ...decodeTimeParts(m, 4) },
    reject,
  );
}

/** A `Temporal.Instant` as a Postgres `timestamptz` parameter in UTC, truncated to microseconds. */
export function encodeInstant(value: Temporal.Instant): string {
  const utc = truncateInstant(value).toZonedDateTimeISO('UTC');
  const { date, era } = encodeDateParts(utc);
  return `${date} ${encodeTimePart(utc)}+00${era}`;
}

/**
 * A Postgres `timestamptz` value as a `Temporal.Instant`, in whatever offset the session's time zone
 * gave it (including offsets with seconds). Throws on `±infinity` and anything non-canonical.
 */
export function decodeInstant(value: string): Temporal.Instant {
  const m = INSTANT.exec(value);
  const date = m && decodeDateParts(m, 1, m[12] !== undefined);
  const [hours, minutes, seconds] = [m?.[9], m?.[10], m?.[11]].map((part) =>
    Number(part ?? 0),
  ) as [number, number, number];
  if (!m || !date || minutes > 59 || seconds > 59) {
    throw new DecodeError('decodeInstant', 'a finite ISO timestamptz');
  }
  const offsetSeconds =
    (m[8] === '-' ? -1 : 1) * (hours * 3600 + minutes * 60 + seconds);
  return Temporal.PlainDateTime.from(
    { ...date, ...decodeTimeParts(m, 4) },
    reject,
  )
    .toZonedDateTime('UTC')
    .toInstant()
    .subtract({ seconds: offsetSeconds });
}

/**
 * An `InstantRange` as a Postgres `tstzrange` parameter: `[from,to)`, or `[from,)` when `to` is null.
 * Bounds are truncated to microseconds first, and throws unless `to` is still after `from`.
 */
export function encodeInstantRange(value: InstantRange): string {
  const from = truncateInstant(value.from);
  if (value.to === null) return `["${encodeInstant(from)}",)`;
  const to = truncateInstant(value.to);
  if (Temporal.Instant.compare(to, from) <= 0) {
    throw new RangeError(
      'encodeInstantRange(): `to` must be after `from` (compared at microsecond precision)',
    );
  }
  return `["${encodeInstant(from)}","${encodeInstant(to)}")`;
}

/**
 * A Postgres `tstzrange` value as an `InstantRange`. Accepts only `[from,to)` and `[from,)` with finite
 * bounds; throws on `empty`, any other bound types, and `±infinity`.
 */
export function decodeInstantRange(value: string): InstantRange {
  const m = INSTANT_RANGE.exec(value);
  if (!m?.[1]) {
    throw new DecodeError(
      'decodeInstantRange',
      'a tstzrange of the form [from,to) or [from,) with finite bounds',
    );
  }
  return {
    from: decodeInstant(m[1]),
    to: m[2] === undefined ? null : decodeInstant(m[2]),
  };
}

const instantType = customType<{
  data: Temporal.Instant;
  driverData: string;
}>({
  dataType: () => 'timestamptz',
  toDriver: encodeInstant,
  fromDriver: decodeInstant,
});

const plainDateTimeType = customType<{
  data: Temporal.PlainDateTime;
  driverData: string;
}>({
  dataType: () => 'timestamp',
  toDriver: encodePlainDateTime,
  fromDriver: decodePlainDateTime,
});

const plainDateType = customType<{
  data: Temporal.PlainDate;
  driverData: string;
}>({
  dataType: () => 'date',
  toDriver: encodePlainDate,
  fromDriver: decodePlainDate,
});

const plainTimeType = customType<{
  data: Temporal.PlainTime;
  driverData: string;
}>({
  dataType: () => 'time',
  toDriver: encodePlainTime,
  fromDriver: decodePlainTime,
});

const instantRangeType = customType<{
  data: InstantRange;
  driverData: string;
}>({
  dataType: () => 'tstzrange',
  toDriver: encodeInstantRange,
  fromDriver: decodeInstantRange,
});

/** A `timestamptz` column read and written as `Temporal.Instant`. */
export function instant(name: string) {
  return instantType(name);
}

/** A `timestamp` (without time zone) column read and written as `Temporal.PlainDateTime`. */
export function plainDateTime(name: string) {
  return plainDateTimeType(name);
}

/** A `date` column read and written as `Temporal.PlainDate`. */
export function plainDate(name: string) {
  return plainDateType(name);
}

/** A `time` (without time zone) column read and written as `Temporal.PlainTime`. */
export function plainTime(name: string) {
  return plainTimeType(name);
}

/** A `tstzrange` column read and written as a half-open `InstantRange`. */
export function instantRange(name: string) {
  return instantRangeType(name);
}
