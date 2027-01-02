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
    const orgId = tenantOf(ctx); // from '../people/profile.ts'; never `ctx.orgId!`
    await tx.insert(thing).values({ orgId, id, name: input.name });
    await tx.emit({ type: 'thing.created', thingId: id });
    return { id };
  },
});
```

- **`authorize` is required.** For org commands use `operatorOr(capability, target)` with the affected resource and the command's wall-clock instant. Use `operatorOrCheck` for multiple assertions or self-service so they share one checker. See [directory.ts](src/permissions/directory.ts), [schedule.ts](src/permissions/schedule.ts) and [participation.ts](src/permissions/participation.ts). Each checks the platform operator first. The [registry test](src/permissions/directory.test.ts) requires an explicit policy for every command. Add a valid execution case alongside its policy expectation.
- For partial updates with a row ID, use [`patchOf()`](../domain/src/patch.ts) in the domain schema. The input must include at least one recognized field besides the ID. An explicit `undefined` counts as omitted. A nullable field can be cleared with `null`.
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
5. It takes a connection and begins a transaction. Only org commands declaring `wipeIsolation: true` start at `REPEATABLE READ`, so the data and history deletes share a snapshot. Other commands retain the database default. It calls `setSessionContext()` with the tenant, actor, request ID, and that instant.
6. It runs `authorize` (skipped for a `system` actor whose purpose the command lists), then `handler`.
7. If an `org` command wrote anything but emitted nothing, and doesn't set `allowNoEvent`, it throws `CommandWithoutEventError`.
8. It commits and returns the handler's result.
9. On any error it rolls back (destroying the connection if the rollback fails) and rethrows. A unique violation becomes `CommandConflictError` (constraint name only); an exclusion violation becomes `CommandRejected('fact_overlap')`. A handler that wants a domain code for a particular constraint, such as `slug_taken`, catches it itself with `isUniqueViolation()` (`src/pg-error.ts`); the transaction is aborted either way.

It doesn't retry and logs nothing. Callers (the API's `onError`, the worker) log fixed fields.

Workers can pass `{ signal }` as the fifth argument. If the signal aborts during the transaction, the runner revokes the handler's database access and discards its connection. A suspended handler can no longer write when it resumes. The final cancellation check happens immediately before sending `COMMIT`.

## Errors

Every message is a fixed literal, and no error carries an input value.

| Class                                           | `code`                     | API problem                                                          |
| ----------------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `TimeTravelActiveError`                         | `time_travel_active`       | 409 `time-travel-read-only`                                          |
| `CommandInputError`                             | `invalid_input`            | 422 `validation-failed`, `errors[].pointer` under `/body`            |
| `CommandForbidden`                              | `forbidden`                | 403 `forbidden`                                                      |
| `CommandNotFound`                               | `not_found`                | 404 `not-found`                                                      |
| `CommandRejected(code, { status?, problemDetails?, details?, cause? })`  | a snake_case domain code   | 409 or 422 `command-rejected`, with `code` and optional `details`    |
| `CommandConflictError`                          | `conflict`                 | 409 `command-rejected`, `code: 'conflict'`                           |
| `CommandWithoutEventError`, `CommandMisuseError` | (bugs)                    | 500 `internal-error`                                                 |

Only `problemDetails` is sent to clients as `details`. It may hold only JSON-valued `directory` data, such as IDs. Inherited `details` and `cause` are internal diagnostics subject to redaction.

## Read paths: `withReadTransaction(pool, ctx, fn)`

It runs `fn` with a Drizzle database in a `REPEATABLE READ` transaction with the session context set. All reads share one snapshot, so a concurrent cancellation can't leave a rehearsal in the attendance policy's event list while removing its absence points. Pass the full `TimeContext` from the request, or build it with `timeContext(wallClock, null)` for a live command or job. The transaction sets `tactus.now` from `ctx.wallClock`. Under time travel it is also `READ ONLY`.

Workers can pass an abort signal as the fourth argument to interrupt a blocked read and discard its connection.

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
- **Who may build one.** Only `@tactus/commands/system` exports `systemActor()`. In `apps/api/src/`, only the worker entrypoint (`worker.ts`, #156) may import that subpath, and no file may write the literal `kind: 'system'`; a structure test there enforces both. Job handlers get their actor from the job context (`JobContext.run()`, in `@tactus/commands/jobs`, which only the worker may import). A request can never carry a `system` actor (invariant 43).
- **A system actor needs a request ID**, like `anonymous`; `SessionContext` makes leaving it out a type error. Jobs and scripts mint one per run.
- **Limit.** The structure test stops bugs, not a compromised app process, which could call `systemActor()` from anywhere in its own code. The audit trail still records every write's purpose.

## Jobs

Commands enqueue jobs in their own transaction (ADR-005, C4), so a job exists exactly when the change that caused it commits. The [worker](../../apps/api/README.md#the-worker) runs them (#156).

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

- **The envelope.** The job's stored payload is a `JobEnvelope`: `{ orgId, actor, requestId, source, payload }`. `orgId` is the current tenant (an `org` command's org, or `forOrg()`'s inside it; `null` for a platform command outside `forOrg()`). The worker takes the job's context from it. The actor is recorded, never used for authorization.
- **Enqueueing is a write.** An `org` command that only enqueues still has to emit an event, or set `allowNoEvent` (invariant 41).

### Handlers and crons (#156)

```ts
import { defineCron, defineTaskHandler } from '@tactus/commands';

export const refreshOrgHandler = defineTaskHandler(refreshOrg, async ({ groupId }, job) => {
  await job.run(refreshGroup, { groupId }); // refreshGroup lists system: ['job.audience.refresh_org']
});

