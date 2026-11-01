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

- **`authorize` is required.** Until the permission checker (#118) lands, product commands use the interim policy their task names, such as #30's `operatorOnly`.
- **The handler** gets a `CommandTx`: a Drizzle database on the command's connection, plus `emit()` and `forOrg()`. `ctx.clock` is a `FixedClock` at `ctx.now`, the command's one instant, so `uuidv7(ctx.clock)`, `tactus.now`, and event times all agree. Never read another clock.
- **`emit(event)`** parses the event with the event union and inserts a `domain_event` row in the current tenant, with the next `seq`.
- **Scopes.** An `org` command runs with `ctx.orgId` as the tenant. A `platform` command runs with no tenant: it may write global rows, and `tx.forOrg(orgId, fn)` runs `fn` with `orgId` as the tenant, then clears it. `forOrg` isn't nestable and isn't allowed in an `org` command. A platform command emits in each org it touches, inside `forOrg`, because `domain_event` is a tenant table.
- **`allowNoEvent: true`** is only for derived or bookkeeping writes, such as #40's refresh status. Otherwise an `org` command that writes must emit (invariant 41).
- **Register it.** Each area exports its commands from `src/<area>/`, and [`src/registry.ts`](src/registry.ts) lists them all in `commands`. A structure test fails if an exported definition is missing, and the invariant-16 test runs over the list.
- **`system` purposes and `tx.enqueue()`** come with #114.

## What `runCommand(pool, ctx, command, input)` does

1. If `ctx.timeTravel` is set, it throws `TimeTravelActiveError` (invariant 16), before parsing the input, taking a connection, or reading the clock.
2. It checks the scope against `ctx.orgId` (`CommandMisuseError`), then runs any internal pre-connect checks.
3. It parses the input. On failure it throws `CommandInputError` with Zod's paths and codes, never its messages, which can quote the input.
4. It reads `ctx.clock` exactly once.
5. It takes a connection, begins a transaction, and calls `setSessionContext()` with the tenant, actor, request ID, and that instant.
6. It runs `authorize`, then `handler`.
7. If an `org` command wrote anything but emitted nothing, and doesn't set `allowNoEvent`, it throws `CommandWithoutEventError`.
8. It commits and returns the handler's result.
9. On any error it rolls back (destroying the connection if the rollback fails) and rethrows. A unique violation becomes `CommandConflictError` (constraint name only); an exclusion violation becomes `CommandRejected('fact_overlap')`.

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

## Extension points

[`src/internal.ts`](src/internal.ts) lets #114 add pre-connect checks, an authorization override (for `system` purposes), and `CommandTx` operations (`enqueue()`). The package root doesn't export it, and a structure test fails if anything outside `packages/commands/src/` imports it.
