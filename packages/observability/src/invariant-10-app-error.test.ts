// Target: packages/observability/src/invariant-10-app-error.test.ts
// Invariant 10 (docs/domain-model.md) for AppError (#104): values put in an AppError's `details`,
// or carried by its `cause`, never reach the logs. The other log scenarios are in
// invariant-10.test.ts.
import { FixedClock, Temporal } from '@tactus/clock';
import { schema, sensitiveColumns, type SensitiveColumn } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import {
  createSyntheticTables,
  syntheticChild,
  syntheticSchema,
} from '@tactus/test-db/fixtures';
import { DrizzleQueryError } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import { AppError, createLogger, redactionPolicy } from './index.ts';
import { canary, captureLogs, expectNoCanaries } from './testing.ts';

// Fixed, synthetic UUIDv7 values.
const ORG_A = '01920000-0000-7000-8000-00000000000a';
const ROW = '01920000-0000-7000-8000-0000000000c1';
// synthetic_child.phone is `personal`: it must survive.
const PHONE = '555-0100';

class SyntheticSaveError extends AppError<'synthetic save failed'> {}

interface Case {
  column: SensitiveColumn;
  canary: string;
}

/** Each logs one AppError shape holding the canary and returns that error, for the positive control. */
const scenarios: Record<
  string,
  (log: ReturnType<typeof createLogger>, c: Case) => Error
> = {
  "details under the column's property name": (log, { column, canary }) => {
    const err = new AppError('synthetic save failed', {
      details: { [column.key]: canary, rowId: ROW },
    });
    log.error({ err }, 'app error');
    return err;
  },
  "details under the column's SQL name": (log, { column, canary }) => {
    const err = new SyntheticSaveError('synthetic save failed', {
      details: { [column.name]: canary, rowId: ROW },
    });
    log.error({ err }, 'app error subclass');
    return err;
  },
  'nested details (an object inside an array)': (log, { column, canary }) => {
    const err = new AppError('synthetic save failed', {
      details: {
        rows: [{ id: ROW, phone: PHONE, [column.key]: canary }],
        groups: [[{ [column.name]: canary }]],
      },
    });
    log.error({ err }, 'app error nested');
    return err;
  },
  'a cause whose properties hold the row': (log, { column, canary }) => {
    const inner = Object.assign(new Error('inner'), {
      row: { id: ROW, [column.key]: canary },
    });
    const err = new SyntheticSaveError('synthetic save failed', {
      cause: inner,
    });
    log.error({ err }, 'app error cause');
    return err;
  },
};

/** Text that includes non-enumerable `stack` and `cause`, for the positive control. */
function rawText(value: unknown): string {
  const seen = new Set<unknown>();
  return JSON.stringify(value, function (_key, item: unknown) {
    if (typeof item === 'object' && item !== null) {
      if (seen.has(item)) return undefined;
      seen.add(item);
    }
    if (item instanceof Error) {
      return {
        message: item.message,
        stack: item.stack,
        cause: item.cause,
        own: Object.fromEntries(Object.entries(item)),
      };
    }
    return item;
  });
}

async function failure(query: PromiseLike<unknown>): Promise<Error> {
  try {
    await query;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected the insert to fail with an Error');
}

test('invariant 10: AppError details and causes never leak sensitive values', () => {
  const synthetic = sensitiveColumns(syntheticSchema);
  const production = sensitiveColumns(schema);
  const cases: Case[] = [...synthetic, ...production].map((column) => ({
    column,
    canary: canary(column.name),
  }));
  const capture = captureLogs();
  const log = createLogger({
    clock: new FixedClock(Temporal.Instant.from('2026-11-27T12:00:00Z')),
    policy: redactionPolicy([...synthetic, ...production]),
    level: 'trace',
    destination: capture.destination,
  });

  const raw: { scenario: string; c: Case; err: Error }[] = [];
  for (const c of cases) {
    for (const [scenario, run] of Object.entries(scenarios)) {
      raw.push({ scenario, c, err: run(log, c) });
    }
  }

  // Positive control: before redaction, every error holds its canary.
  for (const { scenario, c, err } of raw) {
    expect(rawText(err), `${scenario}: ${c.column.name}`).toContain(c.canary);
  }
  const records = capture.records();
  expect(records).toHaveLength(cases.length * Object.keys(scenarios).length);
  const canaries = cases.map((c) => c.canary);
  expectNoCanaries(capture.text(), canaries);
  expectNoCanaries(records, canaries);
  // Redaction is by key: directory and personal values in details survive.
  expect(capture.text()).toContain(ROW);
  expect(capture.text()).toContain(PHONE);
  // The error's literal message and class name survive.
  expect(records).toContainEqual(
    expect.objectContaining({
      err: expect.objectContaining({
        type: 'SyntheticSaveError',
        message: 'synthetic save failed',
      }) as unknown,
    }),
  );
});

dbTest(
  'invariant 10: an AppError whose cause is a real Drizzle or pg error never leaks the row',
  async ({ freshDb }) => {
    const privateNote = canary('private_note');
    const capture = captureLogs();
    const log = createLogger({
      clock: new FixedClock(Temporal.Instant.from('2026-11-27T12:00:00Z')),
      policy: redactionPolicy([
        ...sensitiveColumns(syntheticSchema),
        ...sensitiveColumns(schema),
      ]),
      level: 'trace',
      destination: capture.destination,
    });
    // The owner sees the failing row in `detail`; lift forced RLS on this one table, as in
    // invariant-10.test.ts.
    const migrator = await freshDb.migrator();
    await createSyntheticTables(migrator);
    await migrator.query(
      'alter table synthetic_child no force row level security',
    );
    // A null parent_id fails with the whole row, canary included, in `detail` and Drizzle's params.
    const viaDrizzle = await failure(
      drizzle({ client: migrator })
        .insert(syntheticChild)
        .values({
          orgId: ORG_A,
          id: ROW,
          parentId: null as unknown as string,
          phone: PHONE,
          privateNote,
        }),
    );
    const viaPg = await failure(
      migrator.query(
        `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
         values ($1, $2, $3, $4, $5)`,
        [ORG_A, ROW, null, PHONE, privateNote],
      ),
    );

    // Positive control: both real errors echo the canary.
    expect(viaDrizzle).toBeInstanceOf(DrizzleQueryError);
    expect(viaDrizzle.message).toContain(privateNote);
    expect(viaPg).toMatchObject({
      code: '23502',
      detail: expect.stringContaining(privateNote) as unknown,
    });

    for (const cause of [viaDrizzle, viaPg]) {
      const err = new SyntheticSaveError('synthetic save failed', {
        cause,
        details: { rowId: ROW },
      });
      expect(rawText(err)).toContain(privateNote);
      log.error({ err }, 'insert failed');
    }

    const records = capture.records();
    expect(records).toHaveLength(2);
    expectNoCanaries(capture.text(), [privateNote]);
    expectNoCanaries(records, [privateNote]);
    // The errors stay useful.
    expect(records).toEqual([
      expect.objectContaining({
        err: expect.objectContaining({
          type: 'SyntheticSaveError',
          message: 'synthetic save failed',
          details: { rowId: ROW },
          cause: expect.objectContaining({
            message: expect.stringMatching(
              /^Failed query: insert into "synthetic_child"/,
            ) as unknown,
          }) as unknown,
        }) as unknown,
      }),
      expect.objectContaining({
        err: expect.objectContaining({
          type: 'SyntheticSaveError',
          cause: expect.objectContaining({
            code: '23502',
            table: 'synthetic_child',
          }) as unknown,
        }) as unknown,
      }),
    ]);
  },
);
