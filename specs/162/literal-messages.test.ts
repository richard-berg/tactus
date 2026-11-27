// Target: packages/db/src/literal-messages.test.ts
// #104: errors thrown by @tactus/db carry fixed literal messages, with the values that used to be
// interpolated attached as properties instead.
import { FixedClock, Temporal } from '@tactus/clock';
import { getTableConfig, uuid } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import {
  dataClass,
  globalForeignKey,
  globalTable,
  tenantForeignKey,
  tenantTable,
  type AnyGlobalTable,
  type AnyTenantTable,
} from './conventions.ts';
import {
  decodeInstant,
  decodeInstantRange,
  decodePlainDate,
  decodePlainDateTime,
  decodePlainTime,
} from './temporal.ts';
import { uuidv7 } from './uuid.ts';

/** The error `fn` throws; fails if it doesn't throw. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('conventions', () => {
  test.each([
    ['tenantTable', 'orgId'],
    ['tenantTable', 'id'],
    ['globalTable', 'id'],
  ] as const)(
    '%s() refuses a declared %s with a literal message and { table, column, kind }',
    (helper, column) => {
      const columns = { [column]: dataClass('directory', uuid('x')) };
      const error = thrown(() =>
        helper === 'tenantTable'
          ? tenantTable('clash_table', columns as never)
          : globalTable('clash_table', columns as never),
      );
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({
        message:
          "tenantTable() and globalTable() add this column; don't declare it",
        table: 'clash_table',
        column,
        kind: helper === 'tenantTable' ? 'tenant' : 'global',
      });
    },
  );

  test('tenantForeignKey() to a global table: a literal message and { table }', () => {
    const person = globalTable('literal_person', {});
    const toGlobal = tenantTable(
      'literal_to_global',
      { personId: dataClass('directory', uuid('person_id')) },
      (t) => [
        tenantForeignKey(t, {
          columns: [t.personId],
          foreignTable: person as unknown as AnyTenantTable,
        }),
      ],
    );
    const error = thrown(() => getTableConfig(toGlobal));
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      message:
        "tenantForeignKey(): the referenced table isn't a tenant table; use globalForeignKey()",
      table: 'literal_person',
    });
  });

  test('globalForeignKey() to a tenant table: a literal message and { table }', () => {
    const parent = tenantTable('literal_parent', {});
    const toTenant = tenantTable(
      'literal_to_tenant',
      { parentId: dataClass('directory', uuid('parent_id')) },
      (t) => [
        globalForeignKey({
          columns: [t.parentId],
          foreignTable: parent as unknown as AnyGlobalTable,
        }),
      ],
    );
    const error = thrown(() => getTableConfig(toTenant));
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      message:
        "globalForeignKey(): the referenced table isn't a global table; use tenantForeignKey()",
      table: 'literal_parent',
    });
  });
});

describe('uuidv7()', () => {
  test.each([-1, 2 ** 48])(
    'a clock at %d ms: a RangeError with a literal message and { ms }',
    (ms) => {
      const clock = new FixedClock(Temporal.Instant.fromEpochMilliseconds(ms));
      const error = thrown(() => uuidv7(clock));
      expect(error).toBeInstanceOf(RangeError);
      expect(error).toMatchObject({
        message: 'uuidv7(): the clock is outside the 48-bit millisecond range',
        ms,
      });
      expect((error as Error).message).not.toContain(String(ms));
    },
  );
});

describe('temporal decoders', () => {
  // A distinctive bad input: it must never reach the message.
  const BAD = 'not-a-value-7f3a';
  test.each([
    ['decodePlainDate', () => decodePlainDate(BAD), 'a finite ISO date'],
    ['decodePlainTime', () => decodePlainTime(BAD), 'an ISO time of day'],
    [
      'decodePlainDateTime',
      () => decodePlainDateTime(BAD),
      'a finite ISO timestamp',
    ],
    ['decodeInstant', () => decodeInstant(BAD), 'a finite ISO timestamptz'],
    [
      'decodeInstantRange',
      () => decodeInstantRange(BAD),
      'a tstzrange of the form [from,to) or [from,) with finite bounds',
    ],
  ] as const)(
    '%s: a DecodeError with a literal message and { fn, expected }',
    (fn, decode, expected) => {
      const error = thrown(decode);
      expect(error).toBeInstanceOf(RangeError);
      expect(error).toMatchObject({
        name: 'DecodeError',
        message: 'a Postgres value could not be decoded',
        fn,
        expected,
      });
      expect(String(error)).not.toContain(BAD);
      expect((error as Error).stack).not.toContain(BAD);
    },
  );
});
