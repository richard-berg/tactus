---
name: tactus-domain
description: Tactus domain vocabulary and the one canonical function for each business rule (roster status, sections, weights, absence points, as-of reads, leave, seasons). Read before writing any code that touches people, productions, events, rosters, RSVPs, attendance, leave, or time.
---

# Tactus domain rules

Two rules matter more than anything else here:

1. **Every business rule has exactly one definition.** It is a function in `@tactus/db` or `@tactus/domain`. Call it; never re-derive the rule inline, even when it looks like "just a WHERE clause". Add or extend the canonical function and its tests if the rule is settled. Escalate unresolved product choices.
2. **Words mean exactly what this file says**, not their everyday meaning. When a spec word isn't here, look it up in `docs/domain-model.md` (grep the heading) before guessing.

## Canonical definitions: call these

| Concept | Function | File |
|---|---|---|
| Is this person expected at this event? Roster status at an event | `effectiveRosterStatuses()`, `effectiveRosterCategory()` | `packages/db/src/queries/rosters.ts` |
| Roster entries at an instant | `rosterEntriesAt()` | same |
| A person's section in a production | `effectiveSections()`, `effectiveSection()` | same |
| A person's section at a standalone event | `eventSections()` | same |
| "This section and everything under it" | `sectionSubtree()` | `packages/db/src/queries/structure.ts` |
| Which season contains a date | `seasonContaining()` | same |
| A season's or local date range's `[from, to)` instants | `seasonRange()`, `dateRangeToInstants()` | `packages/domain/src/structure.ts` |
| Production span, anchor ("the performance"), first event | `productionSpans()`, `productionAnchors()`, `productionFirstEvents()` | `packages/db/src/queries/schedule.ts` |
| An event's weight | `effectiveWeight()` | same |
| Invitation mode (event > production > type) | `effectiveInvitationMode()` | same |
| "Recorded by instant T" (time travel / as-of) | `recordedAsOf()` | `packages/db/src/queries/attendance.ts` |
| Which marks count toward scores | `countedAttendance()` | same |
| Absence points / weighted credit, in SQL | `absencePointsSql()`, `weightedCreditSql()` | same |
| Absence points / weighted credit, in TS | `absencePoints()`, `weightedCredit()` | `packages/domain/src/attendance.ts` |
| Events a leave covers | `leaveCoveredEvents()` | `packages/db/src/queries/leave.ts` |
| "On approved leave as of T" | `approvedLeaves()`, `onApprovedLeave()` | same |
| Replace a time-ranged fact | `replaceFact()` | `packages/db/src/facts.ts` |
| Validate custom-field values | `validateCustomValues()` | `packages/commands/src/custom-fields/validate.ts` |
| Org settings (rounding, RSVP options, leave value) | `getOrgSettings()` | `packages/db/src/people.ts` |
| A policy's audience (login access, …) | `getPolicyAudience()` | same |
| Who is in an audience | `compileAudience()`, `evaluateAudience()`, `isAudienceMember()` | `packages/audience/src/` |
| New IDs | `uuidv7(ctx.clock)` | `packages/db/src/uuid.ts` |
| The command's tenant | `tenantOf(ctx)` | `packages/commands/src/people/profile.ts` |

## Vocabulary

