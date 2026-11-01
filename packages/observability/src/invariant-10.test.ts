// Invariant 10 (docs/domain-model.md): `sensitive` values never appear in logs, Sentry events,
// emails, or push payloads. This test covers logs. Each sink adds its scenario here (README.md).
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
import { expect } from 'vitest';
import { createLogger, redactionPolicy, type Logger } from './index.ts';
import { canary, captureLogs, expectNoCanaries } from './testing.ts';

// Fixed, synthetic UUIDv7 values.
const ORG_A = '01920000-0000-7000-8000-00000000000a';
const ORG_B = '01920000-0000-7000-8000-00000000000b';
const ROW = '01920000-0000-7000-8000-0000000000c1';
// synthetic_child.phone is `personal` and synthetic_parent.label is `directory`: both must survive.
const PHONE = '555-0100';
const LABEL = 'synthetic parent label';

const NOT_NULL_VIOLATION = '23502';
const INVALID_TEXT_REPRESENTATION = '22P02';

interface Case {
  column: SensitiveColumn;
  canary: string;
}

/** A row as Drizzle returns it: TypeScript property names. */
const drizzleRow = ({ column, canary }: Case) => ({
  orgId: ORG_A,
  id: ROW,
  phone: PHONE,
  label: LABEL,
  [column.key]: canary,
});

/** A row as `pg` returns it: SQL column names. */
const pgRow = ({ column, canary }: Case) => ({
  org_id: ORG_A,
  id: ROW,
  phone: PHONE,
  label: LABEL,
  [column.name]: canary,
});

/**
 * Scenarios 1 and 2. Each logs the canary in one shape and returns what it handed the logger, for
 * the positive control. Errors use enumerable properties so `JSON.stringify` sees the canary too.
 */
const scenarios: Record<string, (log: Logger, c: Case) => unknown> = {
  'a Drizzle row (camelCase keys)': (log, c) => {
    const fields = { row: drizzleRow(c) };
    log.info(fields, 'drizzle row');
    return fields;
  },
  'a raw pg row (snake_case keys)': (log, c) => {
    const fields = { row: pgRow(c) };
    log.info(fields, 'pg row');
    return fields;
  },
  'rows nested in an array': (log, c) => {
    const fields = { rows: [drizzleRow(c), [pgRow(c)]] };
    log.info(fields, 'rows');
    return fields;
  },
  'an Error property': (log, c) => {
    const fields = {
      err: Object.assign(new Error('save failed'), drizzleRow(c)),
    };
    log.error(fields, 'error property');
    return fields;
  },
  'inside a cause': (log, c) => {
    const inner = Object.assign(new Error('inner'), { row: pgRow(c) });
    const fields = {
      err: Object.assign(new Error('outer'), {
        cause: Object.assign(new Error('middle'), { cause: inner }),
      }),
    };
    log.error(fields, 'cause');
    return fields;
  },
  'child() bindings': (log, c) => {
    const bindings = { row: drizzleRow(c), ...pgRow(c) };
    log.child(bindings).info('child');
    return bindings;
  },
  'a custom field under any key': (log, c) => {
    const fields = {
      custom: { favoriteHymn: c.canary },
      row: { ...drizzleRow(c), custom: { any_key: c.canary } },
    };
    log.info(fields, 'custom');
    return fields;
  },
};

async function failure(query: PromiseLike<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (error) {
    return error;
  }
  throw new Error('expected the insert to fail');
}

