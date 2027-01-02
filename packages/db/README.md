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
| `DATABASE_URL=… pnpm --filter @tactus/db db:grant-operator <personId>` | Makes a person a platform operator (ADR-029); see [People and orgs](#people-and-orgs). Connect as the migrator role. |

In code, `migrate(client, clock)` applies pending migrations through the given `pg` client and rejects if one fails. Applied migrations are recorded in `drizzle.__drizzle_migrations`, so running it again does nothing. For the run it sets the session's `tactus.now` to `clock.now()`, so any row a migration writes is audited at that one instant, and clears it afterward (see [Audit trail](#audit-trail)). `db:migrate` passes the `SystemClock`. The test harness ([`@tactus/test-db`](../test-db)) uses it, with a `FixedClock`, to build its template database.

Review compatibility, lock duration and data integrity for each migration. Don't edit a migration once it's merged; add a new one. [`src/schema.test.ts`](src/schema.test.ts) fails when the schema has changes that no migration covers.

## Declaring tables

Export every table from [`src/schema/index.ts`](src/schema/index.ts), declared with one of two helpers:

- `tenantTable(name, columns, extraConfig?)` declares a table scoped to one org. It adds `org_id` and `id`, makes `(org_id, id)` the primary key, and attaches the `tenant_isolation` row-level security policy. Its migration also needs FORCE and the audit triggers; see [Adding a table](#adding-a-table).
- `globalTable(name, columns, extraConfig?)` declares a table outside tenant scope, such as `person`. It adds `id` as the primary key. Global tables get no RLS, but they're audited too.

Wrap every column in `dataClass()` with its ADR-017 class: `directory`, `personal`, or `sensitive`. Nothing has a default; an unclassified column is a type error. The keys the helpers add are `directory`.

In `extraConfig`:

- `tenantForeignKey(t, { columns, foreignTable })` references another tenant table. The constraint is `(org_id, …columns) → (org_id, id)`, so Postgres rejects a reference to another org's row.
- `globalForeignKey({ columns, foreignTable })` references a global table. It doesn't include `org_id`.
- `tenantIndex(t, name).on(…)` and `tenantUniqueIndex(t, name).on(…)` add `org_id` as the first index column.
- `tenantUnique(t, name).on(…)` is a unique constraint with `org_id` first. Use it for the target of a composite foreign key: Drizzle Kit writes foreign keys before indexes, but declares constraints with the table, so a unique index wouldn't exist yet when the foreign key is added.

Each foreign-key helper refuses the other kind of table.

### Same-parent references

To require that a reference stays inside the same parent (the same ensemble, say), give the referenced table a unique constraint on `(org_id, id, parent_id)` and point a 3-column `tenantForeignKey()` at it, with `foreignColumns`. `section` (#31) does this twice: a section's parent, and a section assignment's section, must be in the same ensemble.

```ts
export const section = tenantTable(
  'section',
  {
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    parentSectionId: dataClass('directory', uuid('parent_section_id')),
    // …
  },
  // Annotated, because it refers to `section` itself.
  (t): PgTableExtraConfigValue[] => [
    tenantForeignKey(t, { columns: [t.ensembleId], foreignTable: ensemble }),
    tenantUnique(t, 'section_ensemble_key').on(t.id, t.ensembleId),
    // (org_id, parent_section_id, ensemble_id) → section (org_id, id, ensemble_id)
    tenantForeignKey(t, {
      name: 'section_parent_fkey',
      columns: [t.parentSectionId, t.ensembleId],
      foreignTable: section,
      foreignColumns: [section.id, section.ensembleId],
    }),
  ],
);
```

The foreign key is `MATCH SIMPLE`, so a NULL `parent_section_id` isn't checked. The child's own `ensemble_id` must be `NOT NULL` for the check to bite. #33's production section overrides reuse `section_ensemble_key` the same way.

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
- **No coercion.** Decoding throws on `infinity` and `-infinity` and on anything that isn't Postgres's canonical ISO output (the default `DateStyle`). Errors don't include the value: decoding throws a `RangeError` named `DecodeError` with the literal message `a Postgres value could not be decoded`, and its `fn` and `expected` properties name the decoder and what it accepts.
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

When a change affects `sensitiveColumns(schema)`, run `pnpm generate:sensitive-keys` at the repository root and commit any changes to the [browser policy’s key list](../../apps/web/README.md#error-reporting).

## Row-level security

Row-level security (RLS) is the second line of defense against cross-tenant access, behind app-level checks and the cross-tenant API tests ([ADR-021](../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise), invariant 38).

### Roles

| Role              | Attributes                                                                  | Owns                                                             | Member of |
| ----------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------- |
| `tactus_migrator` | `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`       | The database (so `public`) and everything the migrations create | nothing   |
| `tactus_app`      | `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`       | nothing                                                          | nothing   |
| `tactus_worker`   | `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`       | nothing                                                          | nothing   |

`tactus_worker` (#156) is graphile-worker's login in the [worker](../../apps/api/README.md#the-worker). Its privileges, from migration `0061_worker_role`, are all in `graphile_worker`: `USAGE` on the schema; `SELECT, INSERT, UPDATE, DELETE` on its tables, except that it may only read `migrations`; `USAGE, SELECT` on its sequences; `EXECUTE` on its functions; the same by default on what graphile-worker adds later; and a `tactus_worker` policy on each table graphile-worker turns row level security on for. It can't read or write a tenant row, or migrate the queue's schema. `checkRolePosture(client, 'worker')` applies the app role's rules, and reports `CREATE` on the database.

Roles are cluster-wide, so migrations can't create them. The order is:

1. `bootstrapRoles(admin, { app, migrator, worker })`, as an admin (a superuser locally, `cloudsqlsuperuser` on Cloud SQL). It creates each role if it's missing; otherwise it corrects whichever attributes differ and resets the password. It's idempotent. Passwords must be non-empty printable ASCII. It computes each password's SCRAM-SHA-256 verifier itself and sends only that, so the cleartext never reaches Postgres or its logs, even when a statement fails. Role DDL can't take bound parameters, so the name and verifier go through `pg`'s `escapeIdentifier` and `escapeLiteral`. Its errors never include a password. It doesn't create databases. It takes `tactus_worker` out of any role it was made a member of; it changes no other memberships.
2. Create the database `OWNER tactus_migrator`.
3. `migrate()` as the migrator. Migration `0001_rls_framework` defines `tactus_org_id()` and the default privileges, and revokes `CREATE` on `public` from `PUBLIC`. A revoke by a non-owner only warns, so the migration fails if `tactus_app` can still create in `public`. That happens in a database upgraded from before PG15, where the bootstrap superuser may still own `public`; make `pg_database_owner` or the migrator own it, then migrate again.

On Cloud SQL, users made through the Admin API or `google_sql_user` become members of `cloudsqlsuperuser`, so create these roles with `bootstrapRoles()` over SQL instead.

#### Database bootstrap (#49)

`bootstrapDatabase(admin, { database, passwords: { app, migrator, worker } })` performs steps 1 and 2 on a dedicated admin connection outside a transaction. It rejects names outside `^[a-z_][a-z0-9_]{0,62}$` with `RangeError('invalid database name')` before issuing SQL. Every run calls `bootstrapRoles()`. When the database is missing, bootstrap creates it with owner `tactus_migrator` and returns `{ createdDatabase: true }`. For an existing database, bootstrap repairs ownership in place if needed and returns `{ createdDatabase: false }`. Run `migrate()` separately as the migrator afterward.

On Postgres 16 and later, assigning ownership requires permission to `SET ROLE` to the new owner. A restricted admin needs `LOGIN`, `CREATEROLE`, `CREATEDB` and `ADMIN OPTION` on existing Tactus roles. For ownership repair it also needs the rights of the current owner. When the admin lacks `SET` and ownership needs work, bootstrap selects a direct or inherited source of `ADMIN OPTION` and records its existing grant to the admin. If it cannot identify a grantor, it fails before granting. It grants `tactus_migrator` to the admin with `SET TRUE, INHERIT FALSE`, then uses the same explicit grantor in a `finally` block to remove the new grant or restore prior options, even on a database error. The migrator's own memberships stay unchanged. Run one bootstrap at a time. If the admin connection breaks during the operation, inspect its grants before retrying.

From the built workspace root, run `node apps/api/dist/bin/db-bootstrap.js`. In the image, pass `apps/api/dist/bin/db-bootstrap.js` to the Node entrypoint in `/app`. Supply four connection URLs through the environment.

| Variable | Connection |
| --- | --- |
| `DATABASE_URL` | Admin on an existing database, usually `postgres`. A different host and port are allowed if they reach the same cluster. |
| `TACTUS_APP_DATABASE_URL` | `tactus_app` on the target database |
| `TACTUS_MIGRATOR_DATABASE_URL` | `tactus_migrator` on the target database |
| `TACTUS_WORKER_DATABASE_URL` | `tactus_worker` on the target database |

Use `postgres://` or `postgresql://` with a host. The three role URLs must agree on host, port (default `5432`) and database. Put the exact role user and its non-empty printable ASCII password in the authority and the database in the path. Percent-encode reserved characters. The program decodes credentials and database names before bootstrap. Omit fragments and raw whitespace. Transport parameters such as `sslmode` are allowed. Query overrides (`user`, `password`, `host`, `port`, `database`, `dbname`, `connectionString`, `options`) are rejected.

[`runDbBootstrap({ env, logger, connect })`](../../apps/api/src/bin/db-bootstrap.ts) validates the inputs before connecting, bootstraps as admin, then connects as each role for `checkRolePosture()`. It closes each client and returns the CLI exit code. Success logs the database name and creation flag and returns 0. Invalid configuration, connection, provisioning or posture failures return 1. Validation logs name the variable and rule. Driver messages are omitted. The program redacts URL-bearing posture details and fields containing configured passwords, including an overlapping database name.

Tests use synthetic credentials and a restricted admin in the disposable Postgres harness. To exercise the compiled CLI there, run `pnpm --filter '@tactus/api...' build` followed by `TACTUS_TEST_COMPILED_CLI=1 pnpm --filter @tactus/api exec vitest run src/bin/db-bootstrap.test.ts`. Without that test flag the CLI test runs the source entrypoint. The operator still needs to verify Cloud SQL and Neon privileges and endpoint routing separately.

### How tenant tables are protected

- `tenantTable()` attaches `tenant_isolation`: `AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id())`. Drizzle Kit emits it along with `ENABLE ROW LEVEL SECURITY`.
- `tactus_org_id()` is `nullif(current_setting('tactus.org_id', true), '')::uuid`, the tenant `setSessionContext()` sets for the current transaction.
- **Fail closed.** With no tenant set, including on a pooled connection after the transaction that set one has ended, `tactus_org_id()` is `NULL`. Reads return no rows and writes fail the policy check with `42501`. Nothing else raises.
- **Strict FORCE.** Every tenant table has `FORCE ROW LEVEL SECURITY`, so the policy applies to the migrator that owns it too, and to `SECURITY DEFINER` functions it owns. There's no permissive policy for the migrator.
- **Default privileges.** Tables the migrator creates in `public` grant `SELECT, INSERT, UPDATE, DELETE` to `tactus_app`, never `TRUNCATE` (which ignores RLS), `REFERENCES`, or `TRIGGER`. Append-only tables revoke what they don't need, as the [audit tables](#audit-trail) do.
- Foreign-key and unique checks bypass RLS. They stay inside the org because every tenant key and foreign key leads with `org_id`.
- RLS catches buggy queries, not a malicious app process: compromised app code could set a different `tactus.org_id` itself.

### Adding a table

1. Declare it with `tenantTable()` or `globalTable()` in [`src/schema`](src/schema). For each tenant table, add its `WIPE_POLICY` entry in [src/purge.ts](src/purge.ts).
2. Run `pnpm --filter @tactus/db db:generate`. For a tenant table, the migration enables RLS and creates `tenant_isolation`.
3. Run `pnpm --filter @tactus/db db:generate --custom --name <table>_rls_audit` for a tenant table, or `--name <table>_audit` for a global one (2026-11, #27; this replaces #21's `<table>_force_rls`). Put the audit triggers in it, and for a tenant table, FORCE:

   ```sql
   CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON <table>
     FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
   --> statement-breakpoint
   CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON <table>
     FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
   --> statement-breakpoint
   ALTER TABLE <table> FORCE ROW LEVEL SECURITY; -- tenant tables only
   ```

If you forget step 3, CI fails: the harness runs `checkRlsCoverage()` and `checkAuditCoverage()` on the migrated template database.

A time-ranged fact table (one with `valid_during`) also needs the fact recipe in the same custom migration; see [Time-ranged facts](#time-ranged-facts).

### Backfills

A migration that changes rows sets the tenant for each org (`set_config('tactus.org_id', <org>, true)`) and works one org at a time. `migrate()` applies all pending migrations in one transaction, so a migration that sets a tenant must clear it before it ends (`set_config('tactus.org_id', '', true)`), or the next migration in the same run inherits it. Transaction-local settings, the audit's `xact_id`, and its `xact_seq` counter all carry from one migration to the next within a run.

Its writes are audited like any other (2026-11, #27). `migrate()` supplies `tactus.now` from its clock, so don't set `tactus.now` in a migration: setting it would leak into later migrations, and clearing it with `''` would hide `migrate()`'s value and make their writes fail. Migrator writes need no actor; they're recorded with a NULL actor and `db_role = 'tactus_migrator'`. A SQL backfill run outside `migrate()` sets `tactus.now` itself, in the canonical form `encodeInstant()` writes (`YYYY-MM-DD HH:MM:SS.ffffff+00`), and clears it after.

One that truly needs every org at once may lift FORCE and must restore it in the same migration. The audit trigger's inserts into `audit_log` are forced too, so lift FORCE on `audit_log` as well, or the first audit row for an org other than the current tenant fails with `42501`:

```sql
ALTER TABLE <table> NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
UPDATE <table> SET …;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
ALTER TABLE <table> FORCE ROW LEVEL SECURITY;
```

It's all one transaction, so a failure rolls everything back and no other session ever sees either table unforced. While it's lifted, the trigger can write audit rows for any org; each row still gets the org of the row it records. If FORCE isn't restored on either table, `checkRlsCoverage()` reports it.

### Checks

All five return one message per problem; an empty array means all is well.

- `checkRolePosture(client, 'app' | 'migrator')` checks the connected `current_user`: that it's the expected role and isn't a superuser, doesn't have `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, or `REPLICATION`, and isn't a member of any role. For `app` it also reports every object the role owns in the current database. The API (with its first DB-backed endpoint) and the deploy smoke test (#44) call it.
- `checkRlsCoverage(client)` checks the connected database's catalog and runs as either role. For every table in `public` with an `org_id` column, it reports RLS that isn't enabled or forced, a missing `tenant_isolation` policy or one that differs from the expected policy, and any other permissive policy. It also reports `TRUNCATE`, `REFERENCES`, `TRIGGER`, or `MAINTAIN` held by `tactus_app` on any table, `CREATE` it holds on any schema or the database, and any object `tactus_app` owns.
- `checkAuditCoverage(client)` checks the audit trail; see [Audit trail](#audit-trail).
- `checkCommandLayer(client)` checks the command layer's catalog; see [Domain events](#domain-events).
- `checkTimeRangeCoverage(client)` checks every time-ranged fact table; see [Time-ranged facts](#time-ranged-facts).

## Wiping an org's data

A command that orchestrates a re-import opts into `wipeIsolation: true` and calls `wipeOrgData(tx, orgId, { keepRows })` from `@tactus/commands`, then emits its event in the same transaction. Calling the operation after emitting an event for this tenant is a command misuse, since purging that event would leave its post-handler hooks queued. The operation verifies the current tenant and calls `requireEvaluation()`, holding the org row `FOR SHARE` through commit. The command begins at `REPEATABLE READ`. This keeps the state and history deletes on one snapshot, so rows inserted concurrently keep their events and audit records. Concurrent changes may raise a serialization failure. Retry the whole command in a new transaction after rechecking its prerequisites. Keep the linked admins and their required references by supplying their IDs under the SQL table names in `keepRows`. The caller must select those IDs.

Every new tenant table needs an entry in [WIPE_POLICY](src/purge.ts). Use `'purge'` for rows to delete and `'keep'` for rows and history to preserve. The import profile, sources, decisions and runs survive, along with policy bindings. The form `{ keep: true, clear: ['help_position_id', 'leave_attendance_value_id'] }` clears nullable references in org settings before deleting parents. The schema check rejects missing policies, uncleared references, non-null clear columns and cycles between purge tables.

The app role locks retained rows with cascading references and rejects a wipe that would delete them. It deletes children before parents under forced RLS. A retained row with an ordinary reference to a deleted parent fails with `23503`. Any error rolls back the whole transaction. A row kept by ID in a purge table retains its state only. History retention follows the table's policy.

Only the history step needs owner privileges. The app can execute `tactus_purge_org_history(uuid, text[])` directly, so the function independently checks the tenant and locks the evaluation org. It deletes domain events first, then audit history for tables outside the keep list, including the audit of its own event deletion. The guard allows only a migrator row delete on `audit_log` matching both the tenant and the transaction-local `tactus.purge_org` marker, which the function clears before returning. A migrator login can also set the marker directly. This role already owns the tables and can disable triggers. Keep migrator credentials out of the app.

For [wipe and re-import](../import/README.md#wipe-and-re-import) (#52), the commit job retains one original event. The function identifies the tenant’s single active, committing wipe replay with no `wiped_at`. It verifies that exactly one `import.run_started` matches and that the run and event were inserted in the same transaction. A failed check rolls back the wipe. The function accepts no event IDs from the caller. All other prior events and all `domain_event` audit rows are purged under the normal wipe policy. The retained `import_run` audit still identifies the starting transaction.

## Audit trail

Every insert, update, and delete of a row in `public` writes one append-only audit row in the same transaction ([ADR-022](../../docs/technical-design.md#adr-022-time-axis-and-change-history-accepted-2026-10-10), invariants 39 and 40; #27). Triggers catch every write, whatever code path made it.

### Tables

Both are declared in [`src/schema/audit.ts`](src/schema/audit.ts) and have the same columns. `AUDIT_TABLES` names them.

- `audit_log` is a tenant table and gets writes to tenant tables, under the written row's `org_id`. It has `tenant_isolation` and forced RLS like any other, so the app reads only the current org's history.
- `global_audit_log` is a global table and gets writes to global tables. The app can't read or write it at all.

| Column            | Type                                    | Class       | What it holds                                                                                       |
| ----------------- | --------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `id`              | `uuid`                                  | `directory` | A UUIDv7 from `tactus_uuidv7(tactus.now)`                                                           |
| `table_name`      | `text`                                  | `directory` | The audited table                                                                                   |
| `row_id`          | `uuid`                                  | `directory` | The audited row's `id`                                                                              |
| `op`              | `text`                                  | `directory` | `insert`, `update`, or `delete`                                                                     |
| `old_row`         | `jsonb`                                 | `sensitive` | The whole row before (`to_jsonb(OLD)`); NULL on insert                                              |
| `new_row`         | `jsonb`                                 | `sensitive` | The whole row after; NULL on delete                                                                 |
| `changed_columns` | `text[]`                                | `directory` | On update, the columns whose values differ, sorted; NULL otherwise                                  |
| `actor_kind`      | `text`                                  | `directory` | `person`, `service_account`, `credential`, `anonymous`, or `system`; NULL only for migrator writes  |
| `actor_id`        | `uuid`                                  | `directory` | NULL for `anonymous`, `system`, and migrator writes                                                 |
| `actor_purpose`   | `text`                                  | `directory` | A `system` actor's purpose, such as `seed.synthetic` (#114); NULL for every other kind              |
| `request_id`      | `uuid`                                  | `directory` | `tactus.request_id`, or NULL                                                                        |
| `db_role`         | `text`                                  | `directory` | The login role (`session_user`): `tactus_app` or `tactus_migrator`                                  |
| `xact_id`         | `bigint`                                | `directory` | `pg_current_xact_id()`. The domain event (#28) records it too, and they join on it.                 |
| `xact_seq`        | `integer`                               | `directory` | 1, 2, 3, … in write order within the transaction                                                    |
| `recorded_at`     | `timestamptz` (`instant()`)             | `directory` | `tactus.now`                                                                                        |

The rules:

- **Values of every class.** Audit rows hold whole rows, `sensitive` values included, so `old_row` and `new_row` are `sensitive`: the logger redacts them by key, and they never go to logs, Sentry, or notifications. RLS isolates tenants but doesn't decide which history a user may see, so **any feature that reads the audit tables must filter by each column's data class and per-field visibility** before showing a value. That filtering isn't built yet. Every purge path must delete the matching audit rows too: tenant purge, person purge, and purge-after rules such as ADR-017's tour-ID forms.
- **First verification (#142).** [Migration 0089](migrations/0089_first_verification_audit.sql) adds a `BEFORE INSERT` trigger to `global_audit_log`. It applies only to `tactus_app` writes as `anonymous` that change only `person.email_verified` from false to true. In both images, a non-null `login_email` becomes `login:<audit ID>` and a non-null `email` becomes `contact:<audit ID>`. The trigger preserves nulls, all other columns, event metadata, existing history and the live person record. `checkAuditCoverage()` checks the trigger.
- **No-op updates** (`to_jsonb(OLD) = to_jsonb(NEW)`) write nothing.
- **Time comes from the app's `Clock`.** `recorded_at` and the ID's 48-bit timestamp come from `tactus.now`, never the database clock, so one transaction has one instant and time travel works. `tactus_uuidv7()` matches `uuidv7()`: 48 bits of milliseconds, then 74 random bits from `gen_random_uuid()`, with no counter.
- **Source is a link, not a column.** The domain event (#28) carries the semantic source (`rsvp`, `form`, `admin`, `automation`); join it to audit rows on `xact_id`. Every migration in one `migrate()` run shares one `xact_id`.

### What a write needs (fail closed)

`setSessionContext(client, { orgId, actor, requestId?, now })` sets everything in one bound `set_config(…, true)` call. `now` is a required `Temporal.Instant`, written with `encodeInstant()`, so truncated to microseconds. The trigger checks the settings before it does anything else and raises `P0001` with a message that starts `tactus_audit:` and names the setting at fault. Its messages never include column values. A write fails, and neither the row nor an audit row is written, when:

- `tactus.now` is unset or `''`, or isn't in `encodeInstant()`'s canonical UTC form within UUIDv7's range (1970 to 10889). Plain casts would accept `now`, `today`, `epoch`, and `infinity`; the first reads the database clock.
- The login role isn't `tactus_migrator` and `tactus.actor_kind` is unset. Migrator writes, such as backfills, may have no actor, but still need `tactus.now`.
- The actor kind isn't one of the five, the actor ID is missing or not a UUID for `person`, `service_account`, or `credential`, or an actor ID is set without a kind.
- The actor is `anonymous` (a public, unauthenticated request, such as a form submission) and has an actor ID, or has no request ID.
- The actor is `system` (#114) and has an actor ID, has no request ID, or has no `tactus.actor_purpose` or one that isn't dot-separated lower snake case of at most 64 characters (`SYSTEM_PURPOSE_PATTERN`).
- `tactus.actor_purpose` is set and the actor isn't `system`, including when no actor is set.
- `tactus.request_id` is set but isn't a UUID. The API's request IDs are lowercase UUIDv7s.

### Append-only

Both privileges and triggers enforce it, so either one alone is enough:

- `tactus_app` has only `SELECT` on `audit_log`, and nothing on `global_audit_log`. Audit rows come only from the trigger.
- `tactus_audit()` is `SECURITY DEFINER`, owned by `tactus_migrator`, with `search_path = ''` and every name schema-qualified. `EXECUTE` is revoked from `PUBLIC`; firing a trigger doesn't check it.
- The migrator revoked its own `UPDATE` and `TRUNCATE` on both audit tables and `DELETE` on `global_audit_log`. Its `DELETE` on `audit_log` is subject to the wipe guard above. If it grants them back, the `audit_immutable` (row) and `audit_immutable_truncate` (statement) triggers still raise `P0001`.
- `TRUNCATE` skips row triggers, so every audited table's `audit_no_truncate` trigger blocks it. The app never has `TRUNCATE` anyway.
- `tactus_app` owns nothing, so it can't disable or drop the triggers.
- **Limit:** like RLS, this guards against buggy code, not a compromised app, which could set a false actor, request ID, or `tactus.now`. The trail is complete and append-only, not authenticated.

The remaining purge paths, history reads, and per-table exemptions are later tasks.

### `checkAuditCoverage()`

`checkAuditCoverage(client)` checks the connected database's catalog and runs as either role. It returns one message per problem, and the harness runs it on the migrated template. It reports:

- A table in `public` (ordinary or partitioned), other than the audit tables, without an enabled `audit` trigger that is exactly `AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW EXECUTE FUNCTION public.tactus_audit()`, with no arguments, `WHEN` clause, or `UPDATE OF` columns.
- Such a table without an enabled `audit_no_truncate` trigger.
- An audit table missing either enabled guard.
- Any privilege `tactus_app` holds on the audit tables beyond `SELECT` on `audit_log`, including column privileges, and any deviation from the migrator grants above. The purge function must run as the migrator with an empty search path and execution restricted to its owner and the app.
- A `tactus_audit()` that isn't `SECURITY DEFINER`, isn't owned by `tactus_migrator`, doesn't pin `search_path` to `''`, or is executable by `PUBLIC` or `tactus_app`.

## Domain events

`domain_event` ([`src/schema/domain-event.ts`](src/schema/domain-event.ts)) is the domain event log ([ADR-022](../../docs/technical-design.md#adr-022-time-axis-and-change-history-accepted-2026-10-10), #28). Only `tx.emit()` in [`@tactus/commands`](../commands) writes it.

- **One row per event.** It records the type, the payload (the event minus `type`), the source (`EVENT_SOURCES` from `@tactus/domain`), the command's type, `seq` (1, 2, 3, … within one command, across orgs), the actor, the request ID, `xact_id`, and `occurred_at`, the command's instant. Every column is `directory`: the payload rule keeps other classes out.
- **It joins to the audit trail.** `xact_id` is `pg_current_xact_id()`, computed in the insert, so it equals the `audit_log.xact_id` of every write in the same command. `occurred_at` equals their `recorded_at`.
- **It's a tenant table**, with `tenant_isolation`, FORCE, and the audit triggers (migration `0005_domain_event_rls_audit`).
- **Append-only for the app.** The same migration revokes `UPDATE` and `DELETE` from `tactus_app`. Purges run as the migrator.
- **Value lists.** The `source` and `actor_kind` checks are in migrations (`0006_command_layer`; `0009_system_actor` widened `actor_kind` with `system`), not the Drizzle schema, because Drizzle Kit leaves bound parameters in a CHECK and the list must come from code. To widen a list, change `EVENT_SOURCES` or `ACTOR_KINDS` and add a migration that replaces the constraint; `checkCommandLayer()` reports any drift. The audit tables' `actor_kind` checks are literals in `src/schema/audit.ts`, checked against `ACTOR_KINDS` the same way.
- **The actor's purpose.** `actor_purpose` holds a `system` actor's purpose (#114). `domain_event_actor_purpose_check`, like the audit tables' `*_actor_purpose_check`, requires it exactly when `actor_kind` is `system`.

### `tactus_now()`

`public.tactus_now()` returns the transaction's `tactus.now` as a `timestamptz`. It accepts exactly the canonical form `tactus_audit()` accepts and raises `P0001` (`tactus_now: tactus.now is not set` or `… is malformed`) otherwise, so it never reads the database clock. It's `STABLE`, pins `search_path` to `''`, and isn't executable by `PUBLIC`: only `SECURITY DEFINER` functions the migrator owns call it (#30's link trigger and #114's job enqueueing).

### `setSessionContext()` with no tenant

A platform command passes `orgId: null`, which sets `tactus.org_id` to `''`. `tactus_org_id()` is then `NULL`, so tenant reads return no rows and tenant writes fail with `42501`. Global writes still work and are audited in `global_audit_log`.

### `checkCommandLayer()`

It runs as either role, and the harness runs it on the migrated template alongside `checkRlsCoverage()` and `checkAuditCoverage()`. It's a list of named checks (`COMMAND_LAYER_CHECKS`), so later tasks can append theirs. It reports:

- Any privilege `tactus_app` holds on `domain_event` beyond `SELECT` and `INSERT`, including column privileges.
- A `tactus_now()` that's missing, isn't `STABLE`, doesn't pin `search_path` to `''`, or is executable by `PUBLIC`.
- A `domain_event_source_check` that's missing or doesn't allow exactly `EVENT_SOURCES`, or an `actor_kind` check on `domain_event`, `audit_log`, or `global_audit_log` that's missing or doesn't allow exactly `ACTOR_KINDS`.
- Any of those three tables without its `<table>_actor_purpose_check` (#114).
- A `tactus_enqueue_job()` that's missing, isn't `SECURITY DEFINER`, isn't owned by `tactus_migrator`, doesn't pin `search_path` to `''`, or is executable by `PUBLIC` or any role but `tactus_app` (#114).
- A missing `graphile_worker` schema, one not owned by `tactus_migrator`, or any privilege `tactus_app` holds in it, directly or through `PUBLIC`: `USAGE` or `CREATE` on the schema, or anything on a table, view, sequence, or function in it (#114).
- Anything `tactus_worker` holds in `public` (a table, column, or sequence privilege, `EXECUTE` granted to it or on a `SECURITY DEFINER` function, or a grant on the schema), `CREATE` it holds on the database or any schema, no `USAGE` on `graphile_worker`, or a `graphile_worker` table with row level security and no policy for it (#156).

## Jobs

Jobs run on graphile-worker ([ADR-005](../../docs/technical-design.md#adr-005-jobs-graphile-worker-postgres-backed), #114). This package installs its schema and the one way in; [`@tactus/commands`](../commands/README.md#jobs) has `defineTask()` and `tx.enqueue()`, and runs the jobs (#156).

- **The schema.** `migrate()` brings `graphile_worker` (`WORKER_SCHEMA`) up to date with graphile-worker's own migrations before it applies ours, as the same login, through a single-client pool shim, so a migration can refer to it. graphile-worker runs each of its migrations in a transaction of its own, separately from ours; both are idempotent, so a second run changes nothing. `migrate()` then revokes every routine in the schema from `PUBLIC`, which Postgres grants `EXECUTE` by default. #21's default privileges cover only `public`, so `tactus_app` gets nothing in `graphile_worker`. graphile-worker is imported lazily, only when `migrate()` runs.
- **`public.tactus_enqueue_job(task, payload, run_at, job_key, job_key_mode, queue_name, max_attempts, priority)`** (migration `0010_job_enqueue`) is the app's only door into the queue. graphile-worker's `add_job()` needs its owner's privileges, so the wrapper is `SECURITY DEFINER`, owned by `tactus_migrator`, with `search_path = ''` and every name schema-qualified. `EXECUTE` is revoked from `PUBLIC` and granted to `tactus_app` only. It:
  1. Calls `tactus_now()`, so it raises `P0001` outside a command, where `tactus.now` is unset.
  2. Raises `P0001` (`tactus_enqueue_job: …`, never including values) if the task name isn't dot-separated lower snake case with at least two parts and at most 128 characters, if the payload isn't a JSON object, or if the job-key mode isn't NULL, `replace`, `preserve_run_at`, or `unsafe_dedupe`.
  3. Calls `graphile_worker.add_job()`, with `run_at` defaulting to `tactus_now()` (the app's instant, never the database clock), `max_attempts` to 25, `priority` to 0, and the job-key mode to `replace`.
- **Reading jobs.** Only the migrator can. graphile-worker's `jobs` view leaves out the payload; it's in `_private_jobs`.
- **No values in jobs.** graphile-worker's tables have no RLS or audit trail, so job payloads follow the event payload rule, checked when each task is defined.

## Time-ranged facts

A relationship an audience expression can reference, such as a person's section, role, group, position, or roster state, is a time-ranged fact ([ADR-022](../../docs/technical-design.md#adr-022-time-axis-and-change-history-accepted-2026-10-10), #29). An edit closes the old fact and opens a new one; nothing is overwritten.

### Declaring one

A `tenantTable()` with its key columns (all `NOT NULL`; a nullable scope can be folded into a `NOT NULL` generated column, as `role_assignment.scope_key` does, #35) and:

```ts
validDuring: dataClass('directory', instantRange('valid_during').notNull()),
```

`checkSchema()` rejects a `valid_during` column that isn't a `NOT NULL`, `directory` `instantRange()` on a tenant table. Migration `0007_time_ranged_facts` installs `btree_gist` and `tactus_fact_guard()`.

### The recipe

Add these to the table's custom migration (`<table>_rls_audit`, or one of its own):

```sql
ALTER TABLE <table> ADD CONSTRAINT <table>_valid_during_check CHECK (
  NOT isempty(valid_during) AND NOT lower_inf(valid_during)
  AND lower_inc(valid_during) AND NOT upper_inc(valid_during));
--> statement-breakpoint
ALTER TABLE <table> ADD CONSTRAINT <table>_no_overlap
  EXCLUDE USING gist (org_id WITH =, <key column> WITH =, …, valid_during WITH &&);
--> statement-breakpoint
CREATE TRIGGER fact_guard BEFORE UPDATE ON <table>
  FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard();
```

- **The check** allows only `[from, to)` and `[from,)` with a finite start.
- **The exclusion constraint** keeps ranges for one key from overlapping (invariant 3). Its GiST index also serves as-of lookups; don't add another. Key columns must be `NOT NULL`, since `NULL`s never compare equal.
- **The guard** (invariant 42) lets an update only close an open range, `[from,)` to `[from, to)`. Changing any other column, the start, or a closed range raises `P0001` with a `tactus_fact:` message. Stored generated columns are left out of the comparison (`0038_taxonomy_constraints`, #35): Postgres hasn't computed them in a `BEFORE` trigger's `NEW`, and they're derived from columns the guard still compares. `DELETE` is allowed: it's how a mistake is corrected, and the audit trail keeps the row. The guard binds the migrator too.
- **Hatch for data migrations:** a migration that must rewrite facts may `ALTER TABLE <table> DISABLE TRIGGER fact_guard`, and must re-enable it in the same migration. `migrate()` is one transaction, so no other session sees it disabled, and `checkTimeRangeCoverage()` reports it if it's left disabled.

### Helpers

All take any Drizzle executor (`DbExecutor`: a database, a transaction, or a command's `tx`), never read a clock, and never generate IDs. Values are bound with explicit casts; there's no `sql.raw()`. Instants are truncated to microseconds, so a fact closed at `at` and the next one opened at `at` are adjacent.

- `activeAt(column, at)` is `column @> $at::timestamptz`: the fact holds at `at`. `at` may be an SQL expression, such as an outer query's column.
- `overlaps(column, range)` is `column && $range::tstzrange`: the fact holds at some point in `range`.
- `openFact(db, table, row)` inserts a fact with an explicit range, such as an imported season's assignment.
- A `key` is `orgId` plus key columns by property name; a `null` value matches `IS NULL` (#35).
- `closeFact(db, table, { key, at })` locks the key's facts (`FOR UPDATE`) and ends its open fact at `at`: `[from, at)` if it started before `at`, or deleted if it starts at or after `at`, since it never took effect. Closed facts are untouched.
- `replaceFact(db, table, { key, at, id, values })` makes `values` the key's fact from `at` onward. If the open fact started before `at` and already has `values`, it changes nothing (`changed: false`). Otherwise it closes the open fact, deletes the key's facts that start at or after `at` (a splice: "from now on" overrides a move scheduled for later), and inserts `[at,)`. A closed fact that contains `at` can't be shortened, so the insert then fails with `23P01`; fixing past history is a correction (delete and re-insert). It deletes only the facts it locked, so of two concurrent calls for one key, one succeeds and the other fails with `23P01`.
- `isFactOverlap(error)` is true for a `23P01` on a `<table>_no_overlap` constraint, whether from `pg` or wrapped by Drizzle. The helpers don't wrap errors; `runCommand()` maps `23P01` to `CommandRejected('fact_overlap')`. `season_no_overlap` (#31) matches the name too, though `season` isn't a fact table; the season commands report it as `season_overlap` themselves.

### `checkTimeRangeCoverage()`

It runs as either role, and the harness runs it on the migrated template alongside the other checks. For every table in `public` with a `valid_during` column, it reports:

- A column that isn't `tstzrange NOT NULL`.
- A `<table>_valid_during_check` that's missing, not validated, or not exactly the recipe's (`VALID_DURING_CHECK`).
- A `<table>_no_overlap` that's missing, isn't an exclusion constraint `USING gist`, is partial (has a `WHERE` clause), doesn't begin with `org_id WITH =` and end with `valid_during WITH &&`, or has a key element that isn't a `NOT NULL` column `WITH =`.
- A `fact_guard` that's missing, disabled, or isn't exactly `BEFORE UPDATE FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard()`.

It also reports a missing `btree_gist`, and a `tactus_fact_guard()` that's `SECURITY DEFINER`, doesn't pin `search_path`, or is executable by `PUBLIC` or `tactus_app`.

To prove invariants 3 and 42 for a new fact table, call `describeNoOverlap()` from [`@tactus/test-db`](../test-db).

## Evaluation mail

The tenant tables `mail_allowlist_entry` and `captured_mail` have forced RLS and audit triggers. The allowlist has a unique normalized address per org. A capture stores one message and its distinct blocked recipients. A non-null idempotency key is unique per org. Wipes preserve the allowlist and purge the outbox and its history.

## People and orgs

The global `rate_limit_bucket` table holds a unique personal key (policy name plus HMAC), a `numeric(12,4)` token balance and a wall-clock `updated_at`. Its audit triggers record the pseudonymous key. The limiter never sends an email or IP address to Postgres.

`person.login_email` is a nullable, unique login address. `person.email` is shared contact data. The [global authentication tables](src/schema/auth.ts) hold discoverable passkeys for individual people (`auth_passkey`), provider links (`auth_account`), active tokens (`auth_session`) and expiring proof records (`auth_verification`). Each table has a global audit trigger. See [the authentication model](../../docs/domain-model.md#1-people-and-orgs) for the write limits.

The people-and-orgs core ([domain model §1](../../docs/domain-model.md#1-people-and-orgs), #30) is declared in [`src/schema/people.ts`](src/schema/people.ts). Its value lists and Zod contracts (`ORG_STATUSES`, `HOME_REGIONS`, `ABSENCE_ROUNDING`, `SHARED_PROFILE_FIELDS`, `OrgSlug`, `IanaTimeZone`, `LocaleTag`, `PostalAddress`, `ProfileFields`, `ProfileFieldsPatch`) are in `@tactus/domain`; the commands that write them are in [`@tactus/commands`](../commands/README.md#people-and-orgs).

### Tables

| Table               | Kind   | What it holds                                                                                                                                                                                                                                  |
| ------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person`            | global | The login identity's profile: name parts, pronouns, bio (`directory`); one profile email, phone, address (`PostalAddress` JSON), birthday, time zone, locale, and `hide_declined_events` (`personal`). #71 adds the login columns.           |
| `org`               | global | The tenant root, whose `id` every tenant row's `org_id` names: `slug` (unique, `org_slug_key`; no command changes it), `name`, `home_region`, `time_zone`, `locale`, `status`, and `went_live_at` (#58: NULL until live, set once). Platform metadata, routing, and lifecycle only.             |
| `org_settings`      | tenant | Org-controlled behavior, one row per org: `CHECK (id = org_id)` plus the `(org_id, id)` key. RSVP partial and virtual, leave approval, absence rounding, `help_position_id` (#35: where members' "Get help" goes; `(org_id, help_position_id) → position`), and `leave_attendance_value_id` (#117; see [Leave](#leave)).                                     |
| `org_person`        | tenant | The org's record of a person: a nullable `person_id`, the org's copy of the shared fields, `shared_fields`, `overridden_fields`, and `custom` (its custom-field values, #116; see [Custom fields](#custom-fields)). At most one per `(org, person)`: the partial unique index `org_person_person_key` (invariant 44). |
| `person_org_link`   | global | A mirror of every linked OrgPerson: `person_id`, `linked_org_id` (global tables can't have `org_id`), and `org_person_id`, unique on `(person_id, linked_org_id)`.                                                                          |
| `platform_operator` | global | Who may act as the platform operator (ADR-029): `person_id` (unique) and `granted_at`.                                                                                                                                                        |

- **Check constraints.** `org.status`, `org.home_region`, and `org_settings.absence_rounding` must be in their lists, and `shared_fields` and `overridden_fields` must be subsets of `SHARED_PROFILE_FIELDS`. Drizzle Kit can't inline bound values into a CHECK, so the lists are literals in the schema; [`packages/test-db/src/people.test.ts`](../test-db/src/people.test.ts) compares each constraint's text with the list from `@tactus/domain`. Widen a list in both places, with a migration that replaces the constraint. `org_went_live_check` (#58) keeps `status = 'live'` and `went_live_at` in agreement, and the `org_status_guard` trigger makes the lifecycle one-way for every role.
- **`person_id` doesn't cascade** (`ON DELETE NO ACTION`). A cascade would write other orgs' `org_person` and `audit_log` rows without those orgs as the tenant, which strict FORCE refuses anyway. Deleting a person who still has an OrgPerson fails with `23503`; account deletion (#115) unlinks org by org, in `forOrg()`.
- **Audit and RLS.** Each table has its audit recipe (`org_audit`, `person_audit`, `person_org_link_audit`, `platform_operator_audit`, and, with FORCE, `org_settings_rls_audit` and `org_person_rls_audit`).

### The link mirror

Strict FORCE hides other tenants' `org_person` rows, even from a person looking for their own orgs. `person_org_link` (C8) answers that question without crossing RLS:

- Only `public.tactus_person_org_link_sync()` writes it, from the `person_org_link_sync` trigger, `AFTER INSERT OR UPDATE OF person_id OR DELETE ON org_person FOR EACH ROW` (migration `0018_people_links`). A new `person_id` adds a link, a changed one replaces it (a delete and an insert), and NULL or a deleted OrgPerson removes it. New IDs come from `tactus_uuidv7(tactus_now())`.
- The function is `SECURITY DEFINER`, owned by `tactus_migrator`, with `search_path = ''`, every name schema-qualified, and `EXECUTE` revoked from `PUBLIC`. Its writes are audited in `global_audit_log` with the writer's actor and `db_role`.
- `tactus_app` has only `SELECT` on it, so the mirror can't be forged.
- **It reveals which orgs a person belongs to.** The app role can read every row, so no endpoint may return another person's links.

### The operator table

`platform_operator` (C9) backs the platform-operator check in `operatorOr` and the remaining account and org creation or linking checks (`operatorOnly`, C12). `tactus_app` has only `SELECT` on it, so the app can't make anyone an operator. `grantPlatformOperator(migrator, clock, personId)` inserts the row in one transaction with `tactus.now` from `clock`, and does nothing if it exists; `pnpm --filter @tactus/db db:grant-operator <personId>` ([`src/bin/grant-operator.ts`](src/bin/grant-operator.ts)) runs it as the migrator with the `SystemClock`, like `db:migrate`. It's for the deploy pipeline or break-glass use, never the app. Like RLS, this stops bugs, not a compromised app process, which could set any actor.

### Read helpers

In [`src/people.ts`](src/people.ts). Each takes any Drizzle executor (`DbExecutor`) and binds every value.

- `getOrg(db)` returns the current tenant's org (`tactus_org_id()`): `{ id, slug, name, status, homeRegion, timeZone, locale }`. With no tenant set, or no such org, it throws `NoCurrentOrgError` rather than return another org's row.
- `getOrgLifecycle(db, { lock? })` returns the current tenant's `{ status, wentLiveAt }` (#58). `lock: 'share'` reads the org row `FOR SHARE`, so a concurrent `org.go_live` (`FOR UPDATE`) waits until the caller's transaction ends; it throws `NoCurrentOrgError` with no tenant set. `requireEvaluation()` in `@tactus/commands` wraps it.
- `getOrgSettings(db)` returns the current tenant's settings, and throws `NoCurrentOrgError` the same way.
- `findOrgBySlug(db, slug)` is for routing (#72): `{ id, slug, name, status }` or `null`. It needs no tenant. The API addresses orgs by ID; slugs are for web URLs only.
- `orgsOfPerson(db, personId)` lists a person's `{ orgId, orgPersonId }` from `person_org_link`, in org ID order, with no tenant needed. For #144's `listMyOrgs` and #115.
- `actorOrgPersonId(db, { actor })` is the actor's own OrgPerson in the current tenant, or `null` for an unlinked person and any actor that isn't a person.
- `isPlatformOperator(db, actor)` is true for a person with a `platform_operator` row.

### Policy bindings (#154)

`policy_binding` is an audited, forced-RLS tenant table with `directory` policy
and audience columns. Its unique `(org_id, policy)` index permits one binding
per Phase 0 policy: `login_access`, `directory_listing`, `attendance_tracked`.
The audience is the versioned domain AST. The backfill supplies missing
defaults, preserving existing bindings, and clears the per-org tenant setting.
New orgs and `seedOrgs()` receive the same domain defaults.

`getPolicyAudience(db, policy)` returns the current tenant's parsed binding, or
null if absent, in one query. No tenant/org throws `NoCurrentOrgError`; malformed
stored JSON throws a fixed-message `TypeError`. Missing login access must fail
closed. `login_access` cannot be removed through commands; live wall-clock
evaluation is #144.

## Structure

Ensembles, sections, section assignments, and seasons ([domain model §2](../../docs/domain-model.md#2-structure-ensembles-sections-seasons), #31) are declared in [`src/schema/structure.ts`](src/schema/structure.ts). Their input contracts, `seasonRange()`, and `dateRangeToInstants()` are in `@tactus/domain`; the commands that write them are in [`@tactus/commands`](../commands/README.md#structure). Every column is `directory`.

### Tables

| Table                | What it holds                                                                                                                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ensemble`           | `name` (unique per org, `ensemble_name_idx`) and `is_default` (default `false`; at most one `true` per org, the partial unique index `ensemble_default_idx`).                                                                                                    |
| `section`            | `ensemble_id`, `name` (unique per ensemble, `section_name_idx`), `abbreviation`, `color` (lower-case `#rrggbb`, `section_color_check`), `sort_order` (among siblings), `parent_section_id` (NULL at the top; not itself, `section_parent_check`), and `retired_at`. |
| `section_assignment` | A time-ranged fact: `org_person_id`, `ensemble_id`, `section_id`, and `valid_during`, keyed by `(org_person_id, ensemble_id)`.                                                                                                                                   |
| `season`             | `name` (unique per org, `season_name_idx`), `starts_on`, and `ends_on`, the last day, inclusive (`season_dates_check`: `ends_on >= starts_on`).                                                                                                                   |

- **Same ensemble.** `section_parent_fkey` and `section_assignment_section_id_ensemble_id_fkey` both reference `section_ensemble_key`, the unique constraint `(org_id, id, ensemble_id)`; see [Same-parent references](#same-parent-references).
- **Migrations.** `0019_structure` is generated. `0020` to `0023` are the `<table>_rls_audit` recipes. `0024_structure_constraints` adds `season_no_overlap` (`EXCLUDE USING gist (org_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&)`, invariant 13), the fact recipe on `section_assignment` (`section_assignment_no_overlap` on `(org_id, org_person_id, ensemble_id, valid_during)`), and the cycle guard.
- **The cycle guard.** `tactus_section_no_cycle()`, from the trigger `section_no_cycle` (`BEFORE INSERT OR UPDATE OF parent_section_id ON section FOR EACH ROW`), locks the ensemble row (`FOR NO KEY UPDATE`), then walks up from the new parent and raises `P0001` (`tactus_section: hierarchy cycle`) if it reaches the section itself. The lock serializes hierarchy changes within an ensemble, so two concurrent re-parentings (A under B, B under A) can't both commit. It's `SECURITY INVOKER`, so it reads only the caller's tenant, with `search_path = ''`, every name schema-qualified, no dynamic SQL, and `EXECUTE` revoked from `PUBLIC`. Self-parenting is left to `section_parent_check` (`23514`).

### SQL builders

In [`src/queries/structure.ts`](src/queries/structure.ts), built with the `sql` template only; values are bound parameters. Both return a parenthesized subquery over the current tenant's rows.

- `sectionSubtree(sectionId, orgId?)` returns `id` for the section and every section under it, retired ones included: `` sql`${t.sectionId} in ${sectionSubtree(id)}` ``. `sectionId` may be a bound ID or an SQL expression such as an outer query's column. It's a recursive CTE with `UNION`, so it ends even on bad data. The optional tenant SQL argument (#38) explicitly filters both the root and recursive table references, in addition to RLS; existing callers that omit it retain their RLS-only behavior.
- `seasonContaining(date)` returns the season (`id`, `starts_on`, `ends_on`) whose inclusive dates contain `date` (a `Temporal.PlainDate` or an SQL `date` expression), or no row. Relative references (`Current`, `Next`, `Previous(n)`) are #37's.

## Schedule

Event types, productions, and events ([domain model §3](../../docs/domain-model.md#3-productions-events-rosters), #32) are declared in [`src/schema/schedule.ts`](src/schema/schedule.ts). Their value lists (`PRODUCTION_STATES`, `EVENT_STATUSES`, `INVITATION_MODES`), `productionTransition()`, `allDayRange()`, and input contracts are in `@tactus/domain`; the commands that write them are in [`@tactus/commands`](../commands/README.md#schedule). Every column is `directory` except `custom` (`sensitive`, [`customColumn()`](#customcolumn-and-customindex)).

### Tables

| Table        | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `event_type` | `name` (unique per org, `event_type_name_idx`), `color` (lower-case `#rrggbb`), `tracks_attendance`, `default_weight` (`numeric(5,2)`, `>= 0`), and `default_invitation_mode`.                                                                                                                                                                                                                                                                                                                                                               |
| `production` | `ensemble_id`, `season_id`, `name` (not unique), `state`, `cancelled_at`, `invitation_mode_override`, and `custom` (`production_custom_idx`). `production_ensemble_key`, the unique constraint `(org_id, id, ensemble_id)`, is the target of #33's same-ensemble references. Indexed on `season_id` and `(ensemble_id, state)`.                                                                                                                                                                                                                                      |
| `event`      | `production_id` (NULL for a standalone event), `event_type_id`, `title`, `starts_at` and `ends_at` (`ends_at > starts_at`), `time_zone` (IANA, non-empty), `all_day` with `start_date`/`end_date` (set exactly when `all_day`, `end_date >= start_date`), `call_at` (at or before `starts_at`, never all-day), `location`, `status`, `public`, `weight_override` (`numeric(5,2)`, `>= 0`), `invitation_mode_override`, `schedule_changed_at`, and `custom` (`event_custom_idx`). `event_production_key` `(org_id, id, production_id)` is the target of #33's "this event belongs to this production" references. Indexed on `starts_at`, `(production_id, starts_at)`, and `event_type_id`. |

- **Value lists.** `production_state_check`, `event_status_check`, and the three `*_invitation_mode*_check`s list literals, compared with the `@tactus/domain` lists by [`packages/test-db/src/schedule.test.ts`](../test-db/src/schedule.test.ts).
- **No trigger for the state machine** (invariant 7): `production.transition` enforces it, because whether a move is an intended backward one is intent the database can't see.
- **Weights** are `numeric(5,2)` in Drizzle's `string` mode, so `'2.00'` stays exact; #34's floor-rounded absence points depend on it.
- **Migrations.** `0028_schedule` is generated. `0029` to `0031` are the `<table>_rls_audit` recipes.

### SQL builders

In [`src/queries/schedule.ts`](src/queries/schedule.ts), built with the `sql` template only. Pass the tables, or Drizzle aliases of them, joined in the outer query.

- `effectiveWeight(event, eventType)` is `coalesce(event.weight_override, event_type.default_weight)`, an exact decimal string.
- `effectiveInvitationMode(event, production, eventType)` is the first non-NULL of the event's override, the production's, and the type's default; left-join the production. It agrees with `effectiveInvitationMode()` in `@tactus/domain`.
- `productionSpans(orgId?)` is a parenthesized subquery of `(production_id, starts_at, ends_at)`: each production's earliest start and latest end over all its events, cancelled and all-day ones included. It, `productionAnchors(orgId?)`, and `productionFirstEvents(orgId?)` take an optional tenant SQL expression (#120) for an explicit event tenant filter; existing RLS-only callers can omit it.
- `productionAnchors()` is a subquery of `(production_id, event_id, starts_at, ends_at)`: each production's last non-cancelled event by `(starts_at, id)`. `productionFirstEvents()` is its mirror, the first one. A production with no events, or only cancelled ones, has no row in either; one with no events has no span either.

## Taxonomy

Groups, group memberships, positions, position holders, and role assignments ([domain model §5](../../docs/domain-model.md#5-groups-positions-roles-audiences), #35) are declared in [`src/schema/taxonomy.ts`](src/schema/taxonomy.ts). Their value lists (`GROUP_KINDS`, `ORG_ROLES`, `ORG_WIDE_ROLES`), `isValidRoleScope()`, and input contracts are in `@tactus/domain`; the commands are in [`@tactus/commands`](../commands/README.md#taxonomy). Every column is `directory`, including `person_group.expression` (F2).

### Tables

| Table              | What it holds                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person_group`     | A group (`group` is a reserved word): `name` (unique per org), `kind` (`manual` or `expression`), and `expression` (the audience AST, set exactly when `kind = 'expression'`, `person_group_expression_check`; written by #40's commands). `person_group_kind_key` is the unique constraint `(org_id, id, kind)`.                                                                                    |
| `group_membership` | A time-ranged fact keyed by `(group_id, org_person_id)`. `group_kind` is always `'manual'` (`group_membership_group_kind_check`), and `group_membership_group_fkey` is `(org_id, group_id, group_kind) → person_group (org_id, id, kind)`, so a membership can't point at an expression group, and a group with members can't become one (both `23503`).                                  |
| `position`         | `name` (unique per org), `category` (free text), and `max_holders` (NULL for no limit, else `> 0`). The commands enforce the limit; no constraint can.                                                                                                                                                                                                                                  |
| `position_holder`  | A time-ranged fact keyed by `(position_id, org_person_id)`.                                                                                                                                                                                                                                                                                                                             |
| `role_assignment`  | A time-ranged fact: `org_person_id`, `role`, `scope_group_id` (any group; NULL for org-wide), `production_id` (`production_manager` only), and `scope_key`, `GENERATED ALWAYS AS (coalesce(scope_group_id, production_id, nil UUID)) STORED`, the no-overlap key's scope. Checks: `production_manager` exactly when there's a production; `org_admin`, `member`, and `production_manager` have no group. |
| `audience_member`  | An expression group's members now, derived (#40): `group_id` and `org_person_id`, unique together, both cascading. |
| `audience_refresh` | One row per expression group: `status` (`ok` or `failed`, `audience_refresh_status_check`), `error_code`, `members_as_of`, `member_count`. Written only when membership or status changes. |

- **Migrations.** `0032_taxonomy` is generated (and adds `org_settings.help_position_id`). `0033` to `0037` are the `<table>_rls_audit` recipes. #40 adds `0065_audience` and its recipes, `0066` and `0067`, with the two tables declared in [`src/schema/audience.ts`](src/schema/audience.ts). `0038_taxonomy_constraints` replaces `tactus_fact_guard()` to skip generated columns (see [The recipe](#the-recipe)) and adds the fact recipe to the three fact tables: `group_membership_no_overlap` on `(org_id, group_id, org_person_id, valid_during)`, `position_holder_no_overlap` on `(org_id, position_id, org_person_id, valid_during)`, and `role_assignment_no_overlap` on `(org_id, org_person_id, role, scope_key, valid_during)`. So one person may hold a role for two scopes at once, but not twice for one.
- **Reads.** `activeAt()` on these tables answers who is in a group, holds a position, or has a role at any instant; #38 compiles `InGroup`, `HoldsPosition`, and `HasRole` to the same predicates.

## Attendance

RSVPs, attendance values, and attendance marks ([domain model §4](../../docs/domain-model.md#4-intent-attendance-leave), #34) are declared in [`src/schema/attendance.ts`](src/schema/attendance.ts). Their value lists (`RSVP_VALUES`, `RSVP_SOURCES`, `ATTENDANCE_CATEGORIES`, `ATTENDANCE_SOURCES`), `absencePoints()`, `weightedCredit()`, `resolveWrite()`, and input contracts are in `@tactus/domain`; the commands are in [`@tactus/commands`](../commands/README.md#attendance).

### Tables

| Table                  | What it holds                                                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rsvp`                 | `org_person_id`, `event_id`, `value`, `note` (`personal`), `source` (`self`, `admin`, `import`, or `automation`), `recorded_at`, `answer_changed_at`, and `answer_imported`. One per `(org_person_id, event_id)` (`rsvp_key`, invariant 4).                                              |
| `attendance_value_def` | `name` (unique per org), `color`, `sort_order`, `category` (`present`, `partial`, `absent`, `excused`), `credit` (`numeric(4,3)` in `[0, 1]`, string mode; NULL excludes the value from the count), and `flag_in_debrief`.                   |
| `attendance`           | `org_person_id`, `event_id`, `attendance_value_def_id`, `source` (`admin`, `kiosk`, `qr`, `leave`, or `import`), `attendance_note` (`sensitive`; not `note`, so key redaction doesn't also catch the RSVP note), and `recorded_at`. One per `(org_person_id, event_id)` (`attendance_key`). |

- **Migrations.** `0039_attendance` is generated. `0040` to `0042` are the `<table>_rls_audit` recipes. `0043_attendance_guard` adds `tactus_attendance_guard()` and its trigger.
- **Scoring cutoffs (#185).** Migration `0093` adds three `directory` columns. Migration `0094` uses each tenant's domain events to recover the latest cancellation of a currently cancelled production and the last change to an RSVP value when it differs from the latest save. Without separate answer history, use `recorded_at` and whether `source` is `import`. A cancelled production with an unknown cutoff contributes no events. The migration leaves the original events, marks, and write timestamps intact.
- **The guard.** `attendance_guard` (`BEFORE INSERT OR UPDATE ON attendance FOR EACH ROW`) locks the event row and its type row `FOR SHARE`, so a concurrent cancellation or type change either waits for the write or is seen by it, and raises `P0001` with a literal message for a type that doesn't track attendance (invariant 5), a cancelled event (invariant 19), or an update from a non-leave `source` to `leave` (invariant 6). It's `SECURITY INVOKER`, with `search_path = ''`, schema-qualified names, no dynamic SQL, and `EXECUTE` revoked from `PUBLIC`. A missing event is left to the foreign key.

### SQL builders

In [`src/queries/attendance.ts`](src/queries/attendance.ts), built with the `sql` template only.

- `absencePointsSql(credit, weight, rounding)` is `(1 − credit) × weight` in `numeric`, floored when `rounding` (bound, or an SQL expression) is `'floor'`, and 0 for a NULL credit. `weightedCreditSql(credit, weight)` is `credit × weight`, NULL for a NULL credit. A property test checks both against `absencePoints()` and `weightedCredit()`.
- `countsForAttendance(event, eventType, production)` requires a non-cancelled event whose type tracks attendance. If its production is cancelled, the event must have started strictly before `production.cancelled_at`. This applies to marks, policy anchors and scopes, and audience scores.
- `countedAttendance({ eventId?, orgPersonId?, rounding? })` is a parenthesized subquery of the counted marks: `org_person_id`, `event_id`, `attendance_value_def_id`, `category`, `credit`, `weight` (the effective weight), `absence_points`, `weighted_credit`, `flag_in_debrief`, `source`, and `recorded_at`. It applies `countsForAttendance()`. `rounding` defaults to the tenant's `org_settings.absence_rounding`. Unmarked absences aren't here (#62).
- Every request or report reading RSVP or attendance rows adds `timeTravelFilter(table, ctx.timeTravel)` to `and(...)`. Live reads omit the predicate, avoiding misses from clock skew. Historical reads apply `recordedAsOf()` at the pinned instant, keeping imported RSVPs visible even before import and showing imported marks from the event's end. Audience compilation uses its own evaluation instant directly.
- `recordedAsOf(table, at)` is `recorded_at <= at` for `rsvp` or `attendance`, plus every `import` RSVP: the one definition (K6), which #59's `timeTravelFilter()` wraps. Tables and Drizzle aliases both work (#120); RSVP detection uses its `value` column, not object identity, and the source predicate uses the caller's alias.

## Attendance policy

The escalation ladder ([domain model §9](../../docs/domain-model.md#escalation), #62) is declared in [`src/schema/attendance-policy.ts`](src/schema/attendance-policy.ts).

| Table | What it holds |
| --- | --- |
| `escalation_ladder` | `ensemble_id` (one ladder per ensemble, `escalation_ladder_ensemble_uq`), `name`, `scope` (`production`, `season`, `rolling_window`), `window_days` (1–366, set exactly for `rolling_window`), `at_risk_threshold` (`numeric(6,2)`, positive or NULL), and `at_risk_counts_projected`. |
| `escalation_step` | `ladder_id`, `position` (1-based, unique per ladder), `threshold` (`numeric(6,2)`, positive; the command keeps them increasing), `name`, and `guidance`. |

**History (#377).** Migrations 0115–0117 add tenant tables `attendance_policy_version` and `attendance_policy_adoption`. All columns are directory data. The same invoker-rights trigger captures the ladder settings and ordered steps during backfill and immediate configuration. It reads only named directory columns. A second trigger inserts a revision on `attendance_policy.configured`, including events from the pre-upgrade command. Both commands serialize on the existing ensemble advisory lock. Snapshots reuse the configuration event ID unless the command provides a version ID for explicit adoptions or a history-only write. Future or superseded configurations store a normalized definition directly and never replace the legacy projection. A baseline reuses its ladder ID. Both tables have forced RLS and audit triggers. The evaluation wipe clears them explicitly. Cascading tenant foreign keys also cover older wipe clients.

`getConfiguredAttendancePolicy()` reads the legacy projection for edit deduplication and rollback checks. `getAttendancePolicy()` resolves effective versions at the supplied instant or transaction clock. A production keeps its original rules unless it adopts a subsequent production-scoped version. A new production takes a revision automatically only if it was created at or after both the save and the effective instant. Without a creation event, treat it as pre-existing. `attendancePolicyByVersion()` scopes explicit comparisons to the requested tenant and ensemble. `PolicyHistoryUnavailable` identifies reads earlier than a migrated baseline. An unversioned ladder is also unavailable.

**Rollout and rollback.** Rehearse migrations and rollback before any shared rollout. Keep the additive tables and triggers installed for both binaries. The older application has one ladder per ensemble. It cannot honor production-specific differences, scheduled activation or historical reads. Before changing binaries, stop concurrent edits and check for differing production policies and pending activations during the rollback window. If these semantics are needed, keep the version-aware readers in service and resolve the incompatibility before rollback. Never silently apply one ensemble rule to grandfathered productions.

For an already activated schedule, compare `getAttendancePolicy()` with `getConfiguredAttendancePolicy()` for every affected ensemble. If stale and compatible, an authorized administrator must resave the active definition with `attendance_policy.configure` at the current instant, omitting `effectiveAt` and `adoptProductionIds`. This refreshes the legacy projection in an audited revision without sending communications. Verify exact ladder and ordered step equality and recheck the production and scheduling conditions before switching readers. Refuse the rollback if any check fails.

`0062_attendance_policy` is generated; `0063` and `0064` are the `<table>_rls_audit` recipes.

[`evaluateAttendancePolicy()`](src/queries/evaluate-attendance-policy.ts) is the shared read used by the commands API and the rehearsal debrief. Run it in a tenant read transaction. It returns the evaluation, `null` for an invisible anchor, or `event_not_counted` for an ineligible event. The commands wrapper maps those outcomes and input validation failures to its public errors. Optional [attendance conditions](../commands/README.md#read-only-attendance-conditions-378) use the same scored facts and event ordering. `policyScopeEvents()` resolves mandatory attendance with `effectiveInvitationMode()`. Each person’s evidence lives only for the evaluation.

[`src/queries/attendance-policy.ts`](src/queries/attendance-policy.ts) has `policyScopeEvents()` (the counted events of a scope), `policyFacts()` (one row per person and event where they're expected or marked, with the mark and RSVP visible at an instant; #119 composes it), `policyPhaseSql()`, and `getAttendancePolicy(db, ensembleId)`. The builders use the current tenant, and never select a note. For #119, `attendanceScoreEvents({ scope, at, orgId })` is the counted events of an `AttendanceScore` scope that have started, and `policyScores()` takes `policyFacts()`'s options and returns what scores so far per person and event (`credit`, `points`, `weight`): visible marks, and unmarked absences at past events. `policyFacts()`, `countedAttendance()`, `effectiveRosterStatuses()` / `effectiveRosterCategory()`, and `effectiveSections()` / `effectiveSection()` take an optional `orgId` that filters every table explicitly, on top of RLS.

## Leave

Leave of absence ([domain model §4](../../docs/domain-model.md#4-intent-attendance-leave), #117) is declared in [`src/schema/attendance.ts`](src/schema/attendance.ts). `LEAVE_STATUSES`, `leaveTransition()`, and the input contracts are in `@tactus/domain`; the commands are in [`@tactus/commands`](../commands/README.md#leave).

### Tables and columns

| Table or column                         | What it holds                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leave`                                 | `org_person_id`; `starts_on` and `ends_on` (`personal`, inclusive local dates in the org's zone, `leave_dates_check`); `leave_reason` (`sensitive`); `status` (`personal`, `leave_status_check`); `approver_org_person_id`; `approved_at` (set once, never cleared); and `ended_at` (set when an approved leave ends; `leave_ended_check`: only after approval). |
| `attendance.leave_id`                   | The leave that wrote a leave mark, `(org_id, leave_id) → leave`. `attendance_leave_check`: set exactly when `source = 'leave'`.                                                                                                                                                                                                                                 |
| `org_settings.leave_attendance_value_id` | The org's leave value, `(org_id, leave_attendance_value_id) → attendance_value_def`. The commands keep it `excused`.                                                                                                                                                                                                                                            |

- **Invariant 46.** `leave_active_no_overlap` is `EXCLUDE USING gist (org_id WITH =, org_person_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&) WHERE (status IN ('requested', 'approved'))`: at most one active leave per person and date. Adjacent leaves don't overlap.
- **`leave_reason`, not `reason`:** redaction is by key at any depth. Constraint errors the app sees carry no row detail (RLS hides it), and the commands turn the exclusion violation into `leave_overlap`, because its Drizzle error quotes the insert's parameters.
- **Migrations.** `0053_leave` is generated (the table, `attendance.leave_id` with its check, and `org_settings.leave_attendance_value_id`). `0054_leave_rls_audit` is the audit recipe and FORCE; `0055_leave_constraints` adds `leave_active_no_overlap`.

### SQL builders

In [`src/queries/leave.ts`](src/queries/leave.ts), built with the `sql` template only. The time zone is a bound parameter (read it from the org), and a leave's instants are `starts_on::timestamp AT TIME ZONE zone` to `(ends_on + 1)::timestamp AT TIME ZONE zone`, the SQL twin of `dateRangeToInstants()`; a 25-hour DST day is covered whole.

- `approvedLeaves({ timeZone, asOf, orgPersonId?, overlapping? })` is a parenthesized subquery of `(leave_id, org_person_id, starts_at, ends_at)`: the leaves approved **as of `asOf`** (K8), `approved_at <= asOf AND (ended_at IS NULL OR ended_at > asOf)`, whatever their status is now. `overlapping` (an `InstantRange` or SQL) keeps those that overlap it.
- `onApprovedLeave(orgPersonId, during, timeZone, asOf)` is `exists (…)` over `approvedLeaves()`: whether the person was on approved leave at any point of `during` as of `asOf`. `asOf` is required, so no caller can forget K8. #69 suppresses reminders with it.
- `leaveCoveredEvents(leaveId, timeZone)` is a parenthesized subquery of `event_id`: production events overlapping the leave, not cancelled, whose type tracks attendance, where `effectiveRosterStatuses()` puts the person `on_roster` (at the event's start). It ignores the leave's status.
## Rosters

Roster states, roster entries, and the two kinds of override ([domain model §3](../../docs/domain-model.md#3-productions-events-rosters), #33) are declared in [`src/schema/rosters.ts`](src/schema/rosters.ts). Their value lists (`ROSTER_CATEGORIES`, `OVERRIDE_CATEGORIES`) and input contracts are in `@tactus/domain`; the commands and the one-person lookups are in [`@tactus/commands`](../commands/README.md#rosters). Every column is `directory`.

### Tables

| Table                         | What it holds                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roster_state_def`            | An org-named state: `name` (unique per org, `roster_state_def_name_idx`), `color` (lower-case `#rrggbb`), `sort_order`, and `category` (`candidate`, `on_roster`, or `off_roster`). Workflows key off the category, never the name.                                                                                                                                  |
| `roster_entry`                | A time-ranged fact: `org_person_id`, `production_id`, `roster_state_def_id`, and `valid_during`, keyed by `(org_person_id, production_id)`. Indexed on `production_id` and `roster_state_def_id`.                                                                                                                                                                     |
| `roster_event_override`       | Per-date casting: `org_person_id`, `event_id`, `production_id`, and `category` (`on_roster` or `off_roster`). One per `(org_person_id, event_id)` (`roster_event_override_key`). `roster_event_override_event_fkey` is `(org_id, event_id, production_id) → event (org_id, id, production_id)` (`event_production_key`) `ON UPDATE CASCADE`. |
| `production_section_override` | `org_person_id`, `production_id`, `ensemble_id`, and `section_id`, one per `(org_person_id, production_id)` (`production_section_override_key`). `production_section_override_production_fkey` is `(org_id, production_id, ensemble_id) → production (org_id, id, ensemble_id)` `ON UPDATE CASCADE`; `production_section_override_section_fkey` is `(org_id, section_id, ensemble_id) → section (org_id, id, ensemble_id)` (invariant 11). |

- **Overrides aren't time-ranged** (decision 4): their history is the audit log.
- **Cascades and their limits.** Moving an event to another production carries its overrides' `production_id` along, and they still apply; making it standalone cascades a NULL into a `NOT NULL` column and fails with `23502`, so an event with overrides can't become standalone (decision 5). Changing a production's ensemble cascades into its section overrides' `ensemble_id`, whose section reference then fails with `23503`, so a production with section overrides can't change ensemble (decision 6). `event.update` and `production.update` pre-check both and reject with a code. A cascaded update is audited like any other, with the session's role as `db_role`.
- **The category lock** (decision 7): `roster_state_def.update` refuses a category change once any entry uses the state, because that would silently rewrite history. Its name, color, and order may change.
- **Value lists.** `roster_state_def_category_check` and `roster_event_override_category_check` list literals, compared with the `@tactus/domain` lists by [`packages/test-db/src/rosters.test.ts`](../test-db/src/rosters.test.ts).
- **Migrations.** `0044_rosters` is generated. `0045` to `0048` are the `<table>_rls_audit` recipes. `0049_rosters_constraints` adds the fact recipe on `roster_entry` (`roster_entry_no_overlap` on `(org_id, org_person_id, production_id, valid_during)`, invariant 3).

### SQL builders

In [`src/queries/rosters.ts`](src/queries/rosters.ts), built with the `sql` template only. These are the one definition of each rule: the reports (#62–#64), the API, and the audience compiler (#38, #119) compose them, so "expected at this event" can't drift between a dashboard and an audience. A `Ref` (an ID) and an `At` (an instant) may each be a bound value or an SQL expression such as an outer query's column; with an outer column, join the subquery `LATERAL`. Each builder's internal aliases carry its own prefix (`rea_`, `ers_`, `es_`, `evs_`), so a caller's expression can't be captured by an inner alias.

- `rosterEntriesAt(at, orgId?)` is a subquery of `(org_person_id, production_id, roster_state_def_id, category)`: the entries active at `at`. The `Roster(prod, category | stateDef, at)` building block. `rosterEntriesDuring(range, orgId?)` (#120) returns the same columns for overlapping facts. Both take optional explicit tenant SQL, filtering entries and definitions in addition to RLS; existing callers retain their behavior.
- `effectiveRosterStatuses({ at?, eventId?, productionId?, orgPersonId? })` is a subquery of `(org_person_id, event_id, production_id, category, roster_state_def_id, source)`, one row per production event and person with an override for the event or an entry on its production active at `at`. `category` is the override's if there is one, else the entry's; `source` is `'override'` or `'entry'`; `roster_state_def_id` is the entry's (NULL with only an override). Standalone events never appear; cancelled ones do. **`at` defaults to each event's `starts_at`** (decision 3), so a person whose state changed between two events gets each event's status as of its start. Under #59's time travel, a future event's status reflects entries whose ranges start before it, including ones recorded after the pretend instant.
- `effectiveRosterCategory(orgPersonId, eventId, at?)` is its scalar form: the category, or NULL.
- `effectiveSections({ productionId?, orgPersonId? })` is a subquery of `(org_person_id, production_id, section_id, source)` (decision 2, X5): the override (`'override'`); else the person's assignment in the production's ensemble active at its anchor's `starts_at` (`'anchor'`, the instant #37 and #119 use for `AtFact`); else, when they left before the anchor or every event is cancelled, the assignment overlapping the production's span that started last (`'span'`). A production with no events has no span or anchor, so it has no rows, overrides included.
- `effectiveSection(orgPersonId, productionId)` is its scalar form: the section ID, or NULL.
- `eventSections({ eventId?, at?, orgId? })` is a subquery of `(org_person_id, event_id, section_id)`: for a production event, `effectiveSections()` of its production (`at` doesn't apply); for a standalone event, the person's assignment in the org's default ensemble active at `at`, which defaults to the event's `starts_at`. Pass `orgId` to scope every table explicitly. The pre-rehearsal dashboard uses it for section subtotals.

## Auditions

Audition stages and auditions ([domain model §6](../../docs/domain-model.md#6-tasks-forms-auditions), #36) are declared in [`src/schema/auditions.ts`](src/schema/auditions.ts). Their value list (`AUDITION_CATEGORIES`) and input contracts are in `@tactus/domain`; the commands are in [`@tactus/commands`](../commands/README.md#auditions).

### Tables

| Table                | What it holds                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `audition_stage_def` | An org-named stage: `name` (unique per org, `audition_stage_def_name_idx`), `sort_order`, and `category` (`audition_stage_def_category_check`, mirroring `AUDITION_CATEGORIES`). Every column is `directory`.                                                                                                                                                  |
| `audition`           | `org_person_id`, `ensemble_id`, `season_id`, `audition_stage_def_id` (the current stage), `section_id` (the voice part, nullable), `inquired_at`, `scheduled_at` (all `directory`), and `audition_notes` (`sensitive`). One per `(org_person_id, ensemble_id, season_id)` (`audition_key`). Indexed on `(season_id, audition_stage_def_id)`. |

- **Same ensemble.** `audition_section_fkey` is `(org_id, section_id, ensemble_id) → section (org_id, id, ensemble_id)` (`section_ensemble_key`), so the voice part is in the audition's ensemble; it's `MATCH SIMPLE`, so a NULL `section_id` isn't checked.
- **`audition_notes`, not `notes`:** redaction is by key, and a bare `notes` would redact every `notes` field in every log. `sensitiveColumns(schema)` lists it, so the invariant-10 test plants a canary in it automatically.
- **Migrations.** `0050_auditions` is generated. `0051` and `0052` are the `<table>_rls_audit` recipes.

### SQL builders

In [`src/queries/auditions.ts`](src/queries/auditions.ts), built with the `sql` template only.

- `auditionStages({ seasonId?, ensembleId?, orgId? })` is a parenthesized subquery of `(audition_id, org_person_id, ensemble_id, season_id, audition_stage_def_id, category)`: each audition's current stage. The filters may be bound IDs or column expressions (join `LATERAL` for an outer column); `orgId` (#120) explicitly filters both auditions and stage definitions. It never selects `audition_notes`. #120 compiles `AuditionStage(stage category, season?)` on it.

## Custom fields

Custom fields ([domain model §1](../../docs/domain-model.md#1-people-and-orgs), #116) are declared in [`src/schema/custom-fields.ts`](src/schema/custom-fields.ts). Their value lists and contracts (`CUSTOM_FIELD_ENTITIES`, `CUSTOM_FIELD_TYPES`, `CUSTOM_FIELD_VISIBILITY`, `CUSTOM_FIELD_KEY_PATTERN`, `CustomFieldOption`, `CustomValuesPatch`) are in `@tactus/domain`; the commands and `validateCustomValues()` are in [`@tactus/commands`](../commands/README.md#custom-fields).

### Tables

| Table              | What it holds                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `custom_field_def` | One org-defined field: `entity`, `key` (unique per `(org_id, entity)`, retired fields included, `custom_field_def_key_idx`), `label` (1–80 characters), `type`, `data_class`, `visibility`, `member_editable`, `options` (a JSON array of `{ value, label, retired? }` for `select` and `multi_select`, else NULL), `sort_order`, and `retired_at`. Every column is `directory`. |

- **Immutable columns.** `entity`, `key`, `type`, and `data_class` have no command input: values are keyed by `key`, and changing the class would silently change who can see existing values. A raw-SQL change is still audited.
- **Check constraints.** `entity`, `type`, `data_class`, and `visibility` must be in their lists (literals in the schema, compared with the imported lists by [`packages/test-db/src/custom-fields.test.ts`](../test-db/src/custom-fields.test.ts)); `key` matches `^[a-z][a-z0-9_]{0,39}$`; a `sensitive` field is `admins` and not member-editable (`custom_field_def_sensitive_visibility_check`, `custom_field_def_sensitive_editable_check`); and `options` is an array exactly for the option types (`custom_field_def_options_check`).
- **Migrations.** `0025_custom_fields` installs `btree_gin`. `0026_custom_field_def` is generated: the table, and `org_person.custom` with `org_person_custom_idx` (existing rows get `'{}'`, an expand-only change). `0027_custom_field_def_rls_audit` is the audit recipe and FORCE.

### `customColumn()` and `customIndex()`

In [`src/conventions.ts`](src/conventions.ts). Each entity with custom fields (`org_person`, `production`, and `event`) declares:

```ts
custom: customColumn(),
// in the extra config:
customIndex(t, 'org_person'),
```

- `customColumn()` is `custom jsonb not null default '{}'`, typed `CustomValues`: field key to value. It's classed `sensitive`, because it can hold values of any class, so every class-based control treats it at its strictest: redaction (which also replaces any `custom` key wholesale), the invariant-10 canaries, and search exclusion. Each value's real class is its definition's `data_class`; read paths filter by it and by `visibility`. Write it only with values checked by `validateCustomValues()`.
- `customIndex(t, table)` is the GIN index `<table>_custom_idx` on `(org_id, custom jsonb_path_ops)`. It leads with `org_id`, as `checkSchema()` requires, which needs `btree_gin`.
- **Containment queries bind the value:** `` sql`${t.custom} @> ${JSON.stringify(value)}::jsonb` ``. Under strict FORCE RLS, `@>` (like every jsonb operator) isn't leakproof, so Postgres applies it after the tenant policy and never as an index condition: the query reaches the org's rows through the `(org_id, id)` primary key and filters them. Its cost scales with the org's size, never with the number of orgs. The GIN index is kept for later use (operator decision, 2026-11-01; see ADR-004).

## Imports

The six tenant tables in `src/schema/import.ts` use forced RLS, tenant foreign keys and audit triggers. Each org has at most one `import_profile`, one `import_source` per connector and one active `import_run`. The partial unique index releases the slot on commit, cancellation or failure.

`import_run.org_name` and `time_zone` retain the directory values used for mapping. New runs capture both when they start. Existing rows can have both values null until the first successful mapping pins them. A check forbids a partial pair.

`import_run.uploads` maps each fetched source ID to its completed upload ID. Both are directory UUIDs. The run survives an evaluation wipe so the worker can reopen its snapshot after the wipe purges domain events.

The directory fields `import_run.wipe` (default false) and `wiped_at` (nullable instant) distinguish a requested [wipe and re-import](../import/README.md#wipe-and-re-import) from a completed purge. The commit job writes the timestamp in the purge transaction so retries can safely resume.

`import_review_cluster` holds one personal identity projection per available target in a run. Its tenant foreign key references `import_run`. A revision identifies the current target within that run. Mapping refreshes the picker with the review items, and evaluation wipes purge both tables.

`import_decision` keeps saved choices by profile, kind and subject. The command layer replaces `import_review_item` rows and run counts together. A unique `external_ref` maps a source, external type and external ID to an entity within the org. The writer checks that polymorphic target. The nullable tenant foreign key `external_ref.created_in_run_id` records the first run to bind the key. Older references have no run ID. A new alias has `created_as_alias` set to true. A partial unique index allows at most one `person_primary` key for each OrgPerson within the org. Commit updates that preference when the reviewed key changes, leaving its original alias status intact. Earlier rows keep both defaults false until a commit selects a primary. Run history survives wipes, including the runs that created retained admin bindings. Subject keys, proposals and external IDs are personal data. Store only an opaque credential reference and keep source snapshots outside Postgres. See the [import engine](../import/README.md) for replay and batch semantics.

## Notifications

The audited tenant tables `reminder_rule` and `reminder_run` (#69) hold directory data.
A rule stores a typed trigger, audience, template, frequency cap and optional Reply-To position.
Its revision prevents stale commits after editing. Each run records counts and one outcome per
rule and occurrence key. The directory count `suppressed_empty` (#140) defaults to zero and
counts recipients excluded because a required template list was empty.
The audited tenant table `reminder_skip` records a directory-class
occurrence key and missed instant for relative triggers. Wipes purge all three tables.
Personal message data stays in `notification`.

`report_schedule` (#139) stores directory-class cadence, audience expressions, positions and parameters. A revision binds queued mail to its schedule. `report_run` records one outcome per tenant, schedule and instant, including an access warning count. Both are audited tenant tables and purged on wipe.

`message_template` (#67) holds org-authored Liquid source, its trigger kind
and catalog version, and the last update instant. Names are unique within an
org. All columns are directory data. Merge data exists only at render time.
The evaluation wipe purges templates.

`notification` (#68) records one inbox item per tenant, run and OrgPerson.
Its payload and rendered email are personal. The cap index supports reads
by origin, recipient and creation time. `notification_delivery` has one row
per notification and channel, a personal normalized destination, directory
outcome codes and an optional tenant foreign key to `captured_mail`.
The evaluation wipe purges both tables.

`pipeline_section` (#65) stores ordered report sections with directory-class
group ID, sort order, emphasis and optional preset key. Unique indexes
scope group, order and non-null key to the tenant. The composite foreign
key cascades group deletion to the section. The table has forced RLS and
the standard audit triggers.
