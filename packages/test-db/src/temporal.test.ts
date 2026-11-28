import { FixedClock, Temporal } from '@tactus/clock';
import {
  dataClass,
  encodeInstant,
  instant,
  instantRange,
  plainDate,
  plainDateTime,
  plainTime,
  SESSION_SETTINGS,
  tenantTable,
  uuidv7,
  type InstantRange,
} from '@tactus/db';
import { eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { describe, expect, vi } from 'vitest';
import { createTables } from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

// A throwaway table for the mappings, not a product table.
const temporalProbe = tenantTable('temporal_probe', {
  at: dataClass('directory', instant('at')),
  localAt: dataClass('directory', plainDateTime('local_at')),
  on: dataClass('directory', plainDate('on')),
  callTime: dataClass('directory', plainTime('call_time')),
  validDuring: dataClass('directory', instantRange('valid_during')),
});

type Probe = typeof temporalProbe.$inferInsert;
type Values = Omit<Probe, 'orgId' | 'id'>;

// Synthetic fixed instants and values only.
const clock = new FixedClock(Temporal.Instant.from('2026-10-31T12:00:00Z'));
const ORG = uuidv7(clock);
const EPOCH = Temporal.Instant.fromEpochMilliseconds(0);
const MICROS_2026 = Temporal.Instant.from('2026-10-31T12:34:56.123456Z');
const NANOS_2026 = Temporal.Instant.from('2026-10-31T12:34:56.123456789Z');
const PRE_1970 = Temporal.Instant.from('1969-07-20T20:17:40.5Z');
// Before 1883 New York and Kolkata ran on local mean time, so Postgres prints offsets with seconds.
const PRE_1900 = Temporal.Instant.from('1850-06-01T12:00:00Z');
const FAR_FUTURE = Temporal.Instant.from('2999-01-01T00:00:00Z');

const TIME_ZONES = ['UTC', 'America/New_York', 'Asia/Kolkata'] as const;

/** Temporal objects have no own properties for `toEqual` to compare, so compare strings. */
function text(row: Partial<Probe>) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value == null || typeof value === 'string'
        ? value
        : 'from' in value
          ? `[${value.from.toString()},${value.to?.toString() ?? ''})`
          : value.toString(),
    ]),
  );
}

async function open(freshDb: FreshDb, timeZone: string) {
  const client = await freshDb.migrator();
  await createTables(client, { temporalProbe });
  await client.query(`select set_config('TimeZone', $1, false)`, [timeZone]);
  // Forced RLS applies to the migrator too. A session-wide tenant, and the tactus.now every audited
  // write needs, are fine on this test-only connection.
  await client.query(
    'select set_config($1, $2, false), set_config($3, $4, false)',
    [
      SESSION_SETTINGS.orgId,
      ORG,
      SESSION_SETTINGS.now,
      encodeInstant(clock.now()),
    ],
  );
  return { client, db: drizzle({ client }) };
}

async function roundTrip(
  db: NodePgDatabase,
  values: Values,
): Promise<{ returned: Partial<Probe>; selected: Partial<Probe> }> {
  const id = uuidv7(clock);
  const [returned] = await db
    .insert(temporalProbe)
    .values({ orgId: ORG, id, ...values })
    .returning();
  const [selected] = await db
    .select()
    .from(temporalProbe)
    .where(eq(temporalProbe.id, id));
  if (!returned || !selected) throw new Error('expected a row');
  return { returned, selected };
}

const VALUES: Values[] = [
  { at: EPOCH },
  { at: MICROS_2026 },
  { at: PRE_1970 },
  { at: PRE_1900 },
  // A wall-clock time that doesn't exist in New York (spring forward); it has no zone, so it's kept.
  { localAt: Temporal.PlainDateTime.from('2026-03-08T02:30:00') },
  { localAt: Temporal.PlainDateTime.from('2026-11-01T01:30:00.000001') },
  { on: Temporal.PlainDate.from('2028-02-29') },
  { callTime: Temporal.PlainTime.from('00:00') },
  { callTime: Temporal.PlainTime.from('23:59:59.999999') },
  { callTime: Temporal.PlainTime.from('19:30:00.000123') },
  { validDuring: { from: EPOCH, to: MICROS_2026 } },
  { validDuring: { from: PRE_1900, to: null } },
];

describe.each(TIME_ZONES)('with the session in %s', (timeZone) => {
  dbTest(
    'each builder round-trips through insert … returning and select',
    async ({ freshDb }) => {
      const { db } = await open(freshDb, timeZone);
      for (const values of VALUES) {
        const { returned, selected } = await roundTrip(db, values);
        const expected = {
          at: null,
          localAt: null,
          on: null,
          callTime: null,
          validDuring: null,
          ...text(values),
        };
        expect(text(returned)).toMatchObject(expected);
        expect(text(selected)).toMatchObject(expected);
      }
    },
  );

  dbTest(
    'sub-microsecond precision is truncated on write',
    async ({ freshDb }) => {
      const { db } = await open(freshDb, timeZone);
      const { returned, selected } = await roundTrip(db, {
        at: NANOS_2026,
        localAt: Temporal.PlainDateTime.from('2026-10-31T12:34:56.123456789'),
        callTime: Temporal.PlainTime.from('12:34:56.123456789'),
        validDuring: { from: NANOS_2026, to: NANOS_2026.add({ hours: 1 }) },
      });
      const expected = {
        at: '2026-10-31T12:34:56.123456Z',
        localAt: '2026-10-31T12:34:56.123456',
        callTime: '12:34:56.123456',
        validDuring:
          '[2026-10-31T12:34:56.123456Z,2026-10-31T13:34:56.123456Z)',
      };
      expect(text(returned)).toMatchObject(expected);
      expect(text(selected)).toMatchObject(expected);
    },
  );
});

