# @tactus/test-db

The Postgres harness for integration tests ([ADR-020](../../docs/technical-design.md#adr-020-testing-and-the-agent-workflow)). It runs one Testcontainers Postgres per Vitest run, builds a migrated template database, and gives each test a connection as the real least-privileged `tactus_app` role.

Docker must be running. Without it, setup fails with a hint; database tests never skip.

## Opt in

Add it as a devDependency (`"@tactus/test-db": "workspace:*"`), then give the package its own `vitest.config.ts` and drop `--config ../../vitest.config.ts` from its `test` script:

```ts
import { defineConfig, mergeConfig } from 'vitest/config';
import root, { testDbSetup } from '../../vitest.config.ts';

export default mergeConfig(
  root,
  defineConfig({ test: { globalSetup: [testDbSetup] } }),
);
```

The package's `tsconfig.json` needs `"rewriteRelativeImportExtensions": true` and must include `vitest.config.ts`. Packages without database tests keep the root config and don't need Docker.

## Write tests

```ts
import { setSessionContext } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import { expect } from 'vitest';

dbTest('reads as org A', async ({ db }) => {
  await setSessionContext(db, {
    orgId,
    actor: { kind: 'person', id: personId },
    now: clock.now(),
  });
  const { rows } = await db.query('select ...');
  expect(rows).toEqual([...]);
});
```

- `db`: a `pg` client logged in as `tactus_app` in the shared test database, inside a transaction that's rolled back after the test. Use it for most tests. Don't `commit`; other tests share this database.
- `freshDb`: a database of its own, cloned from the template and dropped after the test. `freshDb.app()` and `freshDb.migrator()` open connections as each role and are closed for you. `freshDb.appPool({ max? })` opens a `pg` pool of app-role connections, for code that takes a pool, such as `runCommand()` (#28); it's ended for you too. Use it when a test must commit, needs several connections (jobs, concurrency), or creates tables as the migrator (RLS tests).
- Neither fixture can act as a superuser, so RLS always applies to `tactus_app`. Tenant tables force RLS, so it applies to the migrator as well.

## What's inside

- The image is `postgres:17-alpine`, the oldest supported version ([ADR-004](../../docs/technical-design.md#adr-004-database-postgres-17-shared-schema-multi-tenancy)), pinned by digest in [src/global-setup.ts](src/global-setup.ts). Renovate updates the digest but never the major version.
- `fsync`, `synchronous_commit`, and `full_page_writes` are off for speed. Every role gets a random password for each run.
- Global setup creates `tactus_migrator` and `tactus_app` with `bootstrapRoles()` from `@tactus/db`, the same function deploys use. It runs `migrate()` as the migrator against `tactus_template`, with a `FixedClock`, applying the committed migrations, then locks the template (`allow_connections false`) so it can be cloned concurrently.
- [src/fixtures/synthetic-schema.ts](src/fixtures/synthetic-schema.ts) is a synthetic schema, not product tables. `synthetic_child.private_note` is `sensitive`, `phone` is `personal`, and the rest are `directory`. Other packages import it, with `createSyntheticTables(migrator)`, from `@tactus/test-db/fixtures`. The tests in [src/conventions.test.ts](src/conventions.test.ts) use it to check `@tactus/db`'s table conventions against real Postgres, and [`@tactus/observability`](../observability) uses it for the invariant-10 redaction test. [src/migrate.test.ts](src/migrate.test.ts) covers `migrate()` itself.
- `createTables(migrator, schema)`, also from `@tactus/test-db/fixtures`, creates any schema's tables the way the migrations do: Drizzle Kit's DDL (which enables RLS and creates each tenant table's policy), then the per-table recipe: the `audit` and `audit_no_truncate` triggers on every table and `FORCE ROW LEVEL SECURITY` on every tenant table. It's for throwaway tables in a `freshDb`. [src/temporal.test.ts](src/temporal.test.ts) uses it to round-trip `@tactus/db`'s Temporal builders and `uuidv7()` through Postgres.
- RLS applies to the migrator too, so set a tenant before touching tenant rows. Every audited write needs `tactus.now`, and an app-role write needs an actor too (#27). `asTenant(client, orgId, fn, now?)` runs `fn` in a transaction after `setSessionContext()` with `SYNTHETIC_ACTOR`, `SYNTHETIC_REQUEST_ID`, and `now` (default `SYNTHETIC_NOW`), then commits (or rolls back and rethrows). `withNow(client, fn, now?)` sets only `tactus.now`, for migrator writes outside any tenant, such as to global tables. `seedSyntheticRows(migrator)` inserts [`syntheticRows`](src/fixtures/synthetic-rows.ts), two parents and two children for each of `ORG_A` and `ORG_B`, with each org as the tenant for its own rows.
- [src/rls.test.ts](src/rls.test.ts) is invariant 38's isolation suite, plus the fail-closed, escape, strict-FORCE, default-privilege, and `checkRlsCoverage()` tests. [src/audit.test.ts](src/audit.test.ts) is the audit trail's suite (invariants 39 and 40): capture, fail closed, append-only, the strict-FORCE backfill hatch, `migrate()`'s single transaction, and `checkAuditCoverage()`. [src/roles.test.ts](src/roles.test.ts) covers `bootstrapRoles()` on a Postgres container of its own, so it can damage the real roles without racing other test files, and `checkRolePosture()` with throwaway roles.
- [src/command-layer.test.ts](src/command-layer.test.ts) covers the command layer's database objects (#28): `checkCommandLayer()`, `domain_event`'s value-list checks, `tactus_now()`, and `setSessionContext()` with no tenant.

## Time-ranged facts

- `synthetic_membership` is a synthetic time-ranged fact (#29), keyed by `parent_id`, with no seed rows. `createSyntheticTables()` applies the fact recipe to it.
- `applyFactRecipe(migrator, table, keyColumns)`, from `@tactus/test-db/fixtures`, adds the recipe from "Time-ranged facts" in [`packages/db/README.md`](../db/README.md#time-ranged-facts) to a throwaway table made with `createTables()`: the `valid_during` check, the `<table>_no_overlap` exclusion constraint on `(org_id, …keyColumns, valid_during)`, and the `fact_guard` trigger.
- `describeNoOverlap(name, options)`, from the main export, registers the suite every time-ranged table runs: invariant 3 (overlapping ranges for one key fail with `23P01` and `isFactOverlap()`; adjacent ranges, another key, and another org are fine; malformed ranges fail with `23514`) and the guard, invariant 42 (closing is the only update; every other change fails with `P0001`; a no-op update and a delete succeed; the guard binds the migrator unless disabled, which `checkTimeRangeCoverage()` reports). Pass the SQL table name, a `setup` that creates whatever the rows reference, two keys in `ORG_A`, an `otherOrgKey` valid in `ORG_B` when a key column references another tenant table, an `insert` that writes one fact as the app (it's called inside `asTenant()`), and optionally an `otherColumn` to change. [src/facts.test.ts](src/facts.test.ts) runs it for `synthetic_membership`, along with the helpers and `checkTimeRangeCoverage()` tests.