export const nightly = defineCron({
  name: 'audience.refresh_all',
  pattern: '0 7 * * *', // graphile-worker crontab syntax, in UTC
  async handler({ firesAt, backfilled }, job) {
    for (const orgId of orgIds) await job.run(refreshAll, {}, { orgId });
  },
});
```

- **Register them** in `taskHandlers` and `cronHandlers` ([`src/jobs/registry.ts`](src/jobs/registry.ts)). A structure test fails a task without exactly one handler, a handler for an undefined task, a cron outside the registry, names that clash, and a name too long for its `job.<name>` purpose (60 characters at most). `defineCron()` also takes `backfillPeriodMs` (default 0): how far back a restarted worker schedules missed runs.
- **`JobContext`:** `task`, `jobId`, `attempt` (1-based), `maxAttempts`, `orgId`, `requestId`, `source` (the envelope's, or `automation`), `initiator` (the envelope's actor), `clock` (the worker's), `log` (bound to `task`, `jobId`, `requestId`), and `run()`. A cron job has no envelope: `orgId` is `null`, `requestId` is new, `source` is `system`, and `initiator` is its own system actor.
- **`job.run(command, input, { orgId, source }?)`** is `runCommand()` as `systemActor('job.<task>')`, with the job's request ID and source (or `source`). The command must list that purpose in `system`, or it throws `CommandForbidden`: a job never inherits the enqueuer's permissions. A job without an org names one per call; a job with one can't name another (`CommandMisuseError`, `job_org_mismatch`). A platform command runs with no org.
- **Errors.** A handler that throws is logged once with `task`, `jobId`, `requestId`, `attempt`, `errorName`, and a command error's `code`, never the message, stack, or payload. In its place the runner throws an error whose message is just `job failed`, with `errorName` and `code` as properties and no `cause`: graphile-worker stores the message in the job's `last_error`, which has no RLS or audit trail, and a failed query's message quotes every bound value. graphile-worker retries with its backoff up to `maxAttempts`, so a handler must be safe to run again.
- **Invalid payloads.** One that fails the envelope or the task's schema is logged once at `warn` (`task`, `jobId`, `reason: 'invalid_payload'`) and completes: a retry can't fix it.

## Rate limits

[`rate_limit.consume`](src/rate-limit/index.ts) is anonymous platform bookkeeping. It accepts a pseudonymous key, a positive integer capacity and hourly refill, and a positive integer cost up to capacity. One upsert refills the bucket and charges an affordable request. The wall-clock refill anchor advances in whole microsecond steps that produce exact four-decimal token amounts. The stored balance at that anchor can be negative when a charge spends credit earned since then. The effective balance includes all elapsed time up to the request. A denial leaves the anchor untouched. Each charge commits separately from authentication with the same request ID. It writes a global audit row and touches no tenant.

The decision reports `retryAfterSeconds` for a refusal and zero for an allowed charge. `nextChargeSeconds` gives the wait for another request of the same cost, including after a successful charge. Test sends need that wait when the separate rolling limit refuses a send.

## Evaluation mail

`mail_allowlist.add_entry` and `mail_allowlist.remove_entry` use the org administration policy (`admin:write`) and refuse system actors. Adding an existing normalized address returns its original entry. The add command serializes the 50-entry cap check per org. The `mail_allowlist_entry.added` and `mail_allowlist_entry.removed` events carry only `entryId`. Captures belong to the sending command's transaction and event.

[`evaluation.replay_scheduled_run`](src/evaluation/replay.ts) rechecks `admin:write` at the wall clock and rejects system actors. Only the API builds its plan, in a separate read-only transaction. Inject the org mail gate as `replayMailer`. The command captures addressed messages in plan order and emits one `scheduled_run.replayed`, even when there is nothing to capture.

## People and orgs

The people-and-orgs commands (#30) are in [`src/people/`](src/people). Each command's logic is also exported as a transaction-level operation, `(tx, ctx, input) => output`, so #41's seeding and #51's import commit can call several of them in one command; inside a platform command, call the org-scoped ones in `tx.forOrg()`. Inputs are the Zod contracts from `@tactus/domain` (`ProfileFields`, `ProfileFieldsPatch`, `OrgSlug`, `IanaTimeZone`, `LocaleTag`); an operation trusts its caller to have parsed them.

| Type                  | Scope    | Operation             | Input                                                                                                     | `system` purposes                               | Effect and events                                                                                                                                                                                                                                                                                         |
| --------------------- | -------- | --------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person.create`       | platform | `createPerson()`      | `ProfileFields`                                                                                           | `seed.synthetic`, `job.auth.bootstrap_people`   | Inserts a global `person` (email trimmed and lower-cased; no time zone or locale; declined events shown). Returns `{ personId }`. No event: `person` is global. Once #71's `person_email_key` exists, a taken email is `CommandRejected('email_taken')`.                                                     |
| `org.create`          | platform | `createOrg()`         | `{ id?, slug, name, timeZone, locale, homeRegion? = 'us' }`; `id`, if given, a UUIDv7 (F5)                | `seed.synthetic`                                | Inserts the `org` in `evaluation`, then, in `forOrg()`, its `org_settings` with `DEFAULT_ORG_SETTINGS` and `org.created { orgId }`. Returns `{ orgId }`. A taken slug is `CommandRejected('slug_taken', 409)`; a taken ID, `CommandConflictError`.                                                         |
| `org.update`          | org      | `updateOrg()`         | Any of `{ name, timeZone, locale }`, at least one                                                         | none                                            | Changes the tenant's `org` row; `org.updated { changed }` with the column names that changed.                                                                                                                                                                                                             |
| `org.go_live`         | org      | `goLive()`            | `{ confirmSlug }`, 1–40 characters and exactly the org's slug                             | none                                            | Moves the tenant from `evaluation` to `live` and emits `org.went_live { orgId }`; returns `{ wentLiveAt }`. Requires the operator or `admin:write` (C12). Refuses `org_already_live` (409), `confirmation_mismatch` (422), and `go_live_gated` (409, `details.gates` = the unmet gate IDs, R8). |
| `org_settings.update` | org      | `updateOrgSettings()` | Any of the four settings, `helpPositionId` (#35; a position the tenant can't see is `CommandNotFound`), or `leaveAttendanceValueId` (#117; must be `excused`, else `leave_value_not_excused`), at least one | `seed.synthetic`                                | Changes `org_settings`; `org_settings.updated { changed }`.                                                                                                                                                                                                                                               |
| `org_person.create`   | org      | `createOrgPerson()`   | `ProfileFields` plus `custom?` (a `CustomValuesPatch`, #116)                                              | `seed.synthetic`, `import.commit`               | Inserts an unlinked OrgPerson with empty `shared_fields` and `overridden_fields`, and `custom` from `validateCustomValues()` (`{}` without it); `org_person.created { orgPersonId }`. Returns `{ orgPersonId }`.                                                                                       |
| `org_person.update`   | org      | `updateOrgPerson()`   | `{ orgPersonId, patch?: ProfileFieldsPatch, custom?: CustomValuesPatch }`, at least one; a `null` clears an optional field or custom key | `seed.synthetic`, `import.commit`               | Changes the org's copy; `org_person.updated { orgPersonId, changed }` with the shareable fields that changed, plus `custom` if any custom value did (never which). A non-`system` edit (an admin's) also adds the changed shareable fields to `overridden_fields`, linked or not; an import's doesn't. An ID the tenant can't see is `CommandNotFound`. |

- **Authorization.** For person actors, `org.create` and `person.create` remain operator-only. Platform operators may run all commands in this table. Other actors need org-wide `admin:write` for org and settings changes, or `people:write` for OrgPerson changes. Creating an OrgPerson requires org-wide access. Updating and clearing overrides check the affected person, so a scoped membership coordinator may act only within the live group. Missing and foreign targets are `CommandNotFound`. The listed system purposes still work through `runCommand()` (C12, #160).
- **Custom values.** For each key in a create or update, including a null removal, consult the tenant's OrgPerson field definition. Sensitive fields additionally require `admin:write` and `people:read_sensitive` (currently only org admins, with operator bypass). Untouched values do not affect authorization. Personal profile reads still require `admin:read` pending per-field visibility.
- **No change, no write.** The update commands read the row first and, if nothing differs, write nothing and emit nothing, so invariant 41 holds without `allowNoEvent`. They return `{ changed }`.
- **Payloads** carry IDs and field names only, never profile values.
- **Go-live gates (R8, #58).** [`src/people/go-live-gates.ts`](src/people/go-live-gates.ts) lists `GO_LIVE_GATES`, the three #88 features that must ship before any org goes live; the registered `org.go_live` refuses while any is unmet. #88 removes each missing feature from `liveMailReadiness()` in the commit that ships it. Review the evidence for each satisfied gate before merge. `goLive(tx, ctx, input, { gates })` is the operation: only #41's `packages/synthetic` seeding may call it with an empty gate list, and a structure test enforces that.
- **Status guard (#58).** `requireEvaluation(tx)` in [`src/people/lifecycle.ts`](src/people/lifecycle.ts) locks the org row `FOR SHARE` and throws `CommandRejected('org_not_in_evaluation', 409)` for a live org; the wipe (#128, #52) and #126 use it. Taking the lock assigns a transaction ID, so a command that calls it without writing needs `allowNoEvent: true`.

### Linking, sync, and account deletion (#115)

In [`src/people/sync.ts`](src/people/sync.ts), each also exported as an operation. Their inputs (`LinkOrgPersonInput`, `SetSharingInput`, `ClearOverrideInput`, `UpdateProfileInput`, `DeletePersonInput`) are declared there; shared-field lists are normalized to `SHARED_PROFILE_FIELDS` order. "Self" is `selfOnly()`: the actor is a person, and it's the person in question.

Linking, profile edits and account deletion lock the account before changing its org copies. Each writer of an org copy takes the same transaction advisory lock before reading the link, sharing settings and overrides. The next statement sees the previous writer's committed changes. A no-op sharing or override command can release the lock without acquiring a transaction ID (invariant 41).

| Type                         | Scope    | Operation         | Authorize                                            | Effect and events                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | -------- | ----------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `org_person.link`            | org      | `linkPerson()`    | `operatorOnly`, plus `seed.synthetic`                | `{ orgPersonId, personId, sharedFields }`: sets `person_id` and `shared_fields`, and copies the person's value of each shared field the org hasn't overridden (C11). An OrgPerson with an account, or a person already linked in the org (`org_person_person_key`), is `already_linked` (409). `org_person.linked { orgPersonId, personId, sharedFields }`. Phase 1's invite and claim flows call `linkPerson()`. |
| `org_person.set_sharing`     | org      | `setSharing()`    | Self (the OrgPerson's linked person)                 | `{ orgPersonId, sharedFields }` replaces `shared_fields`. Newly shared fields are copied unless overridden; unshared ones keep the org's last copy. `org_person.sharing_changed { orgPersonId, shared, unshared }`; the same set is a no-op. Returns `{ shared, unshared }`.                                                                                                                           |
| `org_person.clear_override`  | org      | `clearOverride()` | Operator or person-scoped `people:write`                | `{ orgPersonId, fields }` removes the overridden ones from `overridden_fields` and re-copies those the person shares. `org_person.override_cleared { orgPersonId, fields }`; none overridden is a no-op.                                                                                                                                                                                                 |
| `person.update_profile`      | platform | `updateProfile()` | Self (`personId` is the actor)                       | `{ personId, patch?, timeZone?, locale?, hideDeclinedEvents? }` updates the `person` row, then, for each org from `orgsOfPerson()` in `forOrg()`, that org's copy of every changed field it shares and hasn't overridden (invariant 47), all in one transaction (C11). `org_person.profile_synced { orgPersonId, changed }` where something changed; nothing otherwise. Returns `{ changed, synced }`. |
| `person.delete`              | platform | `deletePerson()`  | Self, or `operatorOnly`                              | `{ personId }`: in each linked org, in `forOrg()`, sets `person_id = NULL` and `shared_fields = '{}'`, keeping every copied value and `overridden_fields`, with `org_person.unlinked { orgPersonId, reason: 'account_deleted' }`; then deletes the `person` row (the link mirror empties through its trigger). An operator's account is `operator_account` (409). Returns `{ unlinked }`. Invariant 12. |

- **Linking consent (#160).** Until account holders can confirm the link and sharing choices, only a platform operator or the synthetic seed may link an account. Even an empty list of shared fields requires this authorization.
- **Erasure gap.** `person.delete` removes the global row, but the person's old values stay in `global_audit_log`'s `old_row` until the person-purge task (C11).

## Policy bindings

`policy_binding.set` and `policy_binding.clear` (#154) are org commands and
transaction-level operations `setPolicyBinding()` / `clearPolicyBinding()`.
Both accept a platform operator or org-wide `admin:write`.

- Set: `{ policy, audience }`, system purposes `seed.synthetic`, `import.commit`.
  Structural parsing, tenant-local group checks, and full catalog validation
  run before writes. An invalid expression is `invalid_audience` (422) with
  paths/codes only; a foreign or missing group is `unknown_group` (422).
  Sensitive custom fields are rejected. Returns `{ changed }`.
- Clear: `{ policy }`, system purpose `seed.synthetic` only. Clearing
  `login_access` is `required_policy` (409); a missing optional binding is a
  no-op. Returns `{ cleared }`.
- Events contain only the policy name: `policy_binding.set` /
  `policy_binding.cleared`. Identical sets do not update or emit.
- `DEFAULT_POLICY_BINDINGS` in `@tactus/domain` is shared by org creation and
  fixture seeding. Login access and directory listing default to
  `or(hasRole(org_admin), hasRole(member))`; attendance tracking to
  `hasRole(member)`. `org.create` inserts all three in its existing `forOrg()`,
  under the same transaction and `org.created` event.

There is no binding-editing API or UI yet. #144 evaluates login access live for
one person using the wall clock; a missing binding grants nothing.

## Structure

The structure commands (#31) are in [`src/structure/`](src/structure). Each is also exported as a transaction-level operation named after it, so #51's import commit and #41's generator can call several in one command. Inputs are the Zod contracts from `@tactus/domain` (`CreateEnsembleInput`, …, `HexColor`, `IsoDate`, `IsoInstant`). All run in org scope. They require a platform operator or org-wide `admin:write`, except that `section.assign` accepts an operator or `people:write` on the affected person. The create commands and `section.assign` also list `seed.synthetic` (C5). IDs come from `uuidv7(ctx.clock)`, and every create returns its new row's ID (F5).

| Type              | Operation          | Input                                                                                       | Rules (rejection `code`)                                                                                                                                                                                                                                                                                         | Emits                                                                    |
| ----------------- | ------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `ensemble.create` | `createEnsemble()` | `{ name, isDefault? }`                                                                      | The org's first ensemble is the default whatever `isDefault` says. `isDefault: true` clears the previous default in the same transaction. `name_taken`. Returns `{ ensembleId }`.                                                                                                                                  | `ensemble.defined` (`ensembleId`, `name`, `isDefault`, `previousDefaultId`) |
| `ensemble.update` | `updateEnsemble()` | `{ ensembleId, name?, isDefault? }`                                                         | `isDefault: false` on the default is `default_required`; `true` clears the previous default. `name_taken`.                                                                                                                                                                                                         | `ensemble.changed` (`changedFields`, `previousDefaultId`)                |
| `section.create`  | `createSection()`  | `{ ensembleId, name, abbreviation?, color, sortOrder?, parentSectionId? }`                  | A parent in another ensemble is `ensemble_mismatch`. `sortOrder` defaults to one past the last sibling's. `name_taken` (per ensemble). Returns `{ sectionId }`.                                                                                                                                                    | `section.defined`                                                        |
| `section.update`  | `updateSection()`  | `{ sectionId, name?, abbreviation?, color?, sortOrder?, parentSectionId?, retired? }`       | A new parent in another ensemble is `ensemble_mismatch`; the section itself or one under it is `section_cycle`, checked under the ensemble lock before the trigger. `retired: true` sets `retired_at` to the command's instant; `false` clears it. `name_taken`. The ensemble can't change.                         | `section.changed` (`changedFields`)                                      |
| `section.assign`  | `assignSection()`  | `{ orgPersonId, ensembleId, sectionId \| null, at? }` (`at` defaults to the command's instant) | `replaceFact()` at `at`, which splices: later assignments for the key are deleted (C6). `null` only closes the current one. A section in another ensemble is `ensemble_mismatch`; one retired at or before `at` is `section_retired`; `at` inside a closed past assignment is `fact_overlap`. The current section again is a no-op. Returns `{ changed, sectionAssignmentId }`. | `section.assigned` (`fromSectionId`, `toSectionId`, `at`)                |
| `season.create`   | `createSeason()`   | `{ name, startsOn, endsOn }` (ISO dates, inclusive)                                         | `endsOn < startsOn` is `invalid_range` (422). A season sharing any day with another is `season_overlap` (a pre-check; `season_no_overlap` is the backstop). `name_taken`. Returns `{ seasonId }`.                                                                                                                  | `season.defined` (`name`, `startsOn`, `endsOn`)                          |
| `season.update`   | `updateSeason()`   | `{ seasonId, name?, startsOn?, endsOn? }`                                                   | As for create, on the resulting dates.                                                                                                                                                                                                                                                                             | `season.changed` (`changedFields`)                                       |

- **`recordSectionHistory(tx, ctx, { orgPersonId, ensembleId, sectionId, validDuring, existingId? })`** is an operation with no command: it inserts the given, possibly closed, range with `openFact()`, after the same checks as `section.assign` (with `validDuring.from` as the instant), and emits `section.assigned` with `at = validDuring.from`. An overlap fails with `23P01`, which `runCommand()` reports as `fact_overlap`. It returns `{ sectionAssignmentId }`. The people mapping uses `seasonRange()` to cover an imported season. Only [import commits](#import-administration) can supply `existingId` for a correction. An identical range returns `unchanged: true` without emitting an event.
- **An ID the tenant can't see** (another org's, or none) is `CommandNotFound`. Every other rejection is `CommandRejected(code)` with status 409, except `invalid_range` (422). Messages never include input values.
- **No change, no write.** If nothing differs, the update commands and `section.assign` take no row lock, write nothing and emit nothing (invariant 41). Season date edits take a transaction advisory lock per org and season before reading the range so each edit sees the previous committed dates. The fact helpers lock the key's rows, so `section.assign` checks for a no-op before calling them.
- **Payloads** carry IDs, names as `directoryText()`, field names, ISO instants, and ISO dates.

## Custom fields

The custom-field commands (#116) are in [`src/custom-fields/`](src/custom-fields), each also exported as a transaction-level operation. Each requires a platform operator or org-wide `admin:write` (C12). `custom_field.define` also lists `seed.synthetic` and `import.commit` (C5). The inputs for define and update are declared here, not in `@tactus/domain`, because `dataClass` takes `DATA_CLASSES` from `@tactus/db`, which the client-safe domain package can't import.

| Type                  | Operation             | Input                                                                                                    | Rules (rejection `code`)                                                                                                                                                                                                                                                                                         | Emits                                                     |
| --------------------- | --------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `custom_field.define` | `defineCustomField()` | `{ entity, key, label, type, dataClass, visibility, memberEditable, options?, sortOrder? }`               | A key the entity already has, retired or not, is `key_taken` (409). A `sensitive` field that's `members`-visible or member-editable is `sensitive_admins_only` (422). `options` on a type other than `select` or `multi_select` is `options_not_allowed` (422); those default to none. `sortOrder` defaults to one past the entity's last. Returns `{ fieldId }`. | `custom_field.defined` (`fieldId`, `entity`)              |
| `custom_field.update` | `updateCustomField()` | `{ fieldId, label?, visibility?, memberEditable?, addOptions?, retireOptions?, sortOrder? }`, at least one | `entity`, `key`, `type`, and `data_class` have no input. `addOptions` appends (`option_taken`, 409, if the value exists, retired or not); `retireOptions` sets `retired: true` (`unknown_option`, 422, if it doesn't exist). Options are never removed. `options_not_allowed` and `sensitive_admins_only` as for define. Returns `{ changed }`. | `custom_field.updated` (`fieldId`, `changed` column names) |
| `custom_field.retire` | `retireCustomField()` | `{ fieldId }`                                                                                            | Sets `retired_at` to the command's instant. The field keeps its values but takes no new writes. Already retired, it's a no-op. Returns `{ changed }`.                                                                                                                                                              | `custom_field.retired` (`fieldId`)                        |

- **`validateCustomValues(tx, entity, patch, current?)`** ([`src/custom-fields/validate.ts`](src/custom-fields/validate.ts)) loads the tenant's definitions for `entity`, applies `patch` to `current` (default `{}`), and returns the merged values with keys sorted. Every entity with a `custom` column (#32) writes through it, in the command's transaction. Keys the patch doesn't name are kept as they are, retired fields' values included.
  - **Value shapes:** `text` is a string of at most 2,000 characters; `number` a finite number; `date` `YYYY-MM-DD`; `select` an active option value; `multi_select` an array of distinct active option values, stored sorted; `boolean` a boolean; `person_ref` the UUID of an OrgPerson visible in the tenant, stored lower-case.
  - **Removing:** `null` removes a key, as does an empty `multi_select`. Clearing a retired field is allowed.
  - **Rejections** are `CommandRejected('invalid_custom_field', { status: 422, problemDetails: { key, reason } })`, `reason` one of `CUSTOM_VALUE_REJECTIONS`: `unknown_key`, `retired`, `wrong_type`, `unknown_option` (unknown or retired), or `missing_person`. The first bad key in key order is reported; people are looked up only once every value has a valid shape. `problemDetails` never holds a value, which may be `sensitive`.
- **`org_person.create` and `org_person.update`** take `custom` and run it through `validateCustomValues()`, so an invalid patch writes nothing. The update merges only the changed keys in SQL with `customPatch()`, so a concurrent edit to other keys isn't lost. The production and event commands (#32) do the same.
- **An ID the tenant can't see** is `CommandNotFound`. **No change, no write:** update and retire read first and, if nothing differs, write and emit nothing (invariant 41).
- **Payloads** carry IDs, the entity, and column names: never labels, option values, or custom values.

## Schedule

The schedule commands (#32) are in [`src/schedule/`](src/schedule), each also exported as a transaction-level operation named after it, for #51's import commit and #41's generator. Inputs are the Zod contracts from `@tactus/domain` (`CreateEventTypeInput`, …, `EventTiming`, `Weight`). All are org commands. `event_type.create`, `production.create`, `production.transition`, `event.create`, and `event.set_status` also list `seed.synthetic` (C5). Creates return the new row's ID (F5).

- Event types require org-wide `admin:write`. Production creation requires org-wide `schedule:write`. Updates and transitions require `schedule:write` on the production.
- Event creation checks `schedule:write` on the parent production or the org for a standalone event. Edits and status changes check the existing event. Moving an event also checks the destination, including the org when detaching. A transaction advisory lock holds the event's parent stable through the write.
- On production and event creates and updates, sensitive custom keys also require `people:read_sensitive`. The [shared check](src/permissions/custom.ts) uses the tenant's definitions for just the supplied keys, including removals. The handler validates values as usual.

| Type                    | Operation                | Input                                                                                                                                                                     | Rules (rejection `code`)                                                                                                                                                                                                                                                          | Emits                                                                                 |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `event_type.create`     | `createEventType()`      | `{ name, color, tracksAttendance, defaultWeight, defaultInvitationMode }`                                                                                                  | `name_taken`. A weight is a number or decimal string, 0 to 999.99 with at most two decimals, stored exact (`2` → `'2.00'`). Returns `{ eventTypeId }`.                                                                                                                              | `event_type.defined` (`eventTypeId`, `name`)                                          |
| `event_type.update`     | `updateEventType()`      | `{ eventTypeId, …any of the create fields }`                                                                                                                              | `name_taken`.                                                                                                                                                                                                                                                                     | `event_type.changed` (`changedFields`)                                                |
| `production.create`     | `createProduction()`     | `{ ensembleId, seasonId, name, state, invitationModeOverride?, custom? }`                                                                                                  | `state` other than `proposed`, `polling`, or `confirmed` is `invalid_initial_state` (422). `custom` goes through `validateCustomValues()`. Returns `{ productionId }`.                                                                                                               | `production.created` (`ensembleId`, `seasonId`, `name`, `state`)                      |
| `production.update`     | `updateProduction()`     | `{ productionId, ensembleId?, seasonId?, name?, invitationModeOverride? (null clears), custom? }`                                                                        | Never the state. A new ensemble while the production has section overrides is `production_has_section_overrides` (#33).                                                                                                                                                         | `production.changed` (`changedFields`, naming `custom` without its keys)              |
| `production.transition` | `transitionProduction()` | `{ productionId, to, backward? }`                                                                                                                                         | Locks the row, then applies `productionTransition()` (invariant 7): an invalid move is `invalid_transition`; a backward one without `backward: true` is `backward_not_confirmed`. Returns `{ from, to, direction }`.                                                               | `production.state_changed` (`from`, `to`, `direction`)                                |
| `event.create`          | `createEvent()`          | `{ productionId?, eventTypeId, title, timing, location?, status? (default scheduled), public?, weightOverride?, invitationModeOverride?, custom? }`                         | `timing` is `{ allDay: false, startsAt, endsAt, timeZone?, callAt? }` or `{ allDay: true, startDate, endDate, timeZone? }`; the zone defaults to the org's. `invalid_time_zone`, then `invalid_range`, then `invalid_call_time` (all 422). Returns `{ eventId }`.                   | `event.created` (`productionId`, `eventTypeId`, `title`, `startsAt`, `endsAt`, `allDay`, `status`) |
| `event.update`          | `updateEvent()`          | `{ eventId, …any of the create fields but status }`                                                                                                                       | `timing` replaces the whole schedule (an omitted `callAt` means none; an omitted zone keeps the event's) and is checked as on create. A changed start, end, or call time, including through new dates or a new zone, sets `schedule_changed_at` to the command's instant. Making an event with roster overrides standalone is `event_has_roster_overrides` (#33); moving it to another production carries them along. Returns `{ changed, scheduleChanged }`. | `event.changed` (`changedFields`, `scheduleChanged`)                                  |
| `event.set_status`      | `setEventStatus()`       | `{ eventId, status }`                                                                                                                                                     | The current status again is a no-op. Returns `{ changed }`.                                                                                                                                                                                                                      | `event.cancelled` (`productionId`, `from`) for `cancelled`; else `event.changed` (`status`) |

- **Historical productions** (decision 8): call `createProduction()` in `confirmed`, then `transitionProduction()` to `completed`, in one transaction.
- **All-day events** store their dates and the instants `allDayRange()` derives from them in the event's zone; only these commands write them, together. Instants are truncated to microseconds before they're compared, so re-sending the same timing is a no-op.
- **An ID the tenant can't see** (another org's event, production, event type, ensemble, or season) is `CommandNotFound`. Rejection messages never include input values. **No change, no write** (invariant 41).
- **Payloads** carry IDs, names and titles as `directoryText()`, states, statuses, column names, instants, and flags; never `custom` values.
- **#117** amends `event.create`, and `event.update` when the schedule or production changes, to apply approved leaves in the same transaction (`applyApprovedLeaves()`; see [Leave](#leave)).

## Taxonomy

The group, position, and role commands (#35) are in [`src/taxonomy/`](src/taxonomy), each also exported as a transaction-level operation, for #51, #41, and #121. Inputs are the Zod contracts from `@tactus/domain` (`CreateGroupInput`, …, `GrantRoleInput`). All accept a platform operator or an org-wide grant of `admin:write` for `role.*` or `people:write` for the other commands in this table. `group.create`, `group.add_member`, `position.create`, `position.add_holder`, and `role.grant` also list `seed.synthetic` (C5). `at` is an ISO instant that defaults to the command's.

| Type                    | Operation             | Input                                                    | Rules (rejection `code`)                                                                                                                                                                                                                                                       | Emits                                                    |
| ----------------------- | --------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `group.create`          | `createGroup()`       | `{ name, kind?, expression? }`                           | With `kind: 'expression'` and `expression`, makes an expression group (see [Expression groups](#expression-groups)). `name_taken`. Returns `{ groupId }`.                                                                                                                                                                                           | `group.defined` (`name`, `kind`)                         |
| `group.update`          | `updateGroup()`       | `{ groupId, name }`                                      | `name_taken`.                                                                                                                                                                                                                                                                  | `group.changed`                                          |
| `group.add_member`      | `addGroupMember()`    | `{ groupId, orgPersonId, at? }`                          | An expression group is `group_not_manual`. An open membership in effect by `at` is a no-op. Otherwise `replaceFact()` at `at` (later memberships are deleted, C6); `at` inside a closed past one is `fact_overlap`. Returns `{ changed, groupMembershipId }`.                     | `group.member_added` (`at`)                              |
| `group.remove_member`   | `removeGroupMember()` | `{ groupId, orgPersonId, at? }`                          | `closeFact()` at `at`. No open membership is a no-op. Returns `{ changed }`.                                                                                                                                                                                                    | `group.member_removed` (`at`)                            |
| `position.create`       | `createPosition()`    | `{ name, category?, maxHolders? }`                       | `name_taken`. Returns `{ positionId }`.                                                                                                                                                                                                                                         | `position.defined`                                       |
| `position.update`       | `updatePosition()`    | `{ positionId, name?, category?, maxHolders? }`          | Lowering `maxHolders` below the most holders at any instant from now on is `max_holders_exceeded` (checked with the position locked). `name_taken`.                                                                                                                              | `position.changed` (`changedFields`)                     |
| `position.add_holder`   | `addPositionHolder()` | `{ positionId, orgPersonId, at? }`                       | An open holding in effect by `at` is a no-op. Otherwise it locks the position row; if the others' holdings plus this one exceed `max_holders` at any instant from `at` on, `max_holders_exceeded`. Then `replaceFact()`. Returns `{ changed, positionHolderId }`.                | `position.holder_started` (`at`)                         |
| `position.end_holder`   | `endPositionHolder()` | `{ positionId, orgPersonId, at? }`                       | `closeFact()` at `at`. No open holding is a no-op.                                                                                                                                                                                                                              | `position.holder_ended` (`at`)                           |
| `role.grant`            | `grantRole()`         | `{ orgPersonId, role, scopeGroupId?, productionId?, at? }` | A scope that breaks `isValidRoleScope()` (decision 8) is `invalid_role_scope` (422); the group may be manual or expression (X2). The same grant open and in effect by `at` is a no-op returning its ID. Otherwise `replaceFact()`. Returns `{ changed, roleAssignmentId }`.     | `role_assignment.granted` (`role`, `scopeGroupId`, `productionId`, `at`) |
| `role.revoke`           | `revokeRole()`        | `{ roleAssignmentId, at? }`                              | `closeFact()` at `at`. Ending an org-wide `org_admin` needs another open org-wide `org_admin` in effect by `at`, checked with the admin grants locked; otherwise `last_org_admin`. A closed assignment is a no-op.                                                                | `role_assignment.revoked` (`role`, `at`)                 |

- **`recordGroupMembershipHistory(tx, ctx, { groupId, orgPersonId, validDuring, existingId? })`** and **`recordPositionHolderHistory(tx, ctx, { positionId, orgPersonId, validDuring, existingId? })`** are operations with no command, for imported seasons (#56, #121): they insert the given range with `openFact()` (`max_holders` is checked over it), emit the start event, and the end event too if the range is closed. An overlap is `fact_overlap`. They return the row's ID. Only [import commits](#import-administration) can supply `existingId` for a correction. An identical range returns `unchanged: true` without emitting events.
- **An ID the tenant can't see** is `CommandNotFound`. `invalid_role_scope` is 422; every other rejection is 409. **No change, no write.** Commands check for no-ops before taking row locks (invariant 41). `group.add_member` and `group.remove_member` share a transaction advisory lock per org, group, and person before checking for an open membership. When two calls open a membership at the same instant, both return the same ID. Only one inserts the membership and emits the event. Two calls ending that membership also emit just one event.
- **Payloads** carry IDs, names as `directoryText()`, roles, field names, and instants; never a group expression.

## Expression groups

Expression groups (#40) are made by `group.create` and edited by `group.set_expression`, in
[`src/audience/`](src/audience). Both are also transaction-level operations (`createGroup()`,
`setGroupExpression()`). The commands require a platform operator or org-wide `people:write`.

| Type                   | Input                                     | Rules (rejection `code`) | Emits |
| ---------------------- | ----------------------------------------- | ------------------------ | ----- |
| `group.set_expression` | `{ groupId, expression }` (`null`: manual) | `invalid_audience` (422; issue paths and codes), `group_cycle` (the `cycle` of group IDs), `group_has_members`, `group_referenced_during` (409). The same expression is a no-op. | `group.expression_changed` (`kind`), then `audience.membership_changed` |
| `audience.refresh_org` | `{}` | Only the `job.audience.refresh_org` system actor. An unchanged refresh writes nothing. | `audience.membership_changed` |
| `audience.refresh_all` | `{}` (platform) | Only the `job.audience.refresh_all` system actor. Enqueues one refresh per org. | none |

A manual group must stay manual while another expression uses it with `during`. The conflict
lists the IDs of groups containing those references in `problemDetails.groupIds`, once each in
sorted order. Only operators and callers with `people:read` in that org see those IDs.

**The trigger.** After any command that emitted a product event other than
`audience.membership_changed` or `scheduled_run.replayed`, `runCommand()` enqueues `audience.refresh_org` for that org in the
same transaction ([`src/audience/hook.ts`](src/audience/hook.ts)): one job key per org,
`preserve_run_at`, 10 seconds after the command. The `audience.refresh_all` cron runs hourly, at
minute 7.

## Attendance

The RSVP and attendance commands (#34) are in [`src/attendance/`](src/attendance), each also exported as a transaction-level operation, for #51, #121, and #117. Inputs are the Zod contracts from `@tactus/domain` (`CreateAttendanceValueDefInput`, `RecordRsvpInput`, `RecordAttendanceInput`, `Credit`). All are org commands. Value definitions require org-wide `admin:write`. RSVP and attendance check `attendance:write` on the affected person. People can also RSVP for their own linked OrgPerson. Supplying `attendanceNote`, even `null`, additionally requires `attendance:read_sensitive` on that person. `attendance_value_def.create`, `rsvp.record`, and `attendance.record` also list `seed.synthetic` (C5). Every rejection is 409.

| Type                          | Operation                    | Input                                                                                                          | Rules (rejection `code`)                                                                                                                                                                                                      | Emits                                                                                       |
| ----------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `attendance_value_def.create` | `createAttendanceValueDef()` | `{ name, color, sortOrder?, category, credit \| null, flagInDebrief? }`                                         | `name_taken`. A credit is a number or decimal string in `[0, 1]` with at most three decimals. Returns `{ attendanceValueDefId }`.                                                                                               | `attendance_value_def.defined` (`name`, `category`)                                         |
| `attendance_value_def.update` | `updateAttendanceValueDef()` | `{ attendanceValueDefId, …any of the create fields }`                                                           | Changing the category of a value any mark uses is `attendance_value_in_use`; changing its credit is allowed and re-scores history. `name_taken`.                                                                               | `attendance_value_def.changed` (`changedFields`)                                            |
| `rsvp.record`                 | `recordRsvp()`               | `{ orgPersonId, eventId, value, note?, recordedAt?, source? }` (`self` default, `admin`, or `automation`)        | A cancelled event is `event_cancelled`; `partial` or `virtual` while the org hasn't enabled it is `rsvp_value_disabled`. Last writer wins (below). Returns `{ outcome }`.                                                       | `rsvp.changed` (`from`, `to`, `source`, `recordedAt`), or `rsvp.write_superseded`           |
| `attendance.record`           | `recordAttendance()`         | `{ orgPersonId, eventId, attendanceValueDefId, source, attendanceNote?, recordedAt? }` (`admin`, `kiosk`, `qr`) | A type that doesn't track attendance is `event_not_attendance_tracked`; a cancelled event is `event_cancelled` (the guard trigger is the backstop). Last writer wins. Returns `{ outcome }`.                                    | `attendance.recorded` (`from`, `to` as `{ attendanceValueDefId, category }`), or `attendance.write_superseded` |

- **Last writer wins** (`resolveWrite()`, invariant 34): `recordedAt` defaults to the command's instant and is clamped to it. An exact repeat (same value, note, source, and time) is `unchanged` and does nothing. Otherwise the row is locked: a later or equal `recordedAt` applies; an earlier one is `superseded`, changes no row, and emits `*.write_superseded` with its value and time. A real mark always replaces a leave mark, and a leave mark never replaces a real one. A first write inserts with `ON CONFLICT DO NOTHING` and, if it lost a race, resolves against the row that won.
- **Scoring (#185).** When an RSVP value stays the same, the answer's original time and import status still determine whether a visible `no` counts as prior notice. The latest save still controls time-travel visibility and write order.
- **Operations with no command:** `importRsvp(tx, ctx, { orgPersonId, eventId, value, note? })` writes `source = 'import'` at the command's instant, skips the cancelled-event and org-setting checks, and never replaces a non-import RSVP (that write is superseded). `importAttendance(tx, ctx, { orgPersonId, eventId, attendanceValueDefId, attendanceNote? })` writes `source = 'import'` at the event's end (ADR-024). `writeLeaveMark(tx, ctx, { orgPersonId, eventId, attendanceValueDefId, leaveId })` writes `source = 'leave'` with `leave_id = leaveId` (#117), and is a no-op over a real mark. It locks the person's leave before writing. If withdrawal or denial wins the lock, the write is superseded. An approved leave can replace another leave's mark. Every other write sets `leave_id` to NULL, so a real mark replacing a leave mark clears it.
- **Import grids** use `importRsvpCell()` and `importAttendanceCell()` with the same inputs and rules as the import operations above. An applied write returns the ID from the insert or locked update so the batch can avoid a second lookup. For superseded and unchanged writes the operation returns only the outcome, since an unlocked read can go stale.
- **Payloads** never carry `note` or `attendance_note`.

### Attendance policy (#62)

| Type | Operation | Input | Rules (rejection `code`) | Emits |
| --- | --- | --- | --- | --- |
| `attendance_policy.configure` | `configureAttendancePolicy()` | `{ ensembleId, name, scope, windowDays, atRiskThreshold, atRiskCountsProjected, steps }` | Creates the ensemble's ladder, or replaces it and all its steps. `window_days_required`, `window_days_not_allowed`, `too_many_steps` (over 10), and `thresholds_not_increasing` (`details.stepIndex`), all 422. Another org's ensemble is not found. An identical policy does nothing. Returns `{ ladderId, changed }`. | `attendance_policy.configured` (`ladderId`, `ensembleId`, `stepCount`) |

**Effective policy (#377).** `attendance_policy.configure` accepts an optional UTC `effectiveAt` with microsecond precision and `adoptProductionIds` for production-scoped edits. The command defaults to its clock and no explicit adoptions. It locks each selected production, requires membership in this ensemble and refuses completed or cancelled productions. A foreign or wrong-ensemble ID is not found. Scheduling requires an existing ladder so the legacy application cannot see settings prematurely. The first save must apply by the command clock (`initial_policy_must_be_active`). Other rejection codes are `inactive_production`, `adoption_requires_production_scope` and `policy_history_unavailable` (backdating an edit before the initial configuration or migrated baseline). The event can carry the effective instant, version ID and adopted production IDs. Configuration triggers no communication. To compare against one version without writes, pass its `versionId` to the evaluator. Use current read permissions for comparisons too.

It requires a platform operator or org-wide `admin:write` and lists no `system` purpose. The import commit calls `configureAttendancePolicy(tx, ctx, input, 'create_if_missing')`. This transaction-level option checks for an existing policy under the same advisory lock as an admin edit. If a policy exists, the import returns its ID with `changed: false`.

`evaluateAttendancePolicy(tx, { clock, timeTravel, orgId }, { anchorEventId, override?, conditions? })` is read-only: run it inside `withReadTransaction()`. It returns a `PolicyEvaluation` (`@tactus/domain`) for the anchor event's scope, as of `ctx.clock.now()`: each person's points so far, projected points, absences (AWOL or marked, with running totals), step reached, and at-risk status. The evaluator never reads a note or a leave reason. The rules are in [domain model §9](../../docs/domain-model.md#escalation). A cancelled, standalone, or non-tracking anchor is `event_not_counted`. For a cancelled production, only events that started before cancellation count. `production.transition` records the cutoff and clears it on reopening.

### Read-only attendance conditions (#378)

Pass one to ten [conditions](../domain/src/attendance-conditions.ts) to compare proposed steps in a single tenant read. Each person's optional `conditions.results` has one result per input in order. Existing scores, step positions, projections and at-risk status are unchanged. The read saves no configuration and initiates no actions.

```ts
const conditions: AttendanceCondition[] = [
  {
    kind: 'and',
    of: [
      { kind: 'absencePoints', op: 'gte', n: '2' },
      { kind: 'absences', category: 'awol', mandatoryOnly: true, op: 'gte', n: 1 },
    ],
  },
];
```

Use `and` and `or` with a nonempty `of` array and `not` with one `of` expression. The evaluator applies the [audience](../domain/src/audience/index.ts) comparison operators and bounds across the request (12 levels, 50 children per group, 200 nodes total). Cycles, unknown keys and invalid operands return `invalid_input` at `conditions`. Use decimal strings with up to five fractional places for points and rates and non-negative integers for counts.

| Condition | What it compares |
| --- | --- |
| `absencePoints` | Points so far with org rounding. The evidence lists events with nonzero cost. |
| `rate` | Attendance credit as a fraction from 0 to 1. For 75% use `n: '0.75'`. As in `AttendanceScore`, weights default on. Set `weighted: false` for equal weights. A null credit contributes to neither sum. With a zero denominator every comparison fails and its negation succeeds. |
| `consecutiveAbsences` | Choose `run: 'current'` for the trailing run or `run: 'longest'` for the longest run (earliest on ties). A scored non-absence ends a run. Future events and pending marks at in-progress events have no effect. |
| `absences` | Choose `category` from `any`, `marked`, `awol` or `unmarked`. An unmarked absence can be either marked or AWOL depending on RSVP notice. Set `mandatoryOnly: true` to count only absences at events with effective invitation mode `must_attend`. |

For each result, `matched` gives the root decision. Traverse its `leaves` in depth-first input order, including branches that failed. Each leaf gives its own `matched` flag and a zero-based `evidenceIndex` into that person's `conditions.evidence`. The entry gives the exact numerator and denominator (1 for counts and points) and contributing event IDs in event order. A shared measure has a single entry even when compared to multiple thresholds. Evidence is `directory` and contains no notes or free text.

## Leave

The leave commands (#117) are in [`src/leave/`](src/leave), each also exported as a transaction-level operation (`requestLeave()`, `approveLeave()`, `denyLeave()`, `withdrawLeave()`), for #121 and #41. Inputs are `RequestLeaveInput` and `LeaveIdInput` from `@tactus/domain`. All are org commands. People may request leave with a reason and withdraw it for their own linked OrgPerson. Other requests and withdrawals, and every approval or denial, require `attendance:write` on the person taking leave. Supplying another person's `leaveReason` also requires `attendance:read_sensitive`. `leave.request` and `leave.approve` also list `seed.synthetic` (C5). The transition commands lock the leave row first.

| Type             | Operation         | Input                                                              | Rules (rejection `code`)                                                                                                                                                                                                                                                                                                                                 | Emits                                                                                     |
| ---------------- | ----------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `leave.request`  | `requestLeave()`  | `{ orgPersonId, startsOn, endsOn, leaveReason? }` (inclusive ISO dates) | `endsOn < startsOn` is `invalid_range` (422); overlapping the person's requested or approved leave is `leave_overlap` (the exclusion constraint decides). Without required approval it's approved at once, with no approver, as below. Returns `{ leaveId }`.                                                                                           | `leave.requested`, then (auto-approved) as `leave.approve`                                |
| `leave.approve`  | `approveLeave()`  | `{ leaveId }`                                                      | Only from `requested` (`invalid_transition`). The org's leave value must be set and `excused` (locked `FOR SHARE`), else `leave_value_not_configured`. Sets `approved_at` and the approver (the actor's OrgPerson, or `null`), then `writeLeaveMark()` on each covered event (`leaveCoveredEvents()`): a real mark always wins. Returns `{ marksWritten }`. | `attendance.recorded` per mark, then `leave.approved` (`marksWritten`)                    |
| `leave.deny`     | `denyLeave()`     | `{ leaveId }`                                                      | From `requested` or `approved` (`invalid_transition`). Records the actor as the approver. From `approved`, sets `ended_at` and deletes the marks with this `leave_id`. Returns `{ marksRemoved }`.                                                                                                                                                      | `leave.denied` (`marksRemoved`)                                                           |
| `leave.withdraw` | `withdrawLeave()` | `{ leaveId }`                                                      | As `leave.deny`, without an approver.                                                                                                                                                                                                                                                                                                                    | `leave.withdrawn` (`marksRemoved`)                                                        |

- **`applyApprovedLeaves(tx, ctx, eventId)`** writes leave marks on an event for every approved leave that now covers it; `event.create` calls it, and `event.update` when the schedule or production changes (decision 5). A mark the event already has stays, even if it no longer overlaps a leave. Without a usable leave value it writes nothing rather than failing the event command.
- **Payloads** hold `leaveId`, `orgPersonId`, the resulting `status`, and counts: never the reason (`sensitive`) or the dates (`personal`). `leaveReason` is redacted by key in logs, and the exclusion violation (whose Drizzle error quotes the insert's parameters, the reason included) becomes a plain `leave_overlap`. [`src/leave/leave.test.ts`](src/leave/leave.test.ts) checks each path with canaries.
- **Settings:** `org_settings.update` takes `leaveAttendanceValueId` (another org's is `CommandNotFound`; one that isn't `excused` is `leave_value_not_excused`, 422), and `attendance_value_def.update` refuses to change the configured value's category (`attendance_value_in_use`).
## Rosters

The roster commands (#33) are in [`src/rosters/`](src/rosters), each also exported as a transaction-level operation (`createRosterStateDef()`, `updateRosterStateDef()`, `setRosterState()`, `setRosterEventOverride()`, `setRosterSectionOverride()`), for #51's import commit, #132, #121, and #41. Inputs are the Zod contracts from `@tactus/domain` (`CreateRosterStateDefInput`, …, `SetRosterSectionOverrideInput`). All are org commands. State definitions require org-wide `admin:write`. State and override changes require `rosters:write` on the production. An event override resolves its production under the same lock as event moves. All but `roster_state_def.update` also list `seed.synthetic` (C5). Every rejection is 409.

| Type                          | Operation                    | Input                                                                                      | Rules (rejection `code`)                                                                                                                                                                                                                                                                                    | Emits                                                                                       |
| ----------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `roster_state_def.create`     | `createRosterStateDef()`     | `{ name, color, sortOrder?, category }`                                                    | `name_taken`. `sortOrder` defaults to one past the last. Returns `{ rosterStateDefId }`.                                                                                                                                                                                                                    | `roster_state_def.defined` (`name`, `category`)                                             |
| `roster_state_def.update`     | `updateRosterStateDef()`     | `{ rosterStateDefId, …any of the create fields }`                                          | Changing the category of a state any entry uses is `roster_state_in_use` (decision 7): the row is locked `FOR NO KEY UPDATE` before the check, and `roster.set_state` locks it `FOR SHARE`, so a first use can't race past it. `name_taken`.                                                                 | `roster_state_def.changed` (`changedFields`)                                                |
| `roster.set_state`            | `setRosterState()`           | `{ orgPersonId, productionId, rosterStateDefId \| null, at? }` (`at` defaults to the command's instant) | `replaceFact()` at `at`, which splices: later entries for the key are deleted (C6). `null` only closes the current entry. `at` inside a closed entry is `fact_overlap`. An open entry with the same state from `at` or earlier is a no-op. Returns `{ changed, rosterEntryId }`.                             | `roster_entry.state_changed` (`from`, `to` as `{ rosterStateDefId, category } \| null`, `at`) |
| `roster.set_event_override`   | `setRosterEventOverride()`   | `{ orgPersonId, eventId, category \| null }` (`on_roster` or `off_roster`)                  | A standalone event is `event_not_in_production`. `null` removes it. The same value is a no-op. Returns `{ changed }`.                                                                                                                                                                                       | `roster_event_override.changed` (`productionId`, `from`, `to`)                              |
| `roster.set_section_override` | `setRosterSectionOverride()` | `{ orgPersonId, productionId, sectionId \| null }`                                          | A section outside the production's ensemble is `section_not_in_ensemble` (the foreign key is the backstop, invariant 11). `null` removes it. The same value is a no-op. Returns `{ changed }`.                                                                                                              | `production_section_override.changed` (`fromSectionId`, `toSectionId`)                      |

- **`recordRosterHistory(tx, ctx, { orgPersonId, productionId, rosterStateDefId, validDuring, existingId? })`** inserts the given, possibly closed, range with `openFact()` after the same checks, and emits `roster_entry.state_changed` from `null` at `validDuring.from`. An overlap is `fact_overlap`. It returns `{ rosterEntryId }`. #132 writes imported states from the season start, open-ended, and #41 seeds with it. Only the import commit can supply an existing binding. It verifies the person, production and state, returns `unchanged: true` for an identical range and preserves the ID when correcting the range.
- **Lookups for one person** run the `@tactus/db` builders, so there's no second implementation: `getEffectiveRosterStatus(tx, { orgPersonId, eventId, at? })` returns `{ category, rosterStateDefId, source }` or `null` (`at` defaults to the event's start), and `getEffectiveSection(tx, { orgPersonId, productionId })` returns `{ sectionId, source }` or `null`. Any executor works, such as `withReadTransaction()`'s.
- **#32's commands** refuse what the cascades would fail on: `production.update` to a new ensemble while the production has section overrides is `production_has_section_overrides`, and `event.update` making an event with roster overrides standalone is `event_has_roster_overrides`.
- **Payloads** carry IDs, names as `directoryText()`, categories, field names, and instants. The source is the envelope's (C3).

## Auditions

The audition commands (#36) are in [`src/auditions/`](src/auditions), each also exported as a transaction-level operation (`createAuditionStageDef()`, `updateAuditionStageDef()`, `createAudition()`, `updateAudition()`, `setAuditionStage()`), for #51/#56's import commit, #121, and #41. Inputs are the Zod contracts from `@tactus/domain` (`CreateAuditionStageDefInput`, …, `SetAuditionStageInput`). All are org commands. Stage definitions require org-wide `admin:write`. Auditions require `auditions:write` on the applicant. Supplying `auditionNotes`, including a `null` removal, additionally requires `auditions:read_sensitive` on that applicant. `audition_stage_def.create`, `audition.create`, and `audition.set_stage` also list `seed.synthetic` (C5). Every rejection is 409.

| Type                        | Operation                  | Input                                                                                                              | Rules (rejection `code`)                                                                                                                                                                                                         | Emits                                                                                       |
| --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `audition_stage_def.create` | `createAuditionStageDef()` | `{ name, sortOrder?, category }`                                                                                   | `name_taken`. `sortOrder` defaults to one past the last. Returns `{ auditionStageDefId }`.                                                                                                                                       | `audition_stage_def.defined` (`name`, `category`)                                           |
| `audition_stage_def.update` | `updateAuditionStageDef()` | `{ auditionStageDefId, name?, sortOrder?, category? }`                                                             | Changing the category of a stage any audition uses is `audition_stage_in_use` (decision 4): the row is locked `FOR NO KEY UPDATE` before the check, and the audition commands lock their stage `FOR SHARE`. `name_taken`.         | `audition_stage_def.changed` (`changedFields`)                                              |
| `audition.create`           | `createAudition()`         | `{ orgPersonId, ensembleId, seasonId, auditionStageDefId, sectionId?, inquiredAt?, scheduledAt?, auditionNotes? }` | A second audition for the person, ensemble, and season is `audition_exists` (the unique index decides); a voice part in another ensemble is `ensemble_mismatch`. Returns `{ auditionId }`.                                        | `audition.created` (IDs, `sectionId`, and `stage` as `{ auditionStageDefId, category }`)    |
| `audition.update`           | `updateAudition()`         | `{ auditionId, sectionId?, inquiredAt?, scheduledAt?, auditionNotes? }` (`null` clears)                            | As for create. Never the stage. Returns `{ changed }`.                                                                                                                                                                           | `audition.changed` (`changedFields`, which may name `audition_notes` but never carries it)  |
| `audition.set_stage`        | `setAuditionStage()`       | `{ auditionId, auditionStageDefId }`                                                                               | Any move is allowed, including back (a re-inquiry). The same stage is a no-op. Returns `{ changed }`.                                                                                                                            | `audition.stage_changed` (`orgPersonId`, `from`, `to` as `{ auditionStageDefId, category }`) |

- **Sensitive notes.** `auditionNotes` is redacted by key in logs. No event payload has a notes field, rejection messages are fixed, and a unique violation (whose Drizzle error quotes the insert's parameters) becomes a plain `audition_exists`. The notes reach `audit_log`'s `old_row`/`new_row` by design (#27). [`src/auditions/auditions.test.ts`](src/auditions/auditions.test.ts) checks each path with canaries.

## Notifications

With org-wide `comms:write`, `reminder_preset.install` creates a template and a
rule in one transaction. It emits their usual creation events followed by
`reminder_preset.installed` with the preset key and both IDs. A collision on
either name rejects the whole install with `name_taken`.

The `reminder_rule.create`, `.update` and `.delete` commands require org-wide `comms:write`.
Templates still in use cannot be deleted, even if a rule is inactive. Only
`job.notify.org_tick` can run `reminder_rule.run`, `.record_failure` and `.skip`.
See [reminder rules](../notify/README.md#reminder-rules).

`report_schedule.create`, `.update` and `.delete` require admin write access. Pass the registry in `runCommand` options for validation. The `notify.tick` cron alone may run `notify.fan_out_ticks`. Its per-org jobs may run `report_schedule.run`, `.record_failure` and `.skip`. Skips advance the missed-occurrence watermark once per outage. See [report schedules](../notify/README.md#report-schedules).

`message_template.create`, `message_template.update` and `message_template.delete`
require org-wide `comms:write`. Create and update compile the full source against
the current catalog and reject `invalid_template` with issue locations or
`name_taken` on collisions. Updates preserve kind. The events carry only the
template ID and, on creation, kind.

Create and update also return the template in the writing transaction.
`message_template.test_send` requires the same permission. The API injects
`templateTestMail` into `runCommand` separately from the preview request.
The command resolves the session actor's own org address, sends through
`OrgMailer` and emits `message_template.test_sent` with just the outcome
and template ID (null for drafts). The previewed member supplies merge
fields only.

Before rendering, the command takes a transaction-scoped advisory lock
for the org and author. A separate query then sees the last sender's
committed event. Ten `message_template.test_sent` events newer than one
hour ago block another send or capture. The command returns the seconds
until a slot opens without sending mail or emitting an event. The API
also charges a token for each attempt.

A source calls `commitPlannedEmails()` in its authorized command to write
`notifications.committed` and enqueue `notify.deliver_email`. Only the system
purpose `job.notify.deliver_email` can execute `notification_delivery.send`
and `notification_delivery.fail`. Both lock the queued row and emit
`notification_delivery.finished` once on a state change. The worker injects
the gated sender, report access check and Graphile attempt count separately
from the job payload. The access check uses the worker's wall clock after the
delivery locks are held. The command's clock stays frozen for all writes.
See [notification delivery](../notify/README.md#plan-and-commit).

## Extension points

[`src/internal.ts`](src/internal.ts) holds the pre-connect checks, the authorization override, the `CommandTx` operations, and the post-handler hooks (run per org that got events; #40's refresh trigger). #114 registers the `system` opt-in ([`src/system-purposes.ts`](src/system-purposes.ts)) and `enqueue()` ([`src/jobs.ts`](src/jobs.ts)) there, and `run.ts` loads both. The package root doesn't export it, and a structure test fails if anything outside `packages/commands/src/` imports it.

### Pipeline sections (#65)

`pipeline.install_presets` requires `admin:write`. Pass an optional `keys`
array to select among the [five presets](../notify/README.md#next-production-pipeline-65).
Missing keys append in preset order through `createGroup`, including expression
validation and refresh. A name collision rejects the whole batch with
`name_taken` and the key. Exceeding 20 sections rejects with `too_many_sections`.
A real install emits `pipeline.presets_installed` with the new keys and group IDs.

`pipeline.set_sections` requires the same grant. Pass zero to 20 ordered
`{groupId, emphasis}` entries. Duplicate IDs give `duplicate_group`, missing
or foreign IDs give 404. Kept groups retain their preset keys. Removing a
section leaves the group intact. A change emits `pipeline.sections_changed`
with the new ordered group IDs. Both commands skip unchanged configurations.

Both commands return the live `view` alongside the change result and build
it before commit, even on a no-op. An audience that cannot be evaluated
rejects the operation with `invalid_audience` and rolls back all changes.
Only the IDs and preset keys go into the pipeline events.

## Import administration

The org-wide `admin:write` policy covers `import.ensure_profile`, `import.create_source`, `import.update_source`, `import.set_source_secret`, `import.check_source`, `import.delete_source`, `import.start_run`, `import.record_decisions`, `import.reset_decisions`, `import.commit_run` and `import.cancel_run`. Pass the trusted registry from `createImportRegistry` as `CommandContext.imports`. The API stores a fresh secret first and destroys any returned `previousSecretRef` after commit. Never send this internal result to the browser.

When a credential save spans a secret store call, pass the source's connector, configuration and prior reference observed before the call as `expected` to `import.set_source_secret`. The command compares the locked source with that state before attaching a secret or queuing a check. A change of connector, ChoirGenius origin or prior reference returns `invalid_config` (422).

The API passes the observed credential reference, including `null` for an unbound source, as `expectedSecretRef` to `import.delete_source`. A mismatch under the source lock returns `invalid_config` (422). This protects a concurrent save and identifies the secret to check if the API loses the commit acknowledgement.

`import.ensure_profile` rejects preset changes with `run_active` from queueing through commit. Saving the same preset returns the current profile ID without a write or event.

`import.update_source` rejects a change to the ChoirGenius site with `invalid_config` (422) when the source has a secret reference or any imported references. A trailing slash on `baseUrl` preserves the same origin. Admins can still edit the label and `historyFrom` while no run is active. Changing the configuration resets the connection status to `untested`.

Only the matching job purposes can call `import.record_source_check`, `import.mark_fetched`, `import.record_progress`, `import.set_run_status` and `import.record_mapping`. Each `import.commit_batch` requires the dedicated `import.commit` purpose. See the [run lifecycle](../import/README.md#run-lifecycle).

For a [wipe and re-import](../import/README.md#wipe-and-re-import), `import.start_run` requires replay mode, the exact org slug and a prior run that committed or failed after committing a batch. Starting another run without a wipe returns `wipe_required` while such data may remain. Only `job.import.commit` can run `import.wipe_for_run`. It uses repeatable read, checks evaluation status and every anchor’s live login access, and emits `import.org_wiped` from source `import` in the wipe transaction.

An import review kind may register a Zod `valueSet` for rules involving several items. Recording or resetting decisions checks the whole affected set under the run lock, including default values and earlier accepted decisions. Conflicting season edits return `invalid_value` with the request index and roll back together.

`import.record_mapping` refreshes the personal identity picker in the same transaction as review items, leaving unchanged projections alone. `import.record_decisions` checks manual identity links against the locked run’s current cluster keys and revisions. A batch can link several unmatched records to one cluster. Duplicate answers, cycles, chains and links to a skipped target fail atomically. Events and jobs carry only the original IDs and counts.

For an existing external fact binding, the [people mapping](../import/README.md#people-structure-and-taxonomy) passes its `existingId` to `recordSectionHistory`, `recordGroupMembershipHistory` or `recordPositionHolderHistory`. Only `import.commit` may correct that row. The operation checks the tenant, person and target, skips an identical range and replaces a changed range by deleting and calling `openFact` with the same ID. New records still generate their own IDs.
