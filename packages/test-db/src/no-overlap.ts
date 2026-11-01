// describeNoOverlap(): the invariant-3 and guard suite every time-ranged fact table runs (#29).
import { Temporal } from '@tactus/clock';
import {
  checkTimeRangeCoverage,
  encodeInstantRange,
  isFactOverlap,
  type InstantRange,
} from '@tactus/db';
import { escapeIdentifier, type Client } from 'pg';
import { describe, expect } from 'vitest';
import { asTenant, ORG_A, ORG_B } from './fixtures/index.ts';
import { dbTest } from './index.ts';

type Key = Record<string, unknown>;

export interface NoOverlapOptions {
  /** The SQL table name. */
  table: string;
  /** Creates or seeds whatever the rows reference, as the migrator. */
  setup?: (migrator: Client) => Promise<void>;
  /** Two different keys in `ORG_A` (column name → value). */
  keys: [Key, Key];
  /**
   * A key that's valid in `ORG_B`, for "the same range in another org". Defaults to `keys[0]`; set it
   * when a key column references another tenant table, since the composite foreign key ties a key to
   * its org.
   */
  otherOrgKey?: Key;
  /** Writes one fact, as `tactus_app`. `describeNoOverlap()` calls it inside `asTenant()`. */
  insert(
    app: Client,
    row: { orgId: string; id: string; key: Key; validDuring: InstantRange },
  ): Promise<void>;
  /** A column other than the key, `org_id`, `id`, and `valid_during`, and a new value for it. */
  otherColumn?: { name: string; value: unknown };
}

const EXCLUSION_VIOLATION = '23P01';
const CHECK_VIOLATION = '23514';
const RAISE_EXCEPTION = 'P0001';

const at = (iso: string) => Temporal.Instant.from(iso);
const A = at('2026-01-01T00:00:00.000001Z');
const B = at('2026-03-01T00:00:00.000002Z');
const C = at('2026-06-01T00:00:00.000003Z');
const D = at('2026-09-01T00:00:00.000004Z');

const range = (from: Temporal.Instant, to: Temporal.Instant | null) => ({
  from,
  to,
});

/** The SQLSTATE behind `error`, which Drizzle may have wrapped. */
function pgCode(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = cause;
  }
  return undefined;
}

let counter = 0;
/** A fresh synthetic UUIDv7 for each fact. */
function nextId(): string {
  counter += 1;
  return `01920000-0000-7000-8000-${counter.toString(16).padStart(12, '0')}`;
}

/**
 * Registers a `describe()` block proving invariant 3 (no overlapping `valid_during` for one key) and
 * the fact guard (#29) for one time-ranged table, each case in a `freshDb`.
 */
