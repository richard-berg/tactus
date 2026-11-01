# @tactus/commands

The command layer ([ADR-022](../../docs/technical-design.md#adr-022-time-axis-and-change-history-accepted-2026-10-10), #28). Every write in Tactus goes through `runCommand()`. In one transaction it writes the state change, appends typed domain events, and (through the trigger from #27) writes the audit rows. Server-only: the API and the worker import it; web and mobile never do.

## Defining a command

```ts
import { defineCommand, CommandRejected } from '@tactus/commands';

export const createThing = defineCommand({
  type: 'thing.create', // <area>.<verb>, lower snake case
  scope: 'org', // or 'platform'
  input: z.object({ name: z.string().max(100) }),
  async authorize(tx, ctx, input) {
    // Runs inside the transaction, after the session context is set. Throw CommandForbidden to refuse.
  },
  async handler(tx, ctx, input) {
    const id = uuidv7(ctx.clock);
    await tx.insert(thing).values({ orgId: ctx.orgId!, id, name: input.name });
    await tx.emit({ type: 'thing.created', thingId: id, name: input.name });
    return { id };
  },
});
```

- **`authorize` is required.** Until the permission checker (#118) lands, product commands use the interim policy their task names, such as #30's `operatorOnly` (see [People and orgs](#people-and-orgs)).
- **The handler** gets a `CommandTx`: a Drizzle database on the command's connection, plus `emit()`, `forOrg()`, and `enqueue()`. `ctx.clock` is a `FixedClock` at `ctx.now`, the command's one instant, so `uuidv7(ctx.clock)`, `tactus.now`, and event times all agree. Never read another clock.
- **`emit(event)`** parses the event with the event union and inserts a `domain_event` row in the current tenant, with the next `seq`.
- **Scopes.** An `org` command runs with `ctx.orgId` as the tenant. A `platform` command runs with no tenant: it may write global rows, and `tx.forOrg(orgId, fn)` runs `fn` with `orgId` as the tenant, then clears it. `forOrg` isn't nestable and isn't allowed in an `org` command. A platform command emits in each org it touches, inside `forOrg`, because `domain_event` is a tenant table.
- **`allowNoEvent: true`** is only for derived or bookkeeping writes, such as #40's refresh status. Otherwise an `org` command that writes must emit (invariant 41).
- **Register it.** Each area exports its commands from `src/<area>/`, and [`src/registry.ts`](src/registry.ts) lists them all in `commands`. A structure test fails if an exported definition is missing, and the invariant-16 test runs over the list.
- **`system: [purposes]`** lists the `system` actor purposes the command accepts; see [System purposes](#system-purposes). Most commands have none.
- **`tx.enqueue(task, payload, options)`** enqueues a job in the command's transaction; see [Jobs](#jobs).

## What `runCommand(pool, ctx, command, input)` does

1. If `ctx.timeTravel` is set, it throws `TimeTravelActiveError` (invariant 16), before parsing the input, taking a connection, or reading the clock.
2. It checks the scope against `ctx.orgId` (`CommandMisuseError`), then runs the pre-connect checks: a `system` actor whose purpose the command doesn't list gets `CommandForbidden`.
3. It parses the input. On failure it throws `CommandInputError` with Zod's paths and codes, never its messages, which can quote the input.
4. It reads `ctx.clock` exactly once.
5. It takes a connection, begins a transaction, and calls `setSessionContext()` with the tenant, actor, request ID, and that instant.
6. It runs `authorize` (skipped for a `system` actor whose purpose the command lists), then `handler`.
7. If an `org` command wrote anything but emitted nothing, and doesn't set `allowNoEvent`, it throws `CommandWithoutEventError`.
8. It commits and returns the handler's result.
9. On any error it rolls back (destroying the connection if the rollback fails) and rethrows. A unique violation becomes `CommandConflictError` (constraint name only); an exclusion violation becomes `CommandRejected('fact_overlap')`. A handler that wants a domain code for a particular constraint, such as `slug_taken`, catches it itself with `isUniqueViolation()` (`src/pg-error.ts`); the transaction is aborted either way.

It doesn't retry and logs nothing. Callers (the API's `onError`, the worker) log fixed fields.

## Errors

Every message is a fixed literal, and no error carries an input value.

| Class                                           | `code`                     | API problem                                                          |
| ----------------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `TimeTravelActiveError`                         | `time_travel_active`       | 409 `time-travel-read-only`                                          |
| `CommandInputError`                             | `invalid_input`            | 422 `validation-failed`, `errors[].pointer` under `/body`            |
| `CommandForbidden`                              | `forbidden`                | 403 `forbidden`                                                      |
| `CommandNotFound`                               | `not_found`                | 404 `not-found`                                                      |
| `CommandRejected(code, { status?, details? })`  | a snake_case domain code   | 409 or 422 `command-rejected`, with `code` and optional `details`    |
| `CommandConflictError`                          | `conflict`                 | 409 `command-rejected`, `code: 'conflict'`                           |
| `CommandWithoutEventError`, `CommandMisuseError` | (bugs)                    | 500 `internal-error`                                                 |

`details` may hold only `directory` data, such as IDs.

## Read paths: `withReadTransaction(pool, ctx, fn)`

It runs `fn` with a Drizzle database in one transaction, with the session context set. Under time travel the transaction is `READ ONLY`, so a buggy read path can't write either.

## Adding an event type

Events are defined in `@tactus/domain` (`src/events/`) with `defineEvent(type, shape)`:

- **Names** are `<entity>.<past_participle>` in lower snake case, at most 64 characters, such as `production.created`.
- **The payload rule** is checked when the event is defined. A field may hold only `z.uuid()`, `z.enum()`, `z.literal()`, `z.boolean()`, `z.number()` / `z.int()`, `z.null()`, `z.iso.datetime()` (UTC), `z.iso.date()`, or `directoryText()`, wrapped in any `z.object()`, `z.array()`, `.optional()`, or `.nullable()`. Never `personal` or `sensitive` values: consumers read those from state, through the current permissions.
- **No version column.** A payload may only gain optional fields. A breaking change gets a new type name.
- List the definition in `src/events/index.ts`, so `domainEventSchema` and the uniqueness test include it.

## System purposes

A `system` actor (#114, C5) is a process that isn't a signed-in person: the seeder, an import's commit, a job. It has no ID; it names a **purpose** instead, and every audit row and domain event it writes records it (`actor_purpose`).

```ts
import { systemActor } from '@tactus/commands/system';

const actor = systemActor('seed.synthetic'); // { kind: 'system', purpose: 'seed.synthetic' }
await runCommand(pool, { ...ctx, actor, source: 'system' }, createThing, input);
```

- **Purposes** are dot-separated lower snake case, at most 64 characters: `seed.synthetic` (#41), `import.commit` (#51), and `job.<task name>` for jobs (#156), such as `job.audience.refresh_org`. `systemActor()` and `defineCommand()` throw a `TypeError` on anything else, and the audit trigger refuses it too.
- **Opt in per command.** `defineCommand({ …, system: ['seed.synthetic', 'import.commit'] })`. If the actor is `system` and its purpose isn't listed, `runCommand()` throws `CommandForbidden` before connecting; a command without a list accepts no `system` actor. A listed purpose skips `authorize`: the list is the authorization.
- **Who may build one.** Only `@tactus/commands/system` exports `systemActor()`. In `apps/api/src/`, only the worker entrypoint (`worker.ts`, #156) may import that subpath, and no file may write the literal `kind: 'system'`; a structure test there enforces both. Job handlers get their actor from #156's job context. A request can never carry a `system` actor (invariant 43).
- **A system actor needs a request ID**, like `anonymous`; `SessionContext` makes leaving it out a type error. Jobs and scripts mint one per run.
- **Limit.** The structure test stops bugs, not a compromised app process, which could call `systemActor()` from anywhere in its own code. The audit trail still records every write's purpose.

## Jobs

Commands enqueue jobs in their own transaction (ADR-005, C4), so a job exists exactly when the change that caused it commits. Running them is #156's.

```ts
import { defineTask } from '@tactus/commands';

export const refreshOrg = defineTask('audience.refresh_org', { groupId: z.uuid() });

// In a handler:
await tx.enqueue(refreshOrg, { groupId }, { jobKey: `refresh:${orgId}`, runAt: ctx.now.add({ seconds: 10 }) });
```

- **`defineTask(name, shape)`.** Names are dot-separated lower snake case with at least two parts, at most 128 characters. The payload follows the event payload rule (see [Adding an event type](#adding-an-event-type)), checked when the task is defined, because graphile-worker's tables have no RLS or audit trail. Unknown keys are stripped.
- **`tx.enqueue(task, payload, options?)`** parses the payload with the task's schema, then calls `tactus_enqueue_job()` (see "Jobs" in [`@tactus/db`](../db/README.md#jobs)) on the command's connection with bound parameters. A payload that fails the schema, or an invalid option, throws `CommandMisuseError` (`invalid_job_payload`, `invalid_enqueue_options`), and nothing is enqueued.
- **Options** (`EnqueueOptions`):

  | Option        | Default               | Rule                                                        |
  | ------------- | --------------------- | ----------------------------------------------------------- |
  | `runAt`       | the command's instant | a `Temporal.Instant`; never the database clock              |
  | `jobKey`      | none                  | at most 512 printable ASCII characters                      |
  | `jobKeyMode`  | `replace`             | `replace`, `preserve_run_at`, or `unsafe_dedupe`            |
  | `queueName`   | none                  | at most 128 printable ASCII characters; keep the set small  |
  | `maxAttempts` | 25                    | 1 to 32767                                                  |
  | `priority`    | 0                     | -32768 to 32767; lower runs first                           |

- **The envelope.** The job's stored payload is a `JobEnvelope`: `{ orgId, actor, requestId, source, payload }`. `orgId` is the current tenant (an `org` command's org, or `forOrg()`'s inside it; `null` for a platform command outside `forOrg()`). #156 restores the command context from it, so a job runs with exactly its command's actor.
- **Enqueueing is a write.** An `org` command that only enqueues still has to emit an event, or set `allowNoEvent` (invariant 41).

## People and orgs

The people-and-orgs commands (#30) are in [`src/people/`](src/people). Each command's logic is also exported as a transaction-level operation, `(tx, ctx, input) => output`, so #41's seeding and #51's import commit can call several of them in one command; inside a platform command, call the org-scoped ones in `tx.forOrg()`. Inputs are the Zod contracts from `@tactus/domain` (`ProfileFields`, `ProfileFieldsPatch`, `OrgSlug`, `IanaTimeZone`, `LocaleTag`); an operation trusts its caller to have parsed them.

| Type                  | Scope    | Operation             | Input                                                                                                     | `system` purposes                               | Effect and events                                                                                                                                                                                                                                                                                         |
| --------------------- | -------- | --------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person.create`       | platform | `createPerson()`      | `ProfileFields`                                                                                           | `seed.synthetic`, `job.auth.bootstrap_people`   | Inserts a global `person` (email trimmed and lower-cased; no time zone or locale; declined events shown). Returns `{ personId }`. No event: `person` is global. Once #71's `person_email_key` exists, a taken email is `CommandRejected('email_taken')`.                                                     |
| `org.create`          | platform | `createOrg()`         | `{ id?, slug, name, timeZone, locale, homeRegion? = 'us' }`; `id`, if given, a UUIDv7 (F5)                | `seed.synthetic`                                | Inserts the `org` in `evaluation`, then, in `forOrg()`, its `org_settings` with `DEFAULT_ORG_SETTINGS` and `org.created { orgId }`. Returns `{ orgId }`. A taken slug is `CommandRejected('slug_taken', 409)`; a taken ID, `CommandConflictError`.                                                         |
| `org.update`          | org      | `updateOrg()`         | Any of `{ name, timeZone, locale }`, at least one                                                         | none                                            | Changes the tenant's `org` row; `org.updated { changed }` with the column names that changed.                                                                                                                                                                                                             |
| `org_settings.update` | org      | `updateOrgSettings()` | Any of the four settings, or `helpPositionId` (#35; a position the tenant can't see is `CommandNotFound`), at least one | `seed.synthetic`                                | Changes `org_settings`; `org_settings.updated { changed }`.                                                                                                                                                                                                                                               |
| `org_person.create`   | org      | `createOrgPerson()`   | `ProfileFields` plus `custom?` (a `CustomValuesPatch`, #116)                                              | `seed.synthetic`, `import.commit`               | Inserts an unlinked OrgPerson with empty `shared_fields` and `overridden_fields`, and `custom` from `validateCustomValues()` (`{}` without it); `org_person.created { orgPersonId }`. Returns `{ orgPersonId }`.                                                                                       |
| `org_person.update`   | org      | `updateOrgPerson()`   | `{ orgPersonId, patch?: ProfileFieldsPatch, custom?: CustomValuesPatch }`, at least one; a `null` clears an optional field or custom key | `seed.synthetic`, `import.commit`               | Changes the org's copy; `org_person.updated { orgPersonId, changed }` with the shareable fields that changed, plus `custom` if any custom value did (never which). A non-`system` edit (an admin's) also adds the changed shareable fields to `overridden_fields`, linked or not; an import's doesn't. An ID the tenant can't see is `CommandNotFound`. |

- **Authorization.** Every command's `authorize` is `operatorOnly` ([`src/people/policies.ts`](src/people/policies.ts)): `CommandForbidden` unless the actor is a person with a `platform_operator` row (`isPlatformOperator()` in `@tactus/db`). When #118 lands, the org-scoped commands accept org admins too; `org.create` stays operator-only (C12).
- **No change, no write.** The update commands read the row first and, if nothing differs, write nothing and emit nothing, so invariant 41 holds without `allowNoEvent`. They return `{ changed }`.
- **Payloads** carry IDs and field names only, never profile values.
## Structure

The structure commands (#31) are in [`src/structure/`](src/structure). Each is also exported as a transaction-level operation named after it, so #51's import commit and #41's generator can call several in one command. Inputs are the Zod contracts from `@tactus/domain` (`CreateEnsembleInput`, …, `HexColor`, `IsoDate`, `IsoInstant`). Every one is `scope: 'org'` and authorized by `operatorOnly`; the create commands and `section.assign` also list `seed.synthetic` (C5). No route exposes them until #118 widens them to org members with the capability. IDs come from `uuidv7(ctx.clock)`, and every create returns its new row's ID (F5).

| Type              | Operation          | Input                                                                                       | Rules (rejection `code`)                                                                                                                                                                                                                                                                                         | Emits                                                                    |
| ----------------- | ------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `ensemble.create` | `createEnsemble()` | `{ name, isDefault? }`                                                                      | The org's first ensemble is the default whatever `isDefault` says. `isDefault: true` clears the previous default in the same transaction. `name_taken`. Returns `{ ensembleId }`.                                                                                                                                  | `ensemble.defined` (`ensembleId`, `name`, `isDefault`, `previousDefaultId`) |
| `ensemble.update` | `updateEnsemble()` | `{ ensembleId, name?, isDefault? }`                                                         | `isDefault: false` on the default is `default_required`; `true` clears the previous default. `name_taken`.                                                                                                                                                                                                         | `ensemble.changed` (`changedFields`, `previousDefaultId`)                |
| `section.create`  | `createSection()`  | `{ ensembleId, name, abbreviation?, color, sortOrder?, parentSectionId? }`                  | A parent in another ensemble is `ensemble_mismatch`. `sortOrder` defaults to one past the last sibling's. `name_taken` (per ensemble). Returns `{ sectionId }`.                                                                                                                                                    | `section.defined`                                                        |
| `section.update`  | `updateSection()`  | `{ sectionId, name?, abbreviation?, color?, sortOrder?, parentSectionId?, retired? }`       | A new parent in another ensemble is `ensemble_mismatch`; the section itself or one under it is `section_cycle`, checked under the ensemble lock before the trigger. `retired: true` sets `retired_at` to the command's instant; `false` clears it. `name_taken`. The ensemble can't change.                         | `section.changed` (`changedFields`)                                      |
| `section.assign`  | `assignSection()`  | `{ orgPersonId, ensembleId, sectionId \| null, at? }` (`at` defaults to the command's instant) | `replaceFact()` at `at`, which splices: later assignments for the key are deleted (C6). `null` only closes the current one. A section in another ensemble is `ensemble_mismatch`; one retired at or before `at` is `section_retired`; `at` inside a closed past assignment is `fact_overlap`. The current section again is a no-op. Returns `{ changed, sectionAssignmentId }`. | `section.assigned` (`fromSectionId`, `toSectionId`, `at`)                |
| `season.create`   | `createSeason()`   | `{ name, startsOn, endsOn }` (ISO dates, inclusive)                                         | `endsOn < startsOn` is `invalid_range` (422). A season sharing any day with another is `season_overlap` (a pre-check; `season_no_overlap` is the backstop). `name_taken`. Returns `{ seasonId }`.                                                                                                                  | `season.defined` (`name`, `startsOn`, `endsOn`)                          |
| `season.update`   | `updateSeason()`   | `{ seasonId, name?, startsOn?, endsOn? }`                                                   | As for create, on the resulting dates.                                                                                                                                                                                                                                                                             | `season.changed` (`changedFields`)                                       |

- **`recordSectionHistory(tx, ctx, { orgPersonId, ensembleId, sectionId, validDuring })`** is an operation with no command: it inserts the given, possibly closed, range with `openFact()`, after the same checks as `section.assign` (with `validDuring.from` as the instant), and emits `section.assigned` with `at = validDuring.from`. An overlap fails with `23P01`, which `runCommand()` reports as `fact_overlap`. It returns `{ sectionAssignmentId }`. #56 writes "a SectionAssignment covering that season" with it and `seasonRange()`.
- **An ID the tenant can't see** (another org's, or none) is `CommandNotFound`. Every other rejection is `CommandRejected(code)` with status 409, except `invalid_range` (422). Messages never include input values.
- **No change, no write.** The update commands and `section.assign` read first and, if nothing differs, write, lock, and emit nothing (invariant 41). The fact helpers lock the key's rows, so `section.assign` checks for a no-op before calling them.
- **Payloads** carry IDs, names as `directoryText()`, field names, ISO instants, and ISO dates.

## Custom fields

The custom-field commands (#116) are in [`src/custom-fields/`](src/custom-fields), each also exported as a transaction-level operation. Every one is `scope: 'org'` and authorized by `operatorOnly` until #118 widens them to org admins (C12); `custom_field.define` also lists `seed.synthetic` and `import.commit` (C5). The inputs for define and update are declared here, not in `@tactus/domain`, because `dataClass` takes `DATA_CLASSES` from `@tactus/db`, which the client-safe domain package can't import.

| Type                  | Operation             | Input                                                                                                    | Rules (rejection `code`)                                                                                                                                                                                                                                                                                         | Emits                                                     |
| --------------------- | --------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `custom_field.define` | `defineCustomField()` | `{ entity, key, label, type, dataClass, visibility, memberEditable, options?, sortOrder? }`               | A key the entity already has, retired or not, is `key_taken` (409). A `sensitive` field that's `members`-visible or member-editable is `sensitive_admins_only` (422). `options` on a type other than `select` or `multi_select` is `options_not_allowed` (422); those default to none. `sortOrder` defaults to one past the entity's last. Returns `{ fieldId }`. | `custom_field.defined` (`fieldId`, `entity`)              |
| `custom_field.update` | `updateCustomField()` | `{ fieldId, label?, visibility?, memberEditable?, addOptions?, retireOptions?, sortOrder? }`, at least one | `entity`, `key`, `type`, and `data_class` have no input. `addOptions` appends (`option_taken`, 409, if the value exists, retired or not); `retireOptions` sets `retired: true` (`unknown_option`, 422, if it doesn't exist). Options are never removed. `options_not_allowed` and `sensitive_admins_only` as for define. Returns `{ changed }`. | `custom_field.updated` (`fieldId`, `changed` column names) |
| `custom_field.retire` | `retireCustomField()` | `{ fieldId }`                                                                                            | Sets `retired_at` to the command's instant. The field keeps its values but takes no new writes. Already retired, it's a no-op. Returns `{ changed }`.                                                                                                                                                              | `custom_field.retired` (`fieldId`)                        |

- **`validateCustomValues(tx, entity, patch, current?)`** ([`src/custom-fields/validate.ts`](src/custom-fields/validate.ts)) loads the tenant's definitions for `entity`, applies `patch` to `current` (default `{}`), and returns the merged values with keys sorted. Every entity with a `custom` column (#32) writes through it, in the command's transaction. Keys the patch doesn't name are kept as they are, retired fields' values included.
  - **Value shapes:** `text` is a string of at most 2,000 characters; `number` a finite number; `date` `YYYY-MM-DD`; `select` an active option value; `multi_select` an array of distinct active option values, stored sorted; `boolean` a boolean; `person_ref` the UUID of an OrgPerson visible in the tenant, stored lower-case.
  - **Removing:** `null` removes a key, as does an empty `multi_select`. Clearing a retired field is allowed.
  - **Rejections** are `CommandRejected('invalid_custom_field', { status: 422, details: { key, reason } })`, `reason` one of `CUSTOM_VALUE_REJECTIONS`: `unknown_key`, `retired`, `wrong_type`, `unknown_option` (unknown or retired), or `missing_person`. The first bad key in key order is reported; people are looked up only once every value has a valid shape. `details` never holds a value, which may be `sensitive`.
- **`org_person.create` and `org_person.update`** take `custom` and run it through `validateCustomValues()`, so an invalid patch writes nothing. The update merges only the changed keys in SQL with `customPatch()`, so a concurrent edit to other keys isn't lost. The production and event commands (#32) do the same.
- **An ID the tenant can't see** is `CommandNotFound`. **No change, no write:** update and retire read first and, if nothing differs, write and emit nothing (invariant 41).
- **Payloads** carry IDs, the entity, and column names: never labels, option values, or custom values.

## Schedule

The schedule commands (#32) are in [`src/schedule/`](src/schedule), each also exported as a transaction-level operation named after it, for #51's import commit and #41's generator. Inputs are the Zod contracts from `@tactus/domain` (`CreateEventTypeInput`, …, `EventTiming`, `Weight`). Every one is `scope: 'org'` and authorized by `operatorOnly`; `event_type.create`, `production.create`, `production.transition`, `event.create`, and `event.set_status` also list `seed.synthetic` (C5). No route exposes them until #118. Creates return the new row's ID (F5).

| Type                    | Operation                | Input                                                                                                                                                                     | Rules (rejection `code`)                                                                                                                                                                                                                                                          | Emits                                                                                 |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `event_type.create`     | `createEventType()`      | `{ name, color, tracksAttendance, defaultWeight, defaultInvitationMode }`                                                                                                  | `name_taken`. A weight is a number or decimal string, 0 to 999.99 with at most two decimals, stored exact (`2` → `'2.00'`). Returns `{ eventTypeId }`.                                                                                                                              | `event_type.defined` (`eventTypeId`, `name`)                                          |
| `event_type.update`     | `updateEventType()`      | `{ eventTypeId, …any of the create fields }`                                                                                                                              | `name_taken`.                                                                                                                                                                                                                                                                     | `event_type.changed` (`changedFields`)                                                |
| `production.create`     | `createProduction()`     | `{ ensembleId, seasonId, name, state, invitationModeOverride?, custom? }`                                                                                                  | `state` other than `proposed`, `polling`, or `confirmed` is `invalid_initial_state` (422). `custom` goes through `validateCustomValues()`. Returns `{ productionId }`.                                                                                                               | `production.created` (`ensembleId`, `seasonId`, `name`, `state`)                      |
| `production.update`     | `updateProduction()`     | `{ productionId, ensembleId?, seasonId?, name?, invitationModeOverride? (null clears), custom? }`                                                                        | Never the state.                                                                                                                                                                                                                                                                  | `production.changed` (`changedFields`, naming `custom` without its keys)              |
| `production.transition` | `transitionProduction()` | `{ productionId, to, backward? }`                                                                                                                                         | Locks the row, then applies `productionTransition()` (invariant 7): an invalid move is `invalid_transition`; a backward one without `backward: true` is `backward_not_confirmed`. Returns `{ from, to, direction }`.                                                               | `production.state_changed` (`from`, `to`, `direction`)                                |
| `event.create`          | `createEvent()`          | `{ productionId?, eventTypeId, title, timing, location?, status? (default scheduled), public?, weightOverride?, invitationModeOverride?, custom? }`                         | `timing` is `{ allDay: false, startsAt, endsAt, timeZone?, callAt? }` or `{ allDay: true, startDate, endDate, timeZone? }`; the zone defaults to the org's. `invalid_time_zone`, then `invalid_range`, then `invalid_call_time` (all 422). Returns `{ eventId }`.                   | `event.created` (`productionId`, `eventTypeId`, `title`, `startsAt`, `endsAt`, `allDay`, `status`) |
| `event.update`          | `updateEvent()`          | `{ eventId, …any of the create fields but status }`                                                                                                                       | `timing` replaces the whole schedule (an omitted `callAt` means none; an omitted zone keeps the event's) and is checked as on create. A changed start, end, or call time, including through new dates or a new zone, sets `schedule_changed_at` to the command's instant. Returns `{ changed, scheduleChanged }`. | `event.changed` (`changedFields`, `scheduleChanged`)                                  |
| `event.set_status`      | `setEventStatus()`       | `{ eventId, status }`                                                                                                                                                     | The current status again is a no-op. Returns `{ changed }`.                                                                                                                                                                                                                      | `event.cancelled` (`productionId`, `from`) for `cancelled`; else `event.changed` (`status`) |

- **Historical productions** (decision 8): call `createProduction()` in `confirmed`, then `transitionProduction()` to `completed`, in one transaction.
- **All-day events** store their dates and the instants `allDayRange()` derives from them in the event's zone; only these commands write them, together. Instants are truncated to microseconds before they're compared, so re-sending the same timing is a no-op.
- **An ID the tenant can't see** (another org's event, production, event type, ensemble, or season) is `CommandNotFound`. Rejection messages never include input values. **No change, no write** (invariant 41).
- **Payloads** carry IDs, names and titles as `directoryText()`, states, statuses, column names, instants, and flags; never `custom` values.
- **#117** amends `event.create`, and `event.update` when the schedule or production changes, to apply approved leaves in the same transaction.

## Taxonomy

The group, position, and role commands (#35) are in [`src/taxonomy/`](src/taxonomy), each also exported as a transaction-level operation, for #51, #41, and #121. Inputs are the Zod contracts from `@tactus/domain` (`CreateGroupInput`, …, `GrantRoleInput`). Every one is `scope: 'org'` and authorized by `operatorOnly` until #118 requires `admin:write` for `role.*` and `people:write` for the rest; `group.create`, `group.add_member`, `position.create`, `position.add_holder`, and `role.grant` also list `seed.synthetic` (C5). `at` is an ISO instant that defaults to the command's.

| Type                    | Operation             | Input                                                    | Rules (rejection `code`)                                                                                                                                                                                                                                                       | Emits                                                    |
| ----------------------- | --------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `group.create`          | `createGroup()`       | `{ name }`                                               | Manual groups only (#40 adds expression groups). `name_taken`. Returns `{ groupId }`.                                                                                                                                                                                           | `group.defined` (`name`, `kind`)                         |
| `group.update`          | `updateGroup()`       | `{ groupId, name }`                                      | `name_taken`.                                                                                                                                                                                                                                                                  | `group.changed`                                          |
| `group.add_member`      | `addGroupMember()`    | `{ groupId, orgPersonId, at? }`                          | An expression group is `group_not_manual`. An open membership in effect by `at` is a no-op. Otherwise `replaceFact()` at `at` (later memberships are deleted, C6); `at` inside a closed past one is `fact_overlap`. Returns `{ changed, groupMembershipId }`.                     | `group.member_added` (`at`)                              |
| `group.remove_member`   | `removeGroupMember()` | `{ groupId, orgPersonId, at? }`                          | `closeFact()` at `at`. No open membership is a no-op. Returns `{ changed }`.                                                                                                                                                                                                    | `group.member_removed` (`at`)                            |
| `position.create`       | `createPosition()`    | `{ name, category?, maxHolders? }`                       | `name_taken`. Returns `{ positionId }`.                                                                                                                                                                                                                                         | `position.defined`                                       |
| `position.update`       | `updatePosition()`    | `{ positionId, name?, category?, maxHolders? }`          | Lowering `maxHolders` below the most holders at any instant from now on is `max_holders_exceeded` (checked with the position locked). `name_taken`.                                                                                                                              | `position.changed` (`changedFields`)                     |
| `position.add_holder`   | `addPositionHolder()` | `{ positionId, orgPersonId, at? }`                       | An open holding in effect by `at` is a no-op. Otherwise it locks the position row; if the others' holdings plus this one exceed `max_holders` at any instant from `at` on, `max_holders_exceeded`. Then `replaceFact()`. Returns `{ changed, positionHolderId }`.                | `position.holder_started` (`at`)                         |
| `position.end_holder`   | `endPositionHolder()` | `{ positionId, orgPersonId, at? }`                       | `closeFact()` at `at`. No open holding is a no-op.                                                                                                                                                                                                                              | `position.holder_ended` (`at`)                           |
| `role.grant`            | `grantRole()`         | `{ orgPersonId, role, scopeGroupId?, productionId?, at? }` | A scope that breaks `isValidRoleScope()` (decision 8) is `invalid_role_scope` (422); the group may be manual or expression (X2). The same grant open and in effect by `at` is a no-op returning its ID. Otherwise `replaceFact()`. Returns `{ changed, roleAssignmentId }`.     | `role_assignment.granted` (`role`, `scopeGroupId`, `productionId`, `at`) |
| `role.revoke`           | `revokeRole()`        | `{ roleAssignmentId, at? }`                              | `closeFact()` at `at`. Ending an org-wide `org_admin` needs another open org-wide `org_admin` in effect by `at`, checked with the admin grants locked; otherwise `last_org_admin`. A closed assignment is a no-op.                                                                | `role_assignment.revoked` (`role`, `at`)                 |

- **`recordGroupMembershipHistory(tx, ctx, { groupId, orgPersonId, validDuring })`** and **`recordPositionHolderHistory(tx, ctx, { positionId, orgPersonId, validDuring })`** are operations with no command, for imported seasons (#56, #121): they insert the given range with `openFact()` (`max_holders` is checked over it), emit the start event, and the end event too if the range is closed. An overlap is `fact_overlap`. They return the new row's ID.
- **An ID the tenant can't see** is `CommandNotFound`. `invalid_role_scope` is 422; every other rejection is 409. **No change, no write:** no-ops are found before any lock (invariant 41).
- **Payloads** carry IDs, names as `directoryText()`, roles, field names, and instants; never a group expression.
## Extension points

[`src/internal.ts`](src/internal.ts) holds the pre-connect checks, the authorization override, and the `CommandTx` operations. #114 registers the `system` opt-in ([`src/system-purposes.ts`](src/system-purposes.ts)) and `enqueue()` ([`src/jobs.ts`](src/jobs.ts)) there, and `run.ts` loads both. The package root doesn't export it, and a structure test fails if anything outside `packages/commands/src/` imports it.
