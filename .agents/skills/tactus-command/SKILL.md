---
name: tactus-command
description: Checklist for adding a write (command) and its domain events in packages/commands and packages/domain. Use whenever a spec changes data, adds an operation that writes, or adds an event type.
---

# Adding a command

Reference: `packages/commands/README.md`, sections "Defining a command", "Errors", and "Adding an event type". Canonical example: `packages/commands/src/people/policy-binding.ts` and its test `policy-binding.test.ts`.

Every write goes through a command; there are no exceptions (imports, seeds, and jobs too).

## Checklist

1. **Input schema** (Zod) next to the command: `export const DoThingInput = z.object({...}); export type DoThingInput = z.infer<typeof DoThingInput>;`. Use domain lists with `z.enum(THINGS)`.
2. **Event(s)** in `packages/domain/src/events/<area>.ts`, named `<entity>.<past_participle>` (`thing.created`), with `defineEvent(type, shape)`. Payload fields: only `z.uuid()`, `z.enum()`, `z.literal()`, `z.boolean()`, `z.number()`/`z.int()`, `z.null()`, `z.iso.datetime()`, `z.iso.date()`, and `directoryText()`. List it in `src/events/index.ts`.
3. **Handler** as an exported function `(tx: CommandTx, ctx: HandlerContext, input) => Promise<Result>`:
   - `const orgId = tenantOf(ctx);` (import from `../people/profile.ts`), never `ctx.orgId!`.
   - IDs: `uuidv7(ctx.clock)`. Now: `ctx.clock.now()`. No other clock.
   - Filter every query by `orgId` as well as relying on RLS.
   - Use the canonical rule functions (skill `tactus-domain`); never re-derive a rule.
   - Reject with `throw new CommandRejected('snake_case_code', { status: 409 | 422, details: { someId } })`. The code is a literal, and `details` holds only IDs or enums.
   - Domain codes for constraints: catch with `isUniqueViolation()` from `src/pg-error.ts`.
   - **No-op**: if nothing changes, write nothing, emit nothing, and return (for example `{ changed: false }`).
   - Emit an event for every real write: `await tx.emit({ type: 'thing.created', thingId: id })`.
4. **Definition:** `export const doThingCommand = defineCommand({ type: 'thing.do', scope: 'org', input: DoThingInput, authorize: …, handler: doThing })`. Use the settled authorization policy, including any org and group scope. Reserve `operatorOnly` for operator commands. Allow system purposes only when explicitly authorized.
5. **Register:** export from `src/<area>/index.ts` and add it to that area's `…Commands` list, which `src/registry.ts` spreads. The structure test fails if you forget.
6. **Tests** in `src/<area>/<thing>.test.ts`: see skill `tactus-tests`. At minimum:
   - The happy path (state plus exactly the expected events).
   - Each rejection code.
   - The no-op.
   - Authorization refusal.
   - Another org's IDs are refused or not found.
   - Being listed in `commands` (`expect(commands).toContain(doThingCommand)`).
7. **Docs:** add the command to its area in `packages/commands/README.md`.
8. `pnpm verify`.