dbTest(
  'the pre-1900 instant is printed with an offset that has seconds',
  async ({ freshDb }) => {
    const { client } = await open(freshDb, 'UTC');
    const printed: string[] = [];
    for (const timeZone of ['America/New_York', 'Asia/Kolkata']) {
      await client.query(`select set_config('TimeZone', $1, false)`, [
        timeZone,
      ]);
      const { rows } = await client.query<{ at: string }>(
        'select $1::timestamptz::text as at',
        [PRE_1900.toString()],
      );
      printed.push(...rows.map((row) => row.at));
    }
    expect(printed).toEqual([
      '1850-06-01 07:03:58-04:56:02',
      '1850-06-01 17:53:28+05:53:28',
    ]);
  },
);

dbTest(
  'an instantRange is half-open: it contains from, not to, and an open one has no end',
  async ({ freshDb }) => {
    const { client, db } = await open(freshDb, 'America/New_York');
    const contains = async (
      validDuring: InstantRange,
      at: Temporal.Instant,
    ) => {
      const { returned } = await roundTrip(db, { validDuring });
      const { rows } = await client.query<{
        stored: string;
        contains: boolean;
      }>(
        `select valid_during::text as stored, valid_during @> $2::timestamptz as contains
         from temporal_probe where id = $1`,
        [returned.id, at.toString()],
      );
      return rows[0];
    };
    const finite = { from: EPOCH, to: MICROS_2026 };
    const openEnded = { from: MICROS_2026, to: null };
    const finiteText =
      '["1969-12-31 19:00:00-05","2026-10-31 08:34:56.123456-04")';
    const openText = '["2026-10-31 08:34:56.123456-04",)';
    expect(await contains(finite, EPOCH)).toEqual({
      stored: finiteText,
      contains: true,
    });
    expect(await contains(finite, MICROS_2026)).toEqual({
      stored: finiteText,
      contains: false,
    });
    expect(await contains(openEnded, MICROS_2026)).toEqual({
      stored: openText,
      contains: true,
    });
    expect(await contains(openEnded, FAR_FUTURE)).toEqual({
      stored: openText,
      contains: true,
    });
  },
);

dbTest(
  'a range with to <= from throws before reaching Postgres',
  async ({ freshDb }) => {
    const { client, db } = await open(freshDb, 'UTC');
    const query = vi.spyOn(client, 'query');
    for (const validDuring of [
      { from: MICROS_2026, to: MICROS_2026 },
      { from: MICROS_2026, to: EPOCH },
      { from: MICROS_2026, to: NANOS_2026 },
    ] satisfies InstantRange[]) {
      await expect(roundTrip(db, { validDuring })).rejects.toThrow(RangeError);
    }
    expect(query).not.toHaveBeenCalled();
  },
);

const UNSUPPORTED: [column: string, value: string][] = [
  ['at', 'infinity'],
  ['at', '-infinity'],
  ['local_at', 'infinity'],
  ['local_at', '-infinity'],
  ['on', 'infinity'],
  ['on', '-infinity'],
  ['valid_during', 'empty'],
  ['valid_during', '("2026-01-01 00:00:00+00","2027-01-01 00:00:00+00")'],
  ['valid_during', '["2026-01-01 00:00:00+00","2027-01-01 00:00:00+00"]'],
  ['valid_during', '(,"2027-01-01 00:00:00+00")'],
  ['valid_during', '["2026-01-01 00:00:00+00",infinity)'],
  ['valid_during', '[-infinity,"2027-01-01 00:00:00+00")'],
];

dbTest(
  'reading a value outside the mappings throws instead of coercing it',
  async ({ freshDb }) => {
    const { client, db } = await open(freshDb, 'UTC');
    // Column names come from the fixed list above, never from input.
    for (const [column, value] of UNSUPPORTED) {
      const id = uuidv7(clock);
      await client.query(
        `insert into temporal_probe (org_id, id, "${column}") values ($1, $2, $3)`,
        [ORG, id, value],
      );
      await expect(
        db.select().from(temporalProbe).where(eq(temporalProbe.id, id)),
      ).rejects.toThrow('a Postgres value could not be decoded');
    }
  },
);

dbTest(
  'Postgres takes uuidv7() as uuid and orders it by its instant',
  async ({ db }) => {
    const earlier = new FixedClock(MICROS_2026);
    const later = new FixedClock(MICROS_2026.add({ milliseconds: 1 }));
    for (let i = 0; i < 100; i++) {
      const { rows } = await db.query<{ ordered: boolean }>(
        'select $1::uuid < $2::uuid as ordered',
        [uuidv7(earlier), uuidv7(later)],
      );
      expect(rows).toEqual([{ ordered: true }]);
    }
  },
);