- **Person vs OrgPerson.** A Person is a global login identity. An **OrgPerson** is the org's record of someone. Every org-scoped table references `org_person`, **never** `person`. Alumni, applicants, and hired players are OrgPersons; many have no Person (`person_id` NULL).
- **Org** is two tables: the global `org` row (slug, name, region, time zone, locale, `status` = `evaluation` | `live`) and the tenant `org_settings` row (org-controlled settings). `status` only moves evaluation → live.
- **Ensemble → Section** (hierarchical: S1 and S2 under Soprano). **Season**: inclusive local dates `starts_on`..`ends_on`. **Production**: belongs to one ensemble and one season, and has a state machine (`proposed → polling → confirmed → completed`, plus `cancelled`). **Event**: belongs to a production, or is *standalone* (`production_id` NULL).
- **Production dates are derived, never stored.** The *span* is the earliest event start to the latest event end, cancelled events included. The *anchor* is the last non-cancelled event.
- **Roster state vs category.** Orgs name their own roster states ("Yes", "Maybe", …). Each maps to a fixed **category**: `candidate`, `on_roster`, or `off_roster`. **Code keys off the category, never the name.** The same goes for attendance values: org-named, each with a fixed category of `present`, `partial`, `absent`, or `excused`.
- **Roster state exists only on productions.** Standalone events have no roster.
- **Expected** at an event means the effective roster category, evaluated at the event's `starts_at`, is `on_roster`. A per-event override (RosterEventOverride) wins over the production entry. Candidates are never expected.
- **Credit vs points.** An attendance value's *credit* is in `[0, 1]`; NULL means "not counted at all". *Absence points* = (1 − credit) × event weight, rounded per the org's `absence_rounding`. They're opposite directions; don't mix them up.
- **Decimals are exact strings** (`'0.5'`, `'2.00'`), never JS numbers. Use the scaled-integer helpers in `@tactus/domain` or SQL `numeric`.
- **Unmarked**: an expected person with no mark at a *past* event counts as absent and is flagged `unmarked`.
- **Marked vs AWOL**: an absence is *marked* if the person RSVP'd `no` before the event started, or the RSVP came from an import. Otherwise it's *awol*.
- **RSVP** is intent (`yes`, `no`, `maybe`, `partial`, `virtual`). **Attendance** is what happened. One of each per `(org_person, event)`. **Last writer wins** by `recorded_at`. A real attendance mark always beats a leave mark.
- **Leave**: inclusive local dates; status `requested | approved | denied | withdrawn`. Approval writes leave marks (`source = 'leave'`) on covered events. "On leave as of T" uses `approved_at` and `ended_at`, not the current status.

## Time

- Instants are `Temporal.Instant` (UTC), imported from `@tactus/clock`. **Never `Date`, never `Date.now()`, never `new Temporal...` from the global** (lint enforces this). "Now" is `ctx.clock.now()`, read once per command.
- **Local dates** (season, leave, all-day events) are inclusive `YYYY-MM-DD` in the org's (or event's) IANA time zone. They are converted to half-open `[from, to)` instants with `dateRangeToInstants()`.
- **Time-ranged facts** (`valid_during`, half-open, NULL end = open) never overlap for one key. An edit closes the open range and inserts a new row (`replaceFact()`). Never `UPDATE` a fact's start or other columns.
- **Time travel**: a read "as of" a pretend instant hides rows recorded after it, via `recordedAsOf()`; imported RSVPs stay visible at every instant. **Every command refuses while time travel is on.** Read paths use `withReadTransaction()`.

## Data classes and privacy

- Every column is `directory` (anyone in the org may see it), `personal` (the person and admins), or `sensitive` (admins only; never in logs, events, emails, push, ICS, webhooks).
- **Domain event and job payloads hold only IDs, enums, booleans, numbers, instants, and `directoryText()`.** Never names, emails, notes, or free text from a person.
- **Error messages are fixed literals.** Never interpolate an input value into an error, log line, or `CommandRejected` details (details may hold only `directory` values such as IDs).
- Log only through `@tactus/observability`. `custom` (custom-field JSON) is classed `sensitive` as a whole.

## Tenancy

- Every tenant table's key leads with `org_id`. Every foreign key between tenant tables is composite `(org_id, x_id)` (`tenantForeignKey()`).
- RLS fails closed: with no tenant set, reads return nothing. If a query unexpectedly returns zero rows in a test, the tenant isn't set (`setSessionContext()`, `asTenant()`), not "the data is missing".
- An org-A request for an org-B resource returns **404**, not 403.
