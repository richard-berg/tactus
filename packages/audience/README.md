# @tactus/audience

Pure audience semantics (domain model section 5, #37). No database, SQL, HTTP, or
clock reads: callers supply `AudienceContext.now` and an org-scoped
`AudienceCatalog`. Use the injected clock's instant, including a pretend instant
under time travel.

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
is never consulted here.

## Adding an operand

Add the domain schema and inferred type first, including strict bounded slots
and JSON Schema coverage. Then implement positional defaults, structural/catalog
validation, resolved types and resolution here, followed by compilation and
reference-evaluator/fuzz coverage (#38–#39). Update domain-model section 5 and
test each acceptance criterion. Phase 1 operands are deliberately rejected until
their tables and implementations exist.
