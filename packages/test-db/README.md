# @tactus/test-db

The Postgres harness for integration tests ([ADR-020](../../docs/technical-design.md#adr-020-testing-and-the-agent-workflow)). It runs one Testcontainers Postgres per Vitest run, builds a migrated template database, and gives each test a connection as the real least-privileged `tactus_app` role.

Docker must be running. Without it, setup fails with a hint; database tests never skip.

For a whole org's worth of data, written through the command layer, use the synthetic org generator, [`@tactus/synthetic`](../synthetic/README.md).

## Non-Vitest harnesses

Import `startTestStack()` from `@tactus/test-db/stack` for a new migrated cluster with `appUrl`, `migratorUrl`, and an async `stop()` to await in a finally block. Use `withTestMigrator(migratorUrl, async (db, schema) => …)` for synthetic fixtures. It sets `tactus.now` and closes the connection after the transaction.

For tests that deliberately change cluster-wide role attributes or memberships, `startCluster()` from the same entry point returns a disposable cluster's `config` and `stop()`. Always stop it during cleanup. Changing roles in the shared Vitest cluster would affect other test files even with separate database clones.

## Opt in

Add it as a devDependency (`"@tactus/test-db": "workspace:*"`), then give the package its own `vitest.config.ts` and drop `--config ../../vitest.config.ts` from its `test` script:

```ts
import { defineConfig, mergeConfig } from 'vitest/config';
import root, { testDbOptions } from '../../vitest.config.ts';

export default mergeConfig(root, defineConfig({ test: testDbOptions }));
```

The package's `tsconfig.json` needs `"rewriteRelativeImportExtensions": true` and must include `vitest.config.ts`. Packages without database tests keep the root config and don't need Docker. `testDbOptions` also raises Vitest's test and hook timeouts to 30 seconds, because seeding a fresh database can take several seconds while every package's tests run in parallel.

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
- `freshDb`: a database of its own, cloned from the template and dropped after the test. `freshDb.app()` and `freshDb.migrator()` open connections as each role and are closed for you. `freshDb.appPool({ max? })` opens a `pg` pool of app-role connections, for code that takes a pool, such as `runCommand()` (#28); it's ended for you too. `freshDb.worker()` and `freshDb.workerPool()` do the same as `tactus_worker`, the queue's role, and `freshDb.url('app' | 'worker')` is a connection string for code that reads one from its environment. If a client is still checked out 5 s after the test (a held transaction nobody released), the cleanup drops the database anyway and fails the test instead of hanging the run; so a test that holds a transaction open releases it in a `finally`. Use it when a test must commit, needs several connections (jobs, concurrency), or creates tables as the migrator (RLS tests).
- `fileDb` gives a test file its own clone with the same API and cleanup as `freshDb`. Use it for expensive shared fixtures when the tests leave the seed data unchanged. Set up the data once with a file-scoped fixture. Keep tests that change it on separate `freshDb` clones.
- None of the fixtures can act as a superuser, so RLS always applies to `tactus_app`. Tenant tables force RLS, so it applies to the migrator as well.

Within this package, [app-fixtures.ts](src/app-fixtures.ts) provides a shared setup for tests that exercise constraints. For example, `const seeded = seededWith(seedSchedule)` gives the suite a `seeded(freshDb)` helper that returns the migrator and app clients. Use `asApp(app, orgId, fn)` to roll back an assertion even on success. For a single SQL statement, `errorOf(app, orgId, text, params)` returns the Postgres error or `undefined` on success. Tests that need a commit can use `asTenant()`.

## What's inside

- The image is `postgres:17-alpine`, the oldest supported version ([ADR-004](../../docs/technical-design.md#adr-004-database-postgres-17-shared-schema-multi-tenancy)), pinned by digest in [src/global-setup.ts](src/global-setup.ts). Renovate updates the digest but never the major version.
- `fsync`, `synchronous_commit`, and `full_page_writes` are off, the data directory is a tmpfs, and `freshDb` clones with `strategy file_copy`, all for speed. Every role gets a random password for each run.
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

## Product fixtures: people and orgs

[src/fixtures/product/orgs.ts](src/fixtures/product/orgs.ts), exported from `@tactus/test-db/fixtures`, seeds the people-and-orgs tables (#30) for product tests. Everything is synthetic: fixed UUIDv7 IDs, `@example.test` emails, and `555-01xx` phone numbers.

- `seedOrgs(migrator, { live? })` writes the persons, the orgs, and the operator's `platform_operator` row with `withNow()`, then each org's `org_settings` and `org_person` rows inside `asTenant()`, all at `SYNTHETIC_NOW`. It's idempotent within a database (existing rows are left alone), and it writes directly, because this package can't depend on `@tactus/commands`. Seeding through the command layer is #41's, with the transaction-level operations.
  - `live: [ORG_B]` then moves those orgs from `evaluation` to `live` with `went_live_at = SYNTHETIC_NOW` (#58), the one direction the status trigger allows; a second call is a no-op.
- **Persons:** `SYNTHETIC_OPERATOR` (`…000000000301`), a person with a `platform_operator` row; `PERSON_LINKED` (`…302`), linked in both orgs; `PERSON_UNLINKED` (`…303`), with no OrgPerson. `SYNTHETIC_PERSONS` has their rows.
- **Orgs** (`SYNTHETIC_ORGS`, `SYNTHETIC_ORG_SETTINGS`), both in `evaluation` and reusing `ORG_A` and `ORG_B`:
  - `ORG_A`: slug `org-a`, `America/New_York`, `en-US`, rounding `floor`, partial RSVPs on.
  - `ORG_B`: slug `org-b`, `Europe/London`, `en-GB`, the defaults otherwise.
- **People:** `ORG_A_PEOPLE` (`…0004a1`–`…0004a4`) is four OrgPersons: the first is linked to `PERSON_LINKED`, sharing `name` and `email`; the other three are unlinked, with a mix of filled and empty fields, and one has `overridden_fields: ['phone']`. `ORG_B_PEOPLE` (`…0004b1`, `…0004b2`) is two, the first linked to `PERSON_LINKED`. The arrays are the rows as Drizzle reads them back.
- [src/people.test.ts](src/people.test.ts) covers the tables' constraints and privileges, the link mirror, the read helpers, invariant 44, and `seedOrgs()` itself.

## Product fixtures: structure

[src/fixtures/product/structure.ts](src/fixtures/product/structure.ts), exported from `@tactus/test-db/fixtures`, seeds the structure tables (#31) on top of `seedOrgs()`. It's the base for #32 to #36 and #22's cross-tenant fixtures. Names are generic voice parts.

- `seedStructure(migrator, { assignments? })` runs `seedOrgs()`, then writes each org's ensembles, sections (parents first), seasons, and, unless `assignments: false`, section assignments inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly, so tests can set up states the commands forbid.
- **Ensembles:** each org has the default "Synthetic Chorus" (`ORG_A_ENSEMBLES.chorus`, `ORG_B_ENSEMBLES.chorus`); org A also has "Synthetic Chamber" (`ORG_A_ENSEMBLES.chamber`).
- **Sections** (`ORG_A_SECTIONS`, `ORG_B_SECTIONS`): in each chorus, Soprano, Alto, Tenor, and Bass, with S1/S2, A1/A2, T1/T2, and B1/B2 under them (the ADR-024 shape), with generic colors. Org A's chorus also has Soprano 3 (`s3`) under Soprano, retired at `S3_RETIRED_AT`, and its chamber has two flat sections, Upper and Lower.
- **Seasons** (`ORG_A_SEASONS`, `ORG_B_SEASONS`): "2025-26" (2025-09-01 to 2026-08-31) and "2026-27" (2026-09-01 to 2027-08-31) in each org. `ORG_A_SEASON_STARTS` and `ORG_B_SEASON_STARTS` are where `seasonRange()` puts their starts (and the end of 2026-27) in `America/New_York` and `Europe/London`.
- **Section assignments** (`SYNTHETIC_SECTION_ASSIGNMENTS`), open from the start of 2025-26 unless noted: org A's linked person is in S1 for 2025-26 and moves to S2 at the 2026-27 boundary; the alto is in A1, and in the chamber's Upper from 2026-27; the tenor is in T2; the bass is in the parent section Bass. In org B, the linked person is in T1 and the soprano in S1.
- `SYNTHETIC_ENSEMBLES`, `SYNTHETIC_SECTIONS`, and `SYNTHETIC_SEASONS` are the rows as Drizzle reads them back.
- [src/structure.test.ts](src/structure.test.ts) covers the tables' isolation and constraints, invariants 1, 3, 13, 42, and 45, the cycle trigger (including two concurrent re-parentings), `sectionSubtree()`, `seasonContaining()`, and `seedStructure()` itself.

## Product fixtures: schedule

[src/fixtures/product/schedule.ts](src/fixtures/product/schedule.ts), exported from `@tactus/test-db/fixtures`, seeds event types, productions, and events (#32) on top of `seedStructure()`. Titles are generic.

- `seedSchedule(migrator)` runs `seedStructure()`, then writes each org's event types, productions, and events inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly.
- **Event types** (`ORG_A_EVENT_TYPES`, `ORG_B_EVENT_TYPES`): Rehearsal (tracks attendance, weight 1, `rsvp`), Concert (tracks, 1, `must_attend`), Board (doesn't track, 1, `calendar_only`), and Social (doesn't track, 0, `rsvp`).
- **Productions** (`ORG_A_PRODUCTIONS`, `ORG_B_PRODUCTIONS`), each org's in its default ensemble: `spring` ("Synthetic Spring Concert", `completed`, 2025-26) and `winter` ("Synthetic Winter Concert", `confirmed`, 2026-27). Org A also has `gig` ("Synthetic Gig", `polling`, 2026-27).
- **Events** (`ORG_A_EVENTS`, `ORG_B_EVENTS`): each `spring` and `winter` has four rehearsals (the third, `retreat`, is "Synthetic retreat" with weight override 2) and a public concert with a call time. Org A's `winter` also starts with a cancelled rehearsal (`cancelledRehearsal`) and has an all-day Social from 2026-11-27 to 2026-11-29 (`allDay`); its `gig` has two `tentative` concerts; and `social` is a standalone Social. Org A's zone is `America/New_York` and org B's `Europe/London`.
- `SYNTHETIC_EVENT_TYPES`, `SYNTHETIC_PRODUCTIONS`, and `SYNTHETIC_EVENTS` are the rows as Drizzle reads them back.
- [src/schedule.test.ts](src/schedule.test.ts) covers the tables' coverage, isolation, and constraints, invariant 1, the builders (`effectiveWeight()`, `effectiveInvitationMode()`, spans, anchors, and first events), and `seedSchedule()` itself.

## Product fixtures: taxonomy

[src/fixtures/product/taxonomy.ts](src/fixtures/product/taxonomy.ts), exported from `@tactus/test-db/fixtures`, seeds groups, positions, and role assignments (#35) on top of `seedSchedule()`. Names are generic.

- `seedTaxonomy(migrator)` runs `seedSchedule()`, then writes each org's rows inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly.
- **Groups** (`ORG_A_GROUPS`, `ORG_B_GROUPS`): manual "Chorus emails" and "Social emails" with memberships ranged per season, "Board" from `TAXONOMY_IMPORTED_AT` (the CG-label case), and "Sopranos". Org A also has `expression`, an expression group with `PLACEHOLDER_EXPRESSION`, for constraint tests.
- **Positions** (`ORG_A_POSITIONS`, `ORG_B_POSITIONS`): "Section Leader" (no limit), "Section Coordinator" (`max_holders` 4), and "President" (`max_holders` 1). Org A's Section Leaders change between 2025-26 and 2026-27; its bass coordinates in both seasons and is President.
- **Role assignments:** each org's linked person is the org-wide `org_admin`; every synthetic person is a `member`; a `section_leader` is scoped to "Sopranos"; and a `production_manager` holds the winter production from 2026-27.
- `SYNTHETIC_GROUPS`, `SYNTHETIC_GROUP_MEMBERSHIPS`, `SYNTHETIC_POSITIONS`, `SYNTHETIC_POSITION_HOLDERS`, and `SYNTHETIC_ROLE_ASSIGNMENTS` are the rows (role assignments without the generated `scope_key`).
- [src/taxonomy.test.ts](src/taxonomy.test.ts) covers coverage, isolation, invariant 1, the checks and the manual-only reference, `scope_key`, invariant 3 for all three fact tables (with a concurrent grant), the `activeAt()` read shape, and `seedTaxonomy()` itself.

## Product fixtures: attendance

[src/fixtures/product/attendance.ts](src/fixtures/product/attendance.ts), exported from `@tactus/test-db/fixtures`, seeds RSVPs and attendance (#34) on top of `seedSchedule()`. Notes are synthetic.

- `seedAttendance(migrator)` runs `seedSchedule()`, then writes each org's attendance values, RSVPs, and marks inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly.
- **Values** (`ORG_A_ATTENDANCE_VALUES`, `ORG_B_ATTENDANCE_VALUES`): the reference preset (R2): Present (`present`, 1), Late (`partial`, 0.5, flagged), Partial (`partial`, 0.5), Absent (`absent`, 0), and Excused (`excused`, NULL).
- **Org A's spring production** (completed) has imported RSVPs (`ATTENDANCE_IMPORTED_AT`) and imported marks at each event's end, using every value: the linked person said no to rehearsal 2 and was marked Absent, and was Partial at the weight-2 retreat; the tenor was Absent at rehearsal 2 without saying no (AWOL); the bass has no marks. **The winter production** has members' RSVPs only: yes, `maybe`, a `partial`, and a no. Org B has one Present, one Absent, and one RSVP.
- `SYNTHETIC_ATTENDANCE_VALUES`, `SYNTHETIC_RSVPS`, and `SYNTHETIC_ATTENDANCE` are the rows as Drizzle reads them back.
- [src/attendance.test.ts](src/attendance.test.ts) covers coverage, isolation, invariants 1, 4, 5, 6, and 19 (including a concurrent cancellation), the arithmetic property test, `countedAttendance()`, `recordedAsOf()`, and `seedAttendance()` itself.
- `seedLeave(migrator)` (#117), in the same file, runs `seedAttendance()` and `seedRosters()`, sets each org's `org_settings.leave_attendance_value_id` to Excused, and writes `SYNTHETIC_LEAVES` and `SYNTHETIC_LEAVE_MARKS` (IDs with four-digit suffixes starting `3`). Org A (`ORG_A_LEAVES`): the linked person's approved leave over winter rehearsals 1 and 2 (approved at `LEAVE_APPROVED_AT`), where rehearsal 1 already has her real Late mark, so its only leave mark is rehearsal 2; the tenor's requested leave; and the bass's leave, approved on 10-20 and withdrawn on 10-28. Org B (`ORG_B_LEAVES`): the linked person's approved leave with one leave mark. Reasons are obviously synthetic. [src/leave.test.ts](src/leave.test.ts) covers the table, invariants 1 and 46, the checks, the reason in constraint errors, covered events (including a DST day), `onApprovedLeave()` and `approvedLeaves()` as of an instant (K8), and `seedLeave()` itself.

## Product fixtures: attendance policy

[src/fixtures/product/policy.ts](src/fixtures/product/policy.ts) seeds the cantori-attendance parity scenarios (#62), all synthetic.

- `seedPolicyScenarios(migrator)` runs `seedAttendance()` and `seedRosters()`, then adds org A's "Synthetic Policy Ensemble" (`POLICY_ENSEMBLE`) with one 2026-27 production per scenario (`POLICY_PRODUCTIONS`, `POLICY_EVENTS`: late is free, retreat weighting, at-risk totals, and marked vs. AWOL), people named by role (`POLICY_PEOPLE`), their roster entries, one off-roster override, marks, and RSVPs from before and after their events, one imported. It writes no ladder.

## Product fixtures: rosters

[src/fixtures/product/rosters.ts](src/fixtures/product/rosters.ts), exported from `@tactus/test-db/fixtures`, seeds roster states, entries, and overrides (#33) on top of `seedSchedule()`. IDs use four-digit suffixes starting `1` (`…000000001001`), clear of the other fixtures'.

- `seedRosters(migrator)` runs `seedSchedule()`, then writes each org's rows inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly.
- **States** (`ORG_A_ROSTER_STATES`, `ORG_B_ROSTER_STATES`): the ADR-024 preset, Yes (`on_roster`), Partial (`on_roster`), Maybe (`candidate`), and No (`off_roster`).
- **Entries** (`SYNTHETIC_ROSTER_ENTRIES`), open from each production's season start unless noted. Org A's spring: the linked person and the tenor Yes, the alto No, and the bass Maybe then Yes at `SPRING_ROSTER_CHANGE` (between rehearsals 1 and 2). Winter: the linked person Yes, the alto Partial, the tenor Maybe then Yes at `WINTER_ROSTER_CHANGE` (future-dated at `SYNTHETIC_NOW`), and no entry for the bass. Gig: the linked person Yes, the alto Maybe, the tenor No, and no entry for the bass. Org B: Yes and No in spring, Partial and Maybe in winter.
- **Event overrides** (`ORG_A_ROSTER_EVENT_OVERRIDES`, `SYNTHETIC_ROSTER_EVENT_OVERRIDES`): the Partial alto is off for winter rehearsal 2 (the ADR-024 case); the bass, with no entry, is on for the winter concert; the Maybe alto is on for the gig's first option. Org B's linked person is off for its winter rehearsal 1.
- **Section overrides** (`SYNTHETIC_SECTION_OVERRIDES`): org A's tenor (assigned T2) sings T1 in winter; org B's soprano sings S2 in winter.
- [src/rosters.test.ts](src/rosters.test.ts) covers coverage, isolation, invariant 1, the checks and list checks, invariants 3 and 42 for `roster_entry`, invariant 11 and the cascades, every builder (including the scalar and set forms agreeing on every pair, and composition with a column `at`), and `seedRosters()` itself.

## Product fixtures: auditions

[src/fixtures/product/auditions.ts](src/fixtures/product/auditions.ts), exported from `@tactus/test-db/fixtures`, seeds audition stages and auditions (#36) on top of `seedStructure()`. IDs use four-digit suffixes starting `2` (`…000000002001`). Notes are obviously synthetic (`'synthetic audition note A1'`); tests use `canary()`.

- `seedAuditions(migrator)` runs `seedStructure()`, then writes org A's applicant and each org's stages and auditions inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly.
- **Applicant:** `ORG_A_APPLICANT` is a new unlinked OrgPerson in org A, as an inquiry creates; there aren't enough of #30's unlinked people to cover every category in one season otherwise.
- **Stages** (`ORG_A_AUDITION_STAGES`, `ORG_B_AUDITION_STAGES`): one per category, with Monday-like names: Inquiry, Scheduled, Auditioned, Accepted, Waitlist (`waitlisted`), Rejected (`declined`), and Cancelled (`withdrawn`).
- **Auditions** (`ORG_A_AUDITIONS`, `SYNTHETIC_AUDITIONS`): org A's 2026-27 auditions cover every category across the chorus and the chamber ensemble. The alto's chorus audition is Accepted for A1, with dates and notes; the bass is Scheduled after `SYNTHETIC_NOW`; the applicant is an Inquiry with notes, and also withdrew in 2025-26. Org B's soprano has an Inquiry with notes.
- [src/auditions.test.ts](src/auditions.test.ts) covers coverage, isolation, invariant 1, uniqueness, the same-ensemble voice part, the category list, `auditionStages()` (including that its SQL never mentions `audition_notes`), and `seedAuditions()` itself.

## Product fixtures: custom fields

[src/fixtures/product/custom-fields.ts](src/fixtures/product/custom-fields.ts), exported from `@tactus/test-db/fixtures`, seeds custom fields (#116) on top of `seedOrgs()`. Values are synthetic.

- `seedCustomFields(migrator)` runs `seedOrgs()`, then writes `ORG_A`'s field definitions and sets the values in `ORG_A_CUSTOM_VALUES` inside `asTenant()` at `SYNTHETIC_NOW`. It's idempotent within a database, and it writes directly. `ORG_B` has no fields.
- **Fields** (`ORG_A_CUSTOM_FIELDS`, all on `org_person`; `SYNTHETIC_CUSTOM_FIELDS` has the rows): `voice_range` (`select`, `directory`, member-editable; options `high`, `low`, and retired `mid`), `emergency_contact` (`text`, `sensitive`, `admins`), `buddy` (`person_ref`, `directory`), `joined_on` (`date`, `personal`), and `retired_flag` (`boolean`, retired at `RETIRED_FLAG_RETIRED_AT`).
- **Values** (`ORG_A_CUSTOM_VALUES`): the linked person has `voice_range: 'high'` and the alto as `buddy`; the alto has all four of the other fields, including the retired one. Every other OrgPerson has `{}`.
- [src/custom-fields.test.ts](src/custom-fields.test.ts) covers the table's coverage and constraints, `org_person.custom` and its index, the containment-query plan, and `seedCustomFields()` itself.