dbTest(
  'invariant 10: sensitive values never appear in logs',
  async ({ freshDb }) => {
    const synthetic = sensitiveColumns(syntheticSchema);
    // Tables added from #30 onward are covered automatically.
    const production = sensitiveColumns(schema);
    expect(synthetic).toContainEqual({
      table: 'synthetic_child',
      key: 'privateNote',
      name: 'private_note',
    });

    const cases: Case[] = [...synthetic, ...production].map((column) => ({
      column,
      canary: canary(column.name),
    }));
    const canaries = cases.map((c) => c.canary);
    const capture = captureLogs();
    const log = createLogger({
      clock: new FixedClock(Temporal.Instant.from('2026-10-23T12:00:00Z')),
      policy: redactionPolicy([...synthetic, ...production]),
      level: 'trace',
      destination: capture.destination,
    });

    const rawInputs: { scenario: string; c: Case; input: unknown }[] = [];
    for (const c of cases) {
      for (const [scenario, run] of Object.entries(scenarios)) {
        rawInputs.push({ scenario, c, input: run(log, c) });
      }
    }

    // Scenario 3: real database errors, which echo row values in their text.
    const privateNote = cases.find(
      (c) =>
        c.column.table === 'synthetic_child' &&
        c.column.name === 'private_note',
    );
    if (!privateNote)
      throw new Error('synthetic_child.private_note is missing');
    // The owner sees the failing row in `detail`; RLS or a missing SELECT grant would hide it.
    // Tenant tables force RLS even for their owner (#21), so lift that for this one table here.
    const migrator = await freshDb.migrator();
    await createSyntheticTables(migrator);
    await migrator.query(
      'alter table synthetic_child no force row level security',
    );
    const viaDrizzle = (parentId: string | null) =>
      failure(
        drizzle({ client: migrator })
          .insert(syntheticChild)
          .values({
            orgId: ORG_A,
            id: ROW,
            parentId: parentId as string,
            phone: PHONE,
            privateNote: privateNote.canary,
          }),
      );
    const viaPg = (parentId: string | null) =>
      failure(
        migrator.query(
          `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
           values ($1, $2, $3, $4, $5)`,
          [ORG_B, ROW, parentId, PHONE, privateNote.canary],
        ),
      );
    // A null parent_id fails with the whole row in `detail`. The canary as a uuid fails with the
    // canary quoted in the message, as it would for any non-text sensitive column.
    const notNull = { drizzle: await viaDrizzle(null), pg: await viaPg(null) };
    const badInput = {
      drizzle: await viaDrizzle(privateNote.canary),
      pg: await viaPg(privateNote.canary),
    };
    for (const err of [notNull.drizzle, notNull.pg]) {
      log.error({ err }, 'insert failed: not null');
    }
    for (const err of [badInput.drizzle, badInput.pg]) {
      log.error({ err }, 'insert failed: bad input');
    }

    // Positive control: without redaction, every input contains its canary, so the check below
    // isn't vacuous, and Drizzle and Postgres really do echo the value.
    for (const { scenario, c, input } of rawInputs) {
      expect(JSON.stringify(input), `${scenario}: ${c.column.name}`).toContain(
        c.canary,
      );
    }
    const echoes = (code: string, field: 'detail' | 'message') => ({
      code,
      [field]: expect.stringContaining(privateNote.canary) as unknown,
    });
    for (const [error, code, field] of [
      [notNull, NOT_NULL_VIOLATION, 'detail'],
      [badInput, INVALID_TEXT_REPRESENTATION, 'message'],
    ] as const) {
      expect(error.drizzle).toBeInstanceOf(DrizzleQueryError);
      const { message, stack, cause } = error.drizzle as DrizzleQueryError;
      expect(message).toContain(privateNote.canary);
      expect(stack).toContain(privateNote.canary);
      expect(cause).toMatchObject(echoes(code, field));
      expect(error.pg).toMatchObject(echoes(code, field));
    }

    const records = capture.records();
    expect(records).toHaveLength(
      cases.length * Object.keys(scenarios).length + 4,
    );
    expectNoCanaries(capture.text(), canaries);
    expectNoCanaries(records, canaries);

    // Redaction is by key: personal and directory values are logged as is.
    expect(capture.text()).toContain(PHONE);
    expect(capture.text()).toContain(LABEL);
    // The errors stay useful.
    const failedQuery = expect.stringMatching(
      /^Failed query: insert into "synthetic_child"/,
    ) as unknown;
    const logged = (err: Record<string, unknown>) =>
      expect.objectContaining({
        err: expect.objectContaining(err) as unknown,
      }) as unknown;
    expect(records.slice(-4)).toEqual([
      logged({
        message: failedQuery,
        cause: expect.objectContaining({
          code: NOT_NULL_VIOLATION,
          column: 'parent_id',
        }) as unknown,
      }),
      logged({ code: NOT_NULL_VIOLATION, table: 'synthetic_child' }),
      logged({
        message: failedQuery,
        cause: expect.objectContaining({
          code: INVALID_TEXT_REPRESENTATION,
          message: 'invalid input syntax for type uuid',
        }) as unknown,
      }),
      logged({
        code: INVALID_TEXT_REPRESENTATION,
        message: 'invalid input syntax for type uuid',
      }),
    ]);
  },
);
