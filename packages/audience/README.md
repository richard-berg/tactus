# @tactus/audience

Audience semantics and the server-side SQL compiler (domain model section 5,
#37 and #38). Defaults, validation, and resolution remain pure: callers supply
`AudienceContext.now` and an org-scoped `AudienceCatalog`. Nothing reads a clock
or makes HTTP requests. Use the injected clock's instant, including a pretend
instant under time travel.

## Two phases

1. Parse untrusted JSON with `parseAudienceExpression()` from `@tactus/domain`.
   It bounds nesting before Zod recurses, then checks the strict version-1
   contract and structural rules. `validateAudience()` adds catalog, field-type,
   and group re-evaluation checks. Pass `subjectAllowed: true` only for reminder
   rules with a subject production.
2. `resolveAudience()` applies positional time defaults, does calendar math in
   Temporal, resolves production and season references, and expands expression
   groups into a typed `ResolvedAudience`. The SQL compiler (#38) consumes only
   concrete IDs and instant ranges, except `atFact`, which varies per fact.
   SQL text must depend only on the expression's shape, never its values.

`resolveProdRef()` and `resolveSeasonRef()` expose the same reference semantics
for headers, context productions, and other consumers.

## Catalog and failures

The catalog contains tenant-local definitions, sections, groups, custom fields,
seasons, productions, and events. `ensembles` includes even ensembles without
sections or productions, so explicit ensemble references can be validated.
Productions carry `seasonId` for subject-season references. Their `span` includes
cancelled events; their `anchor` is the last non-cancelled event by `(start, id)`.
The loader (#38) uses the existing database helpers for those derived dates.

Load every season needed by relative season references, and every production
in an ensemble used by relative production references. Otherwise the loader may
omit unreachable rows. Never mix tenants in a catalog. People IDs are literal
sets; the compiler restricts results to the org's people under RLS.

Validation returns paths and fixed issue codes, without input values.
Resolution throws `AudienceError`, with a fixed message, code, and path. Retired
fields cannot be saved into new expressions but existing expressions still
resolve them. Sensitive fields are always rejected. Cycles and excessive
expansion are explicit errors, never empty audiences.

## Limits

`AUDIENCE_LIMITS` in `@tactus/domain` is the single definition:

- Depth 12, 200 kind-bearing nodes (including time and range references).
- 50 boolean children, 2,000 unique people IDs.
- 2,000 nodes after group expansion, including explicit/defaulted time nodes.

Stored defaults remain omitted; `applyTimeDefaults()` returns a new tree and is
idempotent. Moving an omitted-time subtree into `performed.where` changes its
default from `now` to `atFact`.

An instant-qualified expression group is re-evaluated at that instant, including
its relative references and event visibility. At a fact, its `now` becomes
`atFact`; explicit absolute dates survive. Relative references, `last` ranges,
and history operands through such a group are rejected. `during` on an
expression group is rejected; manual groups can use it. Materialized membership
is never consulted by evaluation.

## Adding an operand

Add the domain schema and inferred type first, including strict bounded slots
and JSON Schema coverage. Then implement positional defaults, structural/catalog
validation, resolved types and resolution here, followed by compilation and
reference-evaluator/fuzz coverage (#38 and #39). Update domain-model section 5 and
test each acceptance criterion. Phase 1 operands are deliberately rejected until
their tables and implementations exist.

## Database API (#38)

- `loadAudienceCatalog(client, { orgId, expr })`: load only reachable groups and
  field definitions, plus tenant-local structure, positions, and seasons.
  It also accepts `AudienceCatalogReader` (a Drizzle executor's `select` method)
  for command-local validation (#154), retaining the tenant check and the same
  queries without exposing a command's raw connection.
- `compileAudience(resolved, { orgId, now })`: return `{ query, text, params }`.
  `query` is embeddable Drizzle SQL selecting `org_person_id`.
- `evaluateAudience(client, expr, { orgId, now, subject? })`: resolve and run one
  membership statement, returning sorted distinct OrgPerson IDs.
- `isAudienceMember(client, expr, { orgId, now, orgPersonId, subject? })`: restrict
  that statement to one person, live, without consuming user AST depth limits.
- `explainAudience(client, expr, { orgId, now, orgPersonId, subject? })`: explain
  one person's live membership. Returns `null` for missing or foreign people.
- `isInExpressionGroup(client, { orgId, groupId, orgPersonId, at })`: evaluate a
  group's expression live; return false for manual, unknown, and foreign groups.
  Expression errors propagate, so permission callers must fail closed.
- `resolvedShape(resolved)`: the shape-only representation used by invariance
  tests and the later fuzz suite.

Callers own the transaction, tenant setting, and clock. Evaluation first checks
`current_setting('tactus.org_id', true)`; a mismatch throws `tenantMismatch`
before any catalog or membership query. Only `evaluateAudience()` or a caller
already holding the matching tenant may execute compiled SQL. No cross-request
caches or materialized membership reads are used.

The compiler supports people, sections, manual/expression groups, positions,
roles, custom fields, rosters, RSVP/non-response event and production targets,
attendance, and audition stages (#120), and `attendanceScore`, `performed`, and
`atFact` (#119). An `atFact` time outside `performed.where` can only come from a
hand-built resolved tree, and throws `invalidTree`.

## Why a person matched (#86)

Use `explainAudience` inside an authorized read transaction. Check current
permissions to inspect **every** operand for this person, even for a historical
evaluation. A boolean result may reveal personal information. Keep results
request-local and out of diagnostics. There is no new public endpoint.

The compiler evaluates each operand once for the selected person in a single
statement after catalog resolution. The same SQL predicates drive ordinary
membership and explanations. As with attendance conditions (#378), `matched`
gives the root answer and `leaves` gives each operand's own `matched` value in
depth-first input order, before negation. Every branch is represented. For
`A OR NOT B`, answers `false, false` yield a root match. An expression group
or a `performed` history filter is one operand. Neither group definitions,
per-production details nor custom field values are returned.

[Postgres tests](src/explain.test.ts) cover tenant refusal and recovery,
half-open section and group membership, rates, attendance categories and
mark visibility. [Compiler tests](src/compile.test.ts) cover bound parameters
and stable SQL across the existing operand catalog. Version 1 still rejects
Task and Engaged until their models and evaluation rules are implemented.
Consecutive absences and mandatory-event conditions remain with #378.

## History operands (#119)

Domain model section 5 defines both. Neither restates a rule:

- `attendanceScore` sums `@tactus/db`'s `policyScores()` over
  `attendanceScoreEvents()`. `policyScores()` is built on #62's `policyFacts()`,
  so it agrees with the attendance policy. The catalog carries the org's
  `absenceRounding`, bound as a value.
- `performed` counts productions joined to `productionAnchors()`, checks
  `effectiveRosterCategory()` at the anchor, and compiles `where` in a scope
  whose `fact` holds correlated columns: `anchor`, `anchorEventId`,
  `productionId`, and `ensembleId`.

An operand supports `atFact` by using `scope.fact`, never a bound value:
`timePredicate(column, time, path, scope.fact)` for time-ranged facts,
`evaluationTime(node.evalAt, path, scope)` for visibility, or a builder that
takes the production (as `inSection` does with `effectiveSection()`). Reading
`scope.fact` when there is none must throw `invalidTree`.

The catalog loads every production's season, span, and anchor through the shared
database builders, referenced event IDs, and roster/attendance definitions.
Visibility uses `recordedAsOf()`, including the imported-RSVP exemption through
aliases. Production RSVP targets exclude cancelled/calendar-only events;
`upcoming` is strictly after the resolved evaluation instant. Every all/any form
requires a nonempty eligible event set. Rosters ignore event overrides; attendance
includes leave marks; an omitted audition season searches every season. Private
RSVP, attendance, and audition notes are never selected. The five pipeline
presets come from `PIPELINE_PRESETS` in `@tactus/domain` (#65). A live pipeline
read can override the default ensemble for implicit relative references.

## Materialized membership and the group DAG (#40)

`audience_member` holds each expression group's members "now", and `audience_refresh` says how its
last refresh went. Manual groups have no rows there.

- `assertAcyclicGroups(tx, ctx, { groupId, expression })` throws `GroupCycleError` (with the
  `cycle` of group IDs) if the change would let expression groups reach a cycle from that group.
  Every reference counts, including inside `not` and `performed.where`. Manual groups are leaves.
  The same check returns `duringDependents`, the sorted IDs of groups that reference the group
  directly with `during`. These references require the group to stay manual.
- `refreshGroup(tx, ctx, groupId)` evaluates the group at `ctx.now` in a savepoint, writes only
  the difference, and emits `audience.membership_changed` when members change. An `AudienceError`
  keeps the current members and records `failed` with its code.
- `refreshOrgAudiences(tx, ctx)` refreshes every expression group of the org.
- `groupMembers(client, { orgId, groupId, now, live })` returns sorted OrgPerson IDs. `live: false`
  reads `audience_member` (or, for a manual group, its memberships at `now`).

The write functions take a command's transaction; the commands that call them, and the refresh jobs,
are in [`@tactus/commands`](../commands/README.md#expression-groups). All of them, and a live
`groupMembers()`, take `lockAudiences()`, the org's transaction-level advisory lock.

### When to evaluate live

Materialized membership lags up to about 10 seconds after a change, and up to an hour after time
passes; a failed refresh keeps older members. That's fine for lists, reports, and counts.

- **Any instant other than now** (time travel, a past or future date): pass `live: true`.
- **Access decisions** (permission scopes, `login_access`): never read the table. Use
  `isInExpressionGroup()` or `isAudienceMember()`, and fail closed.

## SQL security contract

1. One membership statement selects from the org's OrgPersons, ordered by ID.
2. Every operand is a never-NULL predicate (`exists` or `coalesce(..., false)`).
   NOT is exactly the complement inside that universe, including unset fields.
3. Every table reference explicitly filters its tenant, in addition to forced
   RLS, and relationship joins include the tenant. The same tenant ID is bound
   separately at each occurrence, as approved by the operator for #38; no
   hard-coded `$1` fragments can break embedding into a larger statement.
4. Construct SQL only with `sql` templates, table/column objects, shared database
   query builders, compiler-generated `alias()` names, and `sql.join()`. Never
   use `sql.raw()`, `sql.identifier()`, or concatenate input into SQL text.
   The former raw-SQL lint exemption is removed.
5. Bind every input literal with an explicit cast. Bind arrays through
   `sql.param(array)` as one parameter; encode instants with `encodeInstant()`.
6. Text depends only on shape. Null references and empty ranges are bound as
   null inside the same fragments, not compiled into different SQL.
7. Instant facts use `activeAt()`; ranges test a non-null start and overlap with
   a half-open `tstzrange`. `timePredicate()` is the common compiler helper.

Custom-field access binds the immutable key. Comparisons guard the JSON type;
numeric casts use CASE because PostgreSQL may reorder AND conditions. Dates
compare ISO text with C collation, without a throwing date cast. Text contains
uses case-insensitive `strpos`, not LIKE. `isSet` excludes absent keys, JSON null,
empty strings, and empty arrays; `neq` also requires a set value.

New operands take an `OperandScope` (`person` SQL and optional correlated fact
anchor/production/ensemble SQL), use `timePredicate()` and existing database
builders, and add exact SQL snapshots, literal-invariance tests, tenant checks,
and complement tests.

## Replaying the audience tests

Run `pnpm --filter @tactus/audience exec vitest run src/compiler-fuzz.test.ts src/equivalence.test.ts` in the normal test environment with the disposable PostgreSQL test service available. The first file can run without Postgres. The second builds two synthetic organizations in a fresh database.

The default seed is `394121`. To reproduce a failure, set `AUDIENCE_FUZZ_SEED` to the seed in the fast-check report and rerun the command. Keep the same run count for replay. To explore more cases, set `AUDIENCE_FUZZ_RUNS` to a larger positive integer such as `10000`. It applies to every property. The failure report includes the shrunk arguments. Save each confirmed counterexample as a named regression.

An operand is complete only when both the generator and the independent reference cover it. Add its valid forms and shape-preserving literal substitutions in `src/testing/arbitraries.ts`. Add its semantics directly from the domain model in `src/testing/reference.ts`, extending `world.ts`, `overlay.ts` and `instants.ts` for any extra facts or boundaries. Keep compiler code out of the reference. Include the operand in the coverage assertions in `src/equivalence.test.ts`.