export function describeNoOverlap(
  name: string,
  options: NoOverlapOptions,
): void {
  const table = escapeIdentifier(options.table);
  const [key, otherKey] = options.keys;
  const otherOrgKey = options.otherOrgKey ?? key;

  async function prepare(freshDb: {
    migrator(): Promise<Client>;
    app(): Promise<Client>;
  }) {
    const migrator = await freshDb.migrator();
    await options.setup?.(migrator);
    const app = await freshDb.app();
    const insert = (
      validDuring: InstantRange,
      orgId = ORG_A,
      factKey = key,
      id = nextId(),
    ) =>
      asTenant(app, orgId, () =>
        options.insert(app, { orgId, id, key: factKey, validDuring }),
      ).then(() => id);
    const raw = (orgId: string, text: string, params: unknown[]) =>
      asTenant(app, orgId, () => app.query(text, params));
    const row = async (id: string) => {
      const { rows } = await raw(
        ORG_A,
        `select to_jsonb(t) as row from ${table} t where id = $1`,
        [id],
      );
      return rows[0] as { row: Record<string, unknown> } | undefined;
    };
    return { migrator, app, insert, raw, row };
  }

  describe(`${name}: invariant 3 (no overlapping valid_during per key)`, () => {
    for (const [label, first, second] of [
      ['identical ranges', range(A, C), range(A, C)],
      ['a partial overlap', range(A, C), range(B, D)],
      ['one inside the other', range(A, D), range(B, C)],
      ['an open fact, then any later start', range(A, null), range(D, null)],
    ] as const) {
      dbTest(`rejects ${label} with 23P01`, async ({ freshDb }) => {
        const { insert } = await prepare(freshDb);
        await insert(first);
        const error: unknown = await insert(second).catch((e: unknown) => e);
        expect(pgCode(error)).toBe(EXCLUSION_VIOLATION);
        expect(isFactOverlap(error)).toBe(true);
      });
    }

    dbTest('accepts adjacent facts [a,b) and [b,c)', async ({ freshDb }) => {
      const { insert } = await prepare(freshDb);
      await insert(range(A, B));
      await insert(range(B, C));
      await insert(range(C, null));
    });

    dbTest(
      'accepts the same range for another key, and in another org',
      async ({ freshDb }) => {
        const { insert } = await prepare(freshDb);
        await insert(range(A, null));
        await insert(range(A, null), ORG_A, otherKey);
        await insert(range(A, null), ORG_B, otherOrgKey);
      },
    );

    for (const [label, text] of [
      ['empty', 'empty'],
      ['(a,b]', `("2026-01-01 00:00:00+00","2026-03-01 00:00:00+00"]`],
      ['[a,b]', `["2026-01-01 00:00:00+00","2026-03-01 00:00:00+00"]`],
      ['(,b)', `(,"2026-03-01 00:00:00+00")`],
    ] as const) {
      dbTest(`rejects the range ${label} with 23514`, async ({ freshDb }) => {
        const { insert, raw } = await prepare(freshDb);
        const source = await insert(range(A, B));
        // Every column but generated ones, which can't be written (428C9).
        const { rows } = await raw(
          ORG_A,
          `select string_agg(quote_ident(attname), ', ' order by attnum) as columns
             from pg_attribute where attrelid = $1::regclass and attnum > 0
               and not attisdropped and attgenerated = ''`,
          [options.table],
        );
        const columns = (rows[0] as { columns: string }).columns;
        await expect(
          raw(
            ORG_A,
            `insert into ${table} (${columns})
               select ${columns}
               from jsonb_populate_record(null::${table}, (
                 select to_jsonb(s) || jsonb_build_object('id', $2::uuid, 'valid_during', $3::text)
                 from ${table} s where s.id = $1))`,
            [source, nextId(), text],
          ),
        ).rejects.toMatchObject({ code: CHECK_VIOLATION });
      });
    }
  });

  describe(`${name}: the fact guard (only closing an open range)`, () => {
    const setRange = (value: InstantRange) => encodeInstantRange(value);

    dbTest(
      'closing an open fact succeeds, with one update audit row on valid_during',
      async ({ freshDb }) => {
        const { insert, raw } = await prepare(freshDb);
        const id = await insert(range(A, null));
        await raw(
          ORG_A,
          `update ${table} set valid_during = $2::tstzrange where id = $1`,
          [id, setRange(range(A, B))],
        );
        const { rows } = await raw(
          ORG_A,
          `select changed_columns from audit_log where row_id = $1 and op = 'update'`,
          [id],
        );
        expect(rows).toEqual([{ changed_columns: ['valid_during'] }]);
      },
    );

    const failing: [
      string,
      (id: string) => [string, unknown[]],
      InstantRange,
    ][] = [
      [
        'changing a key column',
        (id) => {
          const [column, value] = Object.entries(otherKey).find(
            ([c, v]) => key[c] !== v,
          ) ?? ['', null];
          return [
            `update ${table} set ${escapeIdentifier(column)} = $2 where id = $1`,
            [id, value],
          ];
        },
        range(A, null),
      ],
      [
        'changing the lower bound',
        (id) => [
          `update ${table} set valid_during = $2::tstzrange where id = $1`,
          [id, setRange(range(B, null))],
        ],
        range(A, null),
      ],
      [
        're-closing a closed fact at a different instant',
        (id) => [
          `update ${table} set valid_during = $2::tstzrange where id = $1`,
          [id, setRange(range(A, C))],
        ],
        range(A, B),
      ],
      [
        'reopening a closed fact',
        (id) => [
          `update ${table} set valid_during = $2::tstzrange where id = $1`,
          [id, setRange(range(A, null))],
        ],
        range(A, B),
      ],
    ];
    const other = options.otherColumn;
    if (other) {
      failing.push([
        `changing ${other.name}`,
        (id) => [
          `update ${table} set ${escapeIdentifier(other.name)} = $2 where id = $1`,
          [id, other.value],
        ],
        range(A, null),
      ]);
    }

    for (const [label, statement, initial] of failing) {
      dbTest(
        `${label} fails with P0001 and leaves the row unchanged`,
        async ({ freshDb }) => {
          const { insert, raw, row } = await prepare(freshDb);
          const id = await insert(initial);
          const before = await row(id);
          const [text, params] = statement(id);
          await expect(raw(ORG_A, text, params)).rejects.toMatchObject({
            code: RAISE_EXCEPTION,
            message: expect.stringMatching(/^tactus_fact: /) as unknown,
          });
          expect(await row(id)).toEqual(before);
        },
      );
    }

    dbTest(
      'a no-op update succeeds, and a delete succeeds and is audited',
      async ({ freshDb }) => {
        const { insert, raw, row } = await prepare(freshDb);
        const id = await insert(range(A, B));
        await raw(
          ORG_A,
          `update ${table} set valid_during = valid_during where id = $1`,
          [id],
        );
        await raw(ORG_A, `delete from ${table} where id = $1`, [id]);
        expect(await row(id)).toBeUndefined();
        const { rows } = await raw(
          ORG_A,
          `select op from audit_log where row_id = $1 order by xact_seq`,
          [id],
        );
        expect(rows.map((r: { op: string }) => r.op)).toContain('delete');
      },
    );

    dbTest(
      'binds the migrator too, unless the trigger is disabled, which the coverage check reports',
      async ({ freshDb }) => {
        const { migrator, insert } = await prepare(freshDb);
        const id = await insert(range(A, null));
        const lower = (client: Client) =>
          asTenant(client, ORG_A, () =>
            client.query(
              `update ${table} set valid_during = $2::tstzrange where id = $1`,
              [id, setRange(range(B, null))],
            ),
          );
        await expect(lower(migrator)).rejects.toMatchObject({
          code: RAISE_EXCEPTION,
        });
        await migrator.query(`alter table ${table} disable trigger fact_guard`);
        await lower(migrator);
        expect(await checkTimeRangeCoverage(migrator)).toContain(
          `${options.table}: trigger fact_guard is disabled`,
        );
        await migrator.query(`alter table ${table} enable trigger fact_guard`);
        expect(await checkTimeRangeCoverage(migrator)).toEqual([]);
      },
    );
  });
}
