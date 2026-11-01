# @tactus/db

The Drizzle schema, its migrations, and the table conventions every table follows ([ADR-004](../../docs/technical-design.md#adr-004-database-postgres-17-shared-schema-multi-tenancy), [ADR-017](../../docs/technical-design.md#adr-017-data-classification-and-gdpr-baseline-revised-2026-10-10), [domain model conventions](../../docs/domain-model.md#conventions-apply-to-every-table)).

## Commands

Run these from the repo root.

| Command                                                       | What it does                                                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @tactus/db db:generate`                        | Writes a SQL migration to [`migrations/`](migrations) for whatever changed in [`src/schema`](src/schema). Commit what it writes. |
| `pnpm --filter @tactus/db db:generate --custom --name <name>` | Writes an empty migration for SQL that Drizzle can't express, such as triggers or `FORCE ROW LEVEL SECURITY`.                    |
| `pnpm --filter @tactus/db db:check`                           | Checks the migration history for consistency.                                                                                    |
| `DATABASE_URL=… pnpm --filter @tactus/db db:migrate`          | Applies pending migrations to `DATABASE_URL`. Connect as the migrator role.                                                      |

In code, `migrate(client)` applies pending migrations through the given `pg` client and rejects if one fails. Applied migrations are recorded in `drizzle.__drizzle_migrations`, so running it again does nothing. The test harness ([`@tactus/test-db`](../test-db)) uses it to build its template database.

`migrations/` needs the operator's review (CODEOWNERS). Don't edit a migration once it's merged; add a new one. [`src/schema.test.ts`](src/schema.test.ts) fails when the schema has changes that no migration covers.

## Declaring tables

Export every table from [`src/schema/index.ts`](src/schema/index.ts), declared with one of two helpers:

- `tenantTable(name, columns, extraConfig?)` declares a table scoped to one org. It adds `org_id` and `id`, makes `(org_id, id)` the primary key, and attaches the `tenant_isolation` row-level security policy. Its migration also needs FORCE; see [Row-level security](#row-level-security).
- `globalTable(name, columns, extraConfig?)` declares a table outside tenant scope, such as `person`. It adds `id` as the primary key. Global tables get no RLS.

Wrap every column in `dataClass()` with its ADR-017 class: `directory`, `personal`, or `sensitive`. Nothing has a default; an unclassified column is a type error. The keys the helpers add are `directory`.

In `extraConfig`:

- `tenantForeignKey(t, { columns, foreignTable })` references another tenant table. The constraint is `(org_id, …columns) → (org_id, id)`, so Postgres rejects a reference to another org's row.
- `globalForeignKey({ columns, foreignTable })` references a global table. It doesn't include `org_id`.
- `tenantIndex(t, name).on(…)` and `tenantUniqueIndex(t, name).on(…)` add `org_id` as the first index column.

Each foreign-key helper refuses the other kind of table.

## IDs: `uuidv7(clock)`

IDs are UUIDv7 and there are no sequences ([ADR-004](../../docs/technical-design.md#adr-004-database-postgres-17-shared-schema-multi-tenancy)). `uuidv7(clock)` returns a lowercase, hyphenated RFC 9562 UUIDv7:

- The first 48 bits are `clock.now().epochMilliseconds`, from the injected `Clock` in [`@tactus/clock`](../clock). It never reads the system clock, so a `FixedClock` gives deterministic timestamps in tests.
- The other 74 bits (all but the version and variant) come from `crypto.getRandomValues`.
- There's no monotonic counter or module state, so IDs made in the same millisecond aren't ordered among themselves. IDs from later milliseconds sort after earlier ones, as `uuid` in Postgres too, which is what cursor pagination relies on (ADR-028).
- It throws `RangeError` for a millisecond below 0 or above 2^48 − 1.

Assign IDs explicitly on the server. There's no Drizzle `$defaultFn` and no SQL default. A UUIDv7 reveals when it was made: it's an identifier, not a secret.

## Dates and times: Temporal column builders

Temporal columns are declared with these builders, never with Drizzle's built-in `timestamp()`, `date()`, `time()`, or `interval()`, which deal in `Date` or strings. Each builder is a Drizzle `customType`, so `.notNull()` and the other modifiers work, and it still goes inside `dataClass()`.

| Builder               | Postgres type                   | TypeScript type          |
| --------------------- | ------------------------------- | ------------------------ |
| `instant(name)`       | `timestamptz`                   | `Temporal.Instant`       |
| `plainDateTime(name)` | `timestamp` (without time zone) | `Temporal.PlainDateTime` |
| `plainDate(name)`     | `date`                          | `Temporal.PlainDate`     |
| `plainTime(name)`     | `time` (without time zone)      | `Temporal.PlainTime`     |
| `instantRange(name)`  | `tstzrange`                     | `InstantRange`           |

`InstantRange` is `{ from: Temporal.Instant; to: Temporal.Instant | null }`, the half-open `[from, to)` of the domain model's `valid_during` columns. `to: null` is an open upper bound.

```ts
import { dataClass, tenantTable } from '../conventions.ts';
import { instantRange, plainDate } from '../temporal.ts';

export const enrollment = tenantTable('enrollment', {
  joinedOn: dataClass('personal', plainDate('joined_on').notNull()),
  validDuring: dataClass('directory', instantRange('valid_during').notNull()),
});
```

The rules:

- **Microseconds.** Postgres stores microseconds. Finer values are truncated toward the past before they're written (`…56.123456789` is stored as `…56.123456`), so a round trip is deterministic and a range bound never moves later.
- **Strict ranges.** Only `[from,to)` and `[from,)` are written or read. Writing throws `RangeError` if `to <= from` after truncation. Reading throws on `empty`, any other bound types, and `±infinity` bounds.
- **No coercion.** Decoding throws on `infinity` and `-infinity` and on anything that isn't Postgres's canonical ISO output (the default `DateStyle`). Error messages don't include the value.
- **Time zones.** Instants are written in UTC and read correctly in any session time zone, including historical offsets with seconds such as `-04:56:02`.

The builders use exported codecs, which are pure string ⇄ Temporal functions: `encodeInstant` / `decodeInstant`, `encodePlainDateTime` / `decodePlainDateTime`, `encodePlainDate` / `decodePlainDate`, `encodePlainTime` / `decodePlainTime`, and `encodeInstantRange` / `decodeInstantRange`. Raw-SQL callers, such as the audience compiler, use them for bound parameters and results; `pg`'s own parsers for raw `client.query` results aren't changed. `interval`, `daterange`, `tsrange`, and zoned date-times don't have builders yet; add one when a table needs it.

```ts
import { text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  globalForeignKey,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
} from '../conventions.ts';

export const note = tenantTable(
  'note',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    authorId: dataClass('directory', uuid('author_id').notNull()),
    body: dataClass('sensitive', text('body').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    globalForeignKey({ columns: [t.authorId], foreignTable: person }),
    tenantIndex(t, 'note_org_person_idx').on(t.orgPersonId),
  ],
);
```

## What `checkSchema()` enforces

[`src/schema.test.ts`](src/schema.test.ts) runs `checkSchema()` on every export of the schema. It reports:

- A table not declared with `tenantTable()` or `globalTable()`.
- A column whose data class is missing or isn't one of the three.
- A table without exactly one primary key.
- On a tenant table: a primary key, index, or unique constraint that doesn't begin with `org_id`.
- A foreign key to a tenant table that isn't composite on `org_id`, or one from a global table.
- A global table with an `org_id` column.
- A permissive policy on a tenant table other than `tenant_isolation`. Permissive policies are OR'd, so another one would widen access; restrictive ones are fine.
- A column made with Drizzle's built-in `timestamp()`, `date()`, `time()`, or `interval()`, in any mode. The message names the Temporal builder to use instead.

`dataClassOf(column)` and `tableKind(table)` read the declarations back, for code that needs a column's class. `sensitiveColumns(schema)` lists every `sensitive` column as `{ table, key, name }` (the TypeScript property and the SQL name) for the redacting logger in [`@tactus/observability`](../observability). It fails closed: a column without a valid class is listed too.

## Row-level security

Row-level security (RLS) is the second line of defense against cross-tenant access, behind app-level checks and the cross-tenant API tests ([ADR-021](../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise), invariant 38).

### Roles

| Role              | Attributes                                                                  | Owns                                                             | Member of |
| ----------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------- |
| `tactus_migrator` | `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`       | The database (so `public`) and everything the migrations create | nothing   |
| `tactus_app`      | `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`       | nothing                                                          | nothing   |

Roles are cluster-wide, so migrations can't create them. The order is:

1. `bootstrapRoles(admin, { app, migrator })`, as an admin (a superuser locally, `cloudsqlsuperuser` on Cloud SQL). It creates each role if it's missing; otherwise it corrects whichever attributes differ and resets the password. It's idempotent. Passwords must be non-empty printable ASCII. It computes each password's SCRAM-SHA-256 verifier itself and sends only that, so the cleartext never reaches Postgres or its logs, even when a statement fails. Role DDL can't take bound parameters, so the name and verifier go through `pg`'s `escapeIdentifier` and `escapeLiteral`. Its errors never include a password. It doesn't create databases or change role memberships.
2. Create the database `OWNER tactus_migrator`.
3. `migrate()` as the migrator. Migration `0001_rls_framework` defines `tactus_org_id()` and the default privileges, and revokes `CREATE` on `public` from `PUBLIC`. A revoke by a non-owner only warns, so the migration fails if `tactus_app` can still create in `public`. That happens in a database upgraded from before PG15, where the bootstrap superuser may still own `public`; make `pg_database_owner` or the migrator own it, then migrate again.

On Cloud SQL, users made through the Admin API or `google_sql_user` become members of `cloudsqlsuperuser`, so create these roles with `bootstrapRoles()` over SQL instead.

### How tenant tables are protected

- `tenantTable()` attaches `tenant_isolation`: `AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id())`. Drizzle Kit emits it along with `ENABLE ROW LEVEL SECURITY`.
- `tactus_org_id()` is `nullif(current_setting('tactus.org_id', true), '')::uuid`, the tenant `setSessionContext()` sets for the current transaction.
- **Fail closed.** With no tenant set, including on a pooled connection after the transaction that set one has ended, `tactus_org_id()` is `NULL`. Reads return no rows and writes fail the policy check with `42501`. Nothing else raises.
- **Strict FORCE.** Every tenant table has `FORCE ROW LEVEL SECURITY`, so the policy applies to the migrator that owns it too, and to `SECURITY DEFINER` functions it owns. There's no permissive policy for the migrator.
- **Default privileges.** Tables the migrator creates in `public` grant `SELECT, INSERT, UPDATE, DELETE` to `tactus_app`, never `TRUNCATE` (which ignores RLS), `REFERENCES`, or `TRIGGER`. Append-only tables revoke what they don't need.
- Foreign-key and unique checks bypass RLS. They stay inside the org because every tenant key and foreign key leads with `org_id`.
- RLS catches buggy queries, not a malicious app process: compromised app code could set a different `tactus.org_id` itself.

### Adding a tenant table

1. Declare it with `tenantTable()` in [`src/schema`](src/schema).
2. Run `pnpm --filter @tactus/db db:generate`. The migration enables RLS and creates `tenant_isolation`.
3. Run `pnpm --filter @tactus/db db:generate --custom --name <table>_force_rls` and put one line in it:

   ```sql
   ALTER TABLE <table> FORCE ROW LEVEL SECURITY;
   ```

If you forget step 3, CI fails: the harness runs `checkRlsCoverage()` on the migrated template database.

### Backfills

A migration that changes rows sets the tenant for each org (`set_config('tactus.org_id', <org>, true)`) and works one org at a time. `migrate()` applies all pending migrations in one transaction, so a migration that sets a tenant must clear it before it ends (`set_config('tactus.org_id', '', true)`), or the next migration in the same run inherits it.

One that truly needs every org at once may lift FORCE and must restore it in the same migration:

```sql
ALTER TABLE <table> NO FORCE ROW LEVEL SECURITY;
UPDATE <table> SET …;
ALTER TABLE <table> FORCE ROW LEVEL SECURITY;
```

It's all one transaction, so a failure rolls everything back and no other session ever sees the table unforced. If FORCE isn't restored, `checkRlsCoverage()` reports it.

### Checks

Both return one message per problem; an empty array means all is well.

- `checkRolePosture(client, 'app' | 'migrator')` checks the connected `current_user`: that it's the expected role and isn't a superuser, doesn't have `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, or `REPLICATION`, and isn't a member of any role. For `app` it also reports every object the role owns in the current database. The API (with its first DB-backed endpoint) and the deploy smoke test (#44) call it.
- `checkRlsCoverage(client)` checks the connected database's catalog and runs as either role. For every table in `public` with an `org_id` column, it reports RLS that isn't enabled or forced, a missing `tenant_isolation` policy or one that differs from the expected policy, and any other permissive policy. It also reports `TRUNCATE`, `REFERENCES`, `TRIGGER`, or `MAINTAIN` held by `tactus_app` on any table, `CREATE` it holds on any schema or the database, and any object `tactus_app` owns.
