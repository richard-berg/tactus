---
name: tactus-tests
description: How to write Tactus tests (Vitest, dbTest/freshDb Postgres fixtures, synthetic fixtures, FixedClock, canaries for sensitive data). Use whenever writing or fixing tests.
---

# Writing tests

Reference: `packages/test-db/README.md`. Canonical example: `packages/commands/src/people/policy-binding.test.ts`.

## Rules

- Cover every applicable acceptance criterion. Give tests names that identify the behavior.
- Preserve the intended contract. Update existing tests where useful, explain expectation changes and have them reviewed independently. Never weaken or skip checks to obtain a pass.
- Database tests never skip. If Docker isn't available, report that; don't mock the database.
- Use the **synthetic fixtures** from `@tactus/test-db/fixtures` (`ORG_A`, `ORG_B`, `seedOrgs`, `seedStructure`, `seedSchedule`, `seedRosters`, `seedAttendance`, …). Never real names, emails, or Cantori data.
- Fixed IDs are literal UUIDv7 strings such as `'01920000-0000-7000-8000-000000007f02'`; fixed times come from a `FixedClock`.

## Fixtures

- `dbTest('…', async ({ db }) => …)`: a `tactus_app` connection inside a transaction that is rolled back afterward. Use it for SQL-level tests. Set the tenant first (`setSessionContext()` or `asTenant()`).
- `dbTest('…', async ({ freshDb }) => …)`: a private database. Use it for anything that calls `runCommand()` (`freshDb.appPool()`), commits, or seeds as the migrator (`await freshDb.migrator()`).
- Command tests build a context with `context({ orgId: ORG_A, actor })` from `packages/commands/src/testing/fixtures.ts`.

## What to cover for a feature

- The happy path, asserting state **and** the emitted events.
- Each rejection, asserting the exact `code`. A Postgres error that `runCommand()` doesn't map (see `mapError` in `packages/commands/src/run.ts`) stays wrapped by Drizzle, so assert its SQLSTATE on `.cause`: `rejects.toMatchObject({ cause: { code: '23514' } })`.
- A test that holds a transaction open releases it in a `finally`, or a failed assertion leaves it open and `freshDb` cleanup fails.
- Tenancy: org B's rows are invisible or refused (404 or not found).
- Time: boundaries at exactly `starts_at` and `ends_at` (half-open ranges), and as-of reads before and after `recorded_at`.
- Privacy: for any new `sensitive` value, plant a `canary()` and `expectNoCanaries()` over logs and errors (`@tactus/observability/testing`).
- Each new invariant gets a test named "invariant N: …", and `docs/domain-model.md` lists it under "Invariants".

## Running

Run pre-push suites in a Linux devcontainer. Windows is only for a development spike that specifically requires Windows (AGENTS.md, "Commands").

- `pnpm verify` runs everything affected. For a faster loop on one package: `pnpm --filter @tactus/<pkg> test -- <file-or-name-filter>`.
