# Tactus — domain model (v0, 2026-10-11)

This is the spec agents build the schema from. Decisions come from "Domain model decisions" in [product-requirements.md](product-requirements.md) and from ADR-004, ADR-017, ADR-022, ADR-023, and ADR-024 in [technical-design.md](technical-design.md). Items marked **Open** need a decision before the affected tables are built.

## Conventions (apply to every table)
- **IDs and tenancy:**
  - IDs are UUIDv7.
  - Every tenant table has `org_id` leading its primary key: `(org_id, id)`.
  - **Foreign keys between tenant tables are composite `(org_id, x_id)`**, so the database itself rejects a reference to another org's row.
- **Time-ranged facts:**
  - They carry `valid_during tstzrange`, half-open `[from, to)`. An open-ended fact has `to = NULL` (infinity).
  - An edit closes the current range and inserts a new row. The only permitted update to `valid_during` is closing an open range, and a guard trigger enforces it (interview, 2026-11-01).
  - **Corrections (interview, 2026-11-01):** a fact may be deleted, to correct a mistake. A new fact that starts before later facts for the same key overrides the future: those later facts are deleted. The audit log keeps them.
  - Ranges for the same key must not overlap: a `btree_gist` exclusion constraint on every supported Postgres version (interview, 2026-11-01; this replaces "`WITHOUT OVERLAPS` on PG18").
  - **Built (2026-11, #29):** each fact table adds the recipe in "Time-ranged facts" in [`packages/db/README.md`](../packages/db/README.md#time-ranged-facts): the `valid_during` shape check, the `<table>_no_overlap` exclusion constraint, and the `fact_guard` trigger. `replaceFact()` splices: facts for the key that start at or after the new fact's start are deleted. `checkTimeRangeCoverage()` reports a fact table missing any of it.
- **History:** every table has an audit trigger (ADR-022). The audit table is append-only.
  - **Built (2026-11, #27):** writes to tenant tables go to `audit_log` (a tenant table under forced RLS) and writes to global tables to `global_audit_log` (unreadable by the app). Each row records the whole old and new rows, the changed columns, the actor, request, transaction, and `tactus.now`.
  - The per-table recipe is one custom migration, `<table>_rls_audit` (tenant) or `<table>_audit` (global), that adds the `audit` and `audit_no_truncate` triggers, plus FORCE on a tenant table. `checkAuditCoverage()` fails CI for a table without it. See ["Audit trail"](../packages/db/README.md#audit-trail).
  - Audit rows hold values of every class, `sensitive` included, so readers must filter by data class and per-field visibility, and purges delete the matching audit rows.
- **Data classes:** every column declares a data class (`directory` / `personal` / `sensitive`, per ADR-017) in Drizzle column metadata. Custom fields declare theirs in their definition.
- **Enforcement (2026-10-14, #26):** `@tactus/db` enforces the ID, tenancy, and data-class conventions above.
  - Tables are declared with `tenantTable()` or `globalTable()`.
  - Tenant references use `tenantForeignKey()`.
  - Every column is wrapped in `dataClass()`.
  - A schema test (`checkSchema()`) rejects any exported table that breaks the conventions. See [`packages/db/README.md`](../packages/db/README.md).
- **Row-level security (2026-10, #21):** every tenant table has the `tenant_isolation` policy (`org_id = tactus_org_id()`, the transaction's `tactus.org_id`), attached by `tenantTable()`, and `FORCE ROW LEVEL SECURITY` from a custom migration (since #27, the same one that adds its audit triggers). It binds every role, including the migrator that owns the tables. With no tenant set, reads return nothing and writes fail. Global tables have no RLS. `checkRlsCoverage()` fails CI for a tenant table that's missing any of this. See ["Row-level security"](../packages/db/README.md#row-level-security).
- **Commands:** all writes except the Better Auth writes listed below go through the command layer (`@tactus/commands`). In one transaction it writes the state change, the domain event, and (via trigger) the audit row. See [`packages/commands/README.md`](../packages/commands/README.md) (2026-11, #28).
  - **Interview (2026-11-01):**
    - Imports, seeding, and jobs use it too, as the `system` actor (§13). These operations have no direct-write exception.
    - Domain event names are dotted lower case (`roster_entry.state_changed`). An event's `source` is `rsvp`, `form`, `admin`, `automation`, `self`, `import`, or `system` (ADR-022).
    - Event and job payloads hold only IDs, enums, instants, and `directory` fields, checked when the event or job is defined.
  - **Better Auth exception.** In `withAuthScope()`, Better Auth can write sessions and verification records and set `person.email_verified` to true. On the first successful proof of a login address, it can delete only that person's unproven account links. These writes bypass commands and emit no domain event. Triggers record them in `global_audit_log` in the same transaction.
    - `setSessionContext()` sets `orgId: null`, the request actor, request ID and injected wall-clock instant on the transaction client. The adapter must reject calls without an active scope. See [ADR-022](technical-design.md#adr-022-time-axis-and-change-history-accepted-2026-10-10) for actor selection, cleanup and required tests.
    - The adapter must reject person creation, deletion and changes to any other field, including email and name. The bootstrap worker still runs `person.create` as a `system` actor (§13). Every other domain write still requires a command.
- **Configurable vocabularies:** wherever an org defines its own vocabulary that the system needs to understand, each org-defined value maps to a **fixed system category**. Workflows key off the category, never the org's label.

## Map

```mermaid
erDiagram
  PERSON ||--o{ ORG_PERSON : "linked (nullable)"
  ORG ||--o{ ORG_PERSON : has
  ORG ||--o{ ENSEMBLE : has
  ENSEMBLE ||--o{ SECTION : has
  ORG ||--o{ SEASON : has
  SEASON ||--o{ PRODUCTION : groups
  ENSEMBLE ||--o{ PRODUCTION : performs
  PRODUCTION ||--o{ EVENT : has
  ORG ||--o{ EVENT : "standalone"
  ORG_PERSON ||--o{ SECTION_ASSIGNMENT : "time-ranged"
  ORG_PERSON ||--o{ ROSTER_ENTRY : "time-ranged"
  PRODUCTION ||--o{ ROSTER_ENTRY : has
  ORG_PERSON ||--o{ RSVP : gives
  EVENT ||--o{ RSVP : receives
  ORG_PERSON ||--o{ ATTENDANCE : has
  EVENT ||--o{ ATTENDANCE : records
  ORG_PERSON ||--o{ GROUP_MEMBERSHIP : "time-ranged"
  ORG_PERSON ||--o{ POSITION_HOLDER : "time-ranged"
  ORG_PERSON ||--o{ ROLE_ASSIGNMENT : "time-ranged"
  WORK ||--o{ EDITION : has
  EDITION ||--o{ MUSIC_FILE : has
  EDITION ||--o{ ASSET : "physical copies"
  PRODUCTION ||--o{ PLANNED_PIECE : "placed on"
  WORK ||--o{ PLANNED_PIECE : planned
  PRODUCTION ||--o{ ENGAGEMENT : hires
  ORG_PERSON ||--o{ ENGAGEMENT : "engaged as"
```

## 1. People and orgs

**Built (2026-12-29, #73, W6).** In Phase 0, only holders of `admin:read` can see `personal` fields in the directory profile. Per-field visibility follows in Phase 1. The directory and profile exclude sensitive fields.

A person can have a unique, normalized `login_email` for sign-in. A null value means the person has no login. A separate contact address (`email`) can belong to several profiles. Editing it never affects sign-in, `email_verified` or current sessions. A contact match never links profiles.

**Built (2026-12-28, #142).** Each global `rate_limit_bucket` stores a unique personal key made from the policy name and a keyed hash of the subject. The ID, token balance and wall-clock update time are directory data. Changes appear in the global audit log with the anonymous actor and request ID.

**Built (2026-12-29, #141).** Each global `auth_passkey` belongs to a person and stores a unique credential ID, public key, signature counter, device metadata and creation time (directory). Its optional name is personal. The plugin also uses `auth_verification` for single-use WebAuthn challenges.

`auth_account` records provider links. Both provider and account identifiers are personal. `auth_session` holds a sensitive token and expiry for one person. `auth_verification` holds a personal identifier, a sensitive code hash with its attempt count and an expiry. On first verification, remove only that person's links and previous sessions, then verify and issue the new session atomically.

**Built (2026-12-29, #142).** Sign-in code identifiers use a keyed pseudonym of the normalized login. In the audit of the first verification flag change, the login and contact email fields use separate pseudonyms specific to the event. Other profile data and earlier history stay intact (ADR-022).

| Entity | Scope | Key fields | Notes |
|---|---|---|---|
| **Person** | Global | Login identity (Better Auth tables), shared core profile: name parts, pronouns, photo, email(s), phone, address, birthday, bio; display time zone (defaults to the device's); UI locale (nullable; overrides the org's); calendar preference "hide events I declined" | Removed when the account is deleted. |
| **Org** | Global row; tenant root | slug, name, `home_region`, time zone, locale, **`status`** (`evaluation` / `live`) | `status` only moves from `evaluation` to `live` (ADR-024). Holds platform metadata, routing, and lifecycle only (interview, 2026-11-01). |
| **OrgSettings** | Org; one row per org | Partial/Virtual RSVP enabled, leave approval required, leave attendance value, absence rounding (`none` / `floor`), help position (where members' "Get help" goes) | **Interview (2026-11-01):** org-controlled settings are a tenant table, not part of the global Org row, so they can reference tenant rows and keep their history in the org's own audit log. MailAllowlistEntry stores each address in the tenant (§10). |
| **PersonOrgLink** | Global | person, org, OrgPerson | **Interview (2026-11-01):** a mirror of every linked OrgPerson, written only by a trigger on OrgPerson. It finds a person's orgs (the org list, account deletion) without reading other tenants' rows. |
| **PlatformOperator** | Global | person, granted at | **Interview (2026-11-01):** who may act as the platform operator (ADR-029). Only the migrator writes it. |
| **PolicyBinding** | Org | policy (`login_access`, `directory_listing`, `attendance_tracked`, `dues_payable`, …) → audience | Replaces any built-in member/alum/guest status. |
| **OrgPerson** | Org | `person_id` (nullable), the org's copy of shared fields, a per-field `shared` flag, org-only fields | **The org's record of a person.** Every org-scoped relationship references OrgPerson, never Person. Applicants, alumni, hired players, and people who never had an account are all OrgPersons. |
| **CustomFieldDef** | Org | entity (org_person, production, event, edition, asset…), key (immutable), label, type (text, number, date, select, multi-select, boolean, **person reference**, file), data class, visibility (`members` / `admins`; a `sensitive` field is always `admins`), member-editable, `retired_at` | Values are stored in a `custom` JSONB column on the owning row, keyed by the field's `key`, with a GIN index. |

**Rules:**
- There is at most one OrgPerson per `(org, person)` (invariant 44).
- **Org access (interview, 2026-11-01):** a person can use an org only if the org's `login_access` PolicyBinding includes their OrgPerson. This applies from Phase 0, and it's evaluated live for that one person through the audience compiler.
  - **Built (2026-11, #154):** `policy_binding` is an audited, forced-RLS tenant table, unique on `(org_id, policy)`, whose versioned `audience` AST is classed `directory` (F2). Phase 0 policies are `login_access` (required), `directory_listing`, and `attendance_tracked`; `dues_payable` waits for the ledger. Org creation, the preserving backfill, and `seedOrgs()` install the shared `DEFAULT_POLICY_BINDINGS`: login/directory are `Or(HasRole(org_admin), HasRole(member))`, attendance is `HasRole(member)`, with omitted times defaulting to now. `policy_binding.set` / `clear` validate structure and tenant references, reject sensitive fields, and require the operator or org-wide `admin:write` for person actors (C12, #160). Clear refuses `login_access`; identical sets and absent optional clears are no-ops. Events carry only the policy. `getPolicyAudience()` returns the parsed audience or null, never another tenant's binding. Missing access grants nobody.
  - **Built (2026-12-28, #144).** Every org-scoped API request checks `login_access` live for the signed-in person's linked OrgPerson at the wall clock. A missing org, missing link, missing or unresolvable binding and exclusion all give the same 404. The caller's org list applies this check to each linked org. Capabilities control actions within the org and grant no login access on their own.
- **Syncing the shared profile:**
  - **Linking (interview, 2026-11-01):** when an account is linked to an OrgPerson, the person's values replace the org's copy, except for fields an admin has overridden.
  - While an OrgPerson is linked, the person's edits to shared fields propagate to that org's copy, but only for fields marked `shared`. The sync runs in the same transaction as the edit, org by org (interview, 2026-11-01).
  - Account deletion sets `person_id = NULL`. The org's copy stays as it is. Deleting the person's `global_audit_log` rows waits for the person-purge task (interview, 2026-11-01).
  - An admin's edit to a shared field writes only the org's copy and marks that field locally overridden, so the person's later edits don't overwrite it.
- **Person-reference custom fields** (e.g., the "Buddies" preset) point to an OrgPerson in the same org.

**Built (2026-11, #30):** the tables are `person`, `org`, `org_settings`, `org_person`, `person_org_link`, and `platform_operator`; see "People and orgs" in [`packages/db/README.md`](../packages/db/README.md#people-and-orgs) and [`packages/commands/README.md`](../packages/commands/README.md#people-and-orgs).
- **Org is two tables.** The global `org` row has `slug` (unique; no command changes it), `name`, `home_region`, `time_zone`, `locale`, `status`, and `went_live_at` (NULL until live; set once). The tenant `org_settings` row (one per org: its `id` is the org's) has `rsvp_partial_enabled`, `rsvp_virtual_enabled`, `leave_approval_required`, and `absence_rounding`; #35 added `help_position_id` and #117 `leave_attendance_value_id`.
- **Deferred columns** go to the tasks that own their targets: help position (#35) and the leave attendance value (#117) on `org_settings`, tier, enforcement state, and `last_login_at` (a Phase 1 governance task), photo (the storage task), secondary emails, and the login identity (#71).
- **Person** has one profile email for now; the login identity is #71's. Name, pronouns, and bio are `directory`; email, phone, address, birthday, time zone, locale, and the calendar preference are `personal`.
- **Shareable fields** (`SHARED_PROFILE_FIELDS`) are `name`, `pronouns`, `email`, `phone`, `address`, `birthday`, and `bio`. `name` is one unit covering the given, family, and preferred names. OrgPerson's per-field `shared` flag is `shared_fields`, a subset of that list, empty while unlinked; `overridden_fields` lists the fields an admin edited.
- **An admin's edit marks the field overridden whether or not the OrgPerson is linked**, so a later link doesn't overwrite it. An import's edits don't.
- **`person_id` doesn't cascade.** A cascade would write other orgs' audit rows without them as the tenant, and fail under strict FORCE; account deletion (#115) unlinks org by org.
- **PersonOrgLink** is `person_org_link` (`person_id`, `linked_org_id`, `org_person_id`), written only by the `SECURITY DEFINER` trigger `tactus_person_org_link_sync()` on `org_person`. The app can only read it, and must never return another person's links.
- **PlatformOperator** is `platform_operator` (`person_id`, `granted_at`). The app can only read it; the migrator writes it with `db:grant-operator`.

**Built (2026-11, #115): linking, sync, and account deletion.** See "People and orgs" in [`packages/commands/README.md`](../packages/commands/README.md#people-and-orgs).
- **Linking** (`org_person.link`, and the operation `linkPerson()` for #41 and Phase 1's invite and claim flows) sets `person_id` and `shared_fields` and copies the person's current value of each shared field the org hasn't overridden. An OrgPerson with an account, or a person already linked in that org, is `already_linked`. Until the account holder can confirm linking and sharing, the command requires a platform operator or `seed.synthetic` (#160).
- **Sync** (`person.update_profile`, self only): the person's edit reaches each linked org's copy, org by org through `forOrg()`, **in the same transaction**, for each field the person shares there and the org hasn't overridden (invariant 47); a failure in any org rolls back the whole edit. Each org that changed gets `org_person.profile_synced`. Time zone, locale, and the calendar preference stay on the person.
- **Sharing** (`org_person.set_sharing`, self only): newly shared fields are copied from the person unless overridden; **unshared fields keep the org's last copy**, because the org keeps what it was given.
- **Clearing an override** (`org_person.clear_override`) removes fields from `overridden_fields` and re-copies the person's values for those the person shares.
- **Account deletion** (`person.delete`, self or the operator; never an operator's own account): in each linked org, through `forOrg()`, `person_id` becomes NULL and `shared_fields` empty, with every copied value and `overridden_fields` kept, and `org_person.unlinked`; then the `person` row goes, and the link mirror empties through its trigger (invariant 12). A raw `DELETE FROM person` while OrgPersons reference it fails with `23503`. The person's old values stay in `global_audit_log` until the person-purge task.

**Built (2026-11, #116): custom fields.** CustomFieldDef is `custom_field_def`, and values live in `org_person.custom` (production and event get theirs in #32); see "Custom fields" in [`packages/db/README.md`](../packages/db/README.md#custom-fields) and [`packages/commands/README.md`](../packages/commands/README.md#custom-fields).
- **Entities and types.** Entities are `org_person`, `production`, and `event` for now (later tasks add edition, asset, and venue). Types are `text`, `number`, `date`, `select`, `multi_select`, `boolean`, and `person_ref`; `file` waits for the storage task.
- **Immutable columns:** `entity`, `key`, `type`, and `data_class`. `key` is lower snake case, 1–40 characters, and unique per `(org, entity)`, retired fields included. No command changes these; changing the class would silently change who can see existing values.
- **Visibility** is `members` or `admins` (C11). A `sensitive` field is always `admins` and never member-editable, enforced by check constraints and the commands.
- **Options** (`select`, `multi_select`) are `{ value, label }`; `value` is a stable key, which values and audience expressions store, and options are retired, never removed.
- **Value shapes** in `custom`, a JSON object keyed by the field's `key`: `text` is a string of at most 2,000 characters; `number` a finite number; `date` `YYYY-MM-DD`; `select` an active option value; `multi_select` a sorted array of distinct active option values; `boolean` a boolean; `person_ref` the UUID of an OrgPerson in the same org. An absent key means no value; `null` in a patch removes the key, and so does an empty `multi_select`. A retired field keeps its values but takes no new ones.
- **Validation.** Every write goes through `validateCustomValues()` in the same transaction, which rejects with the key and a reason code, never the value. A `person_ref` is checked under RLS, so another org's OrgPerson is `missing_person`.
- **Classes.** The `custom` column is classed `sensitive`, because it can hold values of any class; each value's real class is its definition's `data_class`, which read paths use for visibility. Logs redact `custom` wholesale, whatever it holds, because the logger has no per-org definitions and must never need a database read (invariant 10).
- **Queries.** Containment filters (`custom @> $1`) bind the value. Under strict FORCE RLS they scan the org's rows through the primary key rather than the GIN index (operator decision, 2026-11-01; ADR-004).

## 2. Structure: ensembles, sections, seasons

| Entity | Key fields | Time-ranged? |
|---|---|---|
| **Ensemble** | name, `is_default` | No |
| **Section** | ensemble, name, abbreviation, color, sort order, **`parent_section_id`** (e.g., S1/S2 under Soprano), `retired_at` | No (definition) |
| **SectionAssignment** | org_person, ensemble, section | **Yes**; no overlap per `(org_person, ensemble)` |
| **Season** | name, `starts_on`, `ends_on` (inclusive local dates) | No |

- Seasons don't overlap within an org (exclusion constraint).
- **Season dates (interview, 2026-11-01)** are inclusive local `date`s, converted to instants with the org's time zone: from the start of `starts_on` to the start of the day after `ends_on`.
- The section hierarchy lets "sopranos" match both S1 and S2.

**Built (2026-11, #31):** the tables are `ensemble`, `section`, `section_assignment`, and `season`, all forced-RLS tenant tables with the audit recipe; see "Structure" in [`packages/db/README.md`](../packages/db/README.md#structure) and [`packages/commands/README.md`](../packages/commands/README.md#structure).
- **Ensembles.** Names are unique per org. At most one is the default (the partial unique index `ensemble_default_idx`); the commands make the org's first ensemble the default and refuse to unset it, so there's always one once any ensemble exists.
- **Sections.** Names are unique per ensemble; `color` is lower-case `#rrggbb`. The hierarchy may be any depth. A parent must be in the same ensemble: `section_parent_fkey` is the 3-column `(org_id, parent_section_id, ensemble_id) → section (org_id, id, ensemble_id)`, whose target is the unique constraint `section_ensemble_key`. A section can't be its own parent (`section_parent_check`), and the trigger `section_no_cycle` (`tactus_section_no_cycle()`, `SECURITY INVOKER`) refuses a cycle with `P0001` (`tactus_section: hierarchy cycle`). It locks the ensemble row first, so two concurrent re-parentings in one ensemble can't each miss the other's cycle. `sectionSubtree()` in `@tactus/db` is the one definition of "this section and everything under it".
- **Retired sections** (`retired_at`) keep their assignments and still match historically. A new assignment can't start on or after `retired_at`.
- **SectionAssignment** is a time-ranged fact keyed by `(org_person_id, ensemble_id)`. Its section must be in its ensemble: `(org_id, section_id, ensemble_id) → section (org_id, id, ensemble_id)`. It can point at a parent section, such as "Soprano" when a source has no S1/S2. `section.assign` replaces the current assignment at an instant (a splice, C6); `recordSectionHistory()` inserts a given range for imports.
- **Seasons** are `starts_on` and `ends_on` (`ends_on >= starts_on`), with names unique per org. `season_no_overlap` is `EXCLUDE USING gist (org_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&)`, so adjacent seasons don't overlap (invariant 13). `seasonRange()` (and `dateRangeToInstants()`) in `@tactus/domain` converts the dates to `[from, to)` instants in the org's time zone; `seasonContaining()` in `@tactus/db` finds the season for a date. Relative season references are #37's.
- Invariant 45 covers the same-ensemble references and the hierarchy.

## 3. Productions, events, rosters

| Entity | Key fields | Time-ranged? |
|---|---|---|
| **Production** | ensemble, season, name, **state**, `cancelled_at`, invitation-mode override, section minimums (for go/no-go; deferred to Phase 1, interview 2026-11-01), custom fields | No (state history comes from the audit log and domain events) |
| **EventType** | name, color, `tracks_attendance`, default weight, default invitation mode, calendar feed | No |
| **Event** | production (nullable = standalone), event type, title, `starts_at` / `ends_at` (UTC), time zone (IANA), `all_day`, call time, `location` (free text until the Venue entity ships with production ops, ADR-027; interview, 2026-11-01), **status** (`scheduled` / `tentative` / `cancelled`), `public`, weight override, invitation-mode override, calendar-feed override, series (nullable), overridden fields (when it belongs to a series), `schedule_changed_at` | No |
| **EventSeries** | template fields (title, type, venue, wall-clock start/end/call time, time zone, production), rule (weekly on weekdays every N weeks / monthly by nth weekday / monthly by date), bound (production window, season, or end date), added dates, skipped dates | No |
| **BlackoutDate** | date or date range, label (holiday, venue closure) | No |
| **CalendarFeed** | name (e.g., Performances, Admin deadlines), org-defined | No |
| **Invitation** | target (production or event), audience, mode (`calendar_only` / `rsvp` / `must_attend` / `may_apply`) | No |
| **RosterStateDef** | name, color, order, **category** (`candidate` / `on_roster` / `off_roster`) | No |
| **RosterEntry** | org_person, production, roster state | **Yes**; no overlap per `(org_person, production)` |
| **RosterEventOverride** | org_person, event, category (`on_roster` / `off_roster`) | No (per-date casting; history in audit) |
| **ProductionSectionOverride** | org_person, production, section | No; the section must belong to the production's ensemble |
| **RosterSuggestion** | org_person, production, proposed state, source (`rsvp` / `form` / `audition` / `attendance` / `dues`), source reference, status (`pending` / `accepted` / `dismissed`) | No |
| **AutomationRule** | trigger (domain event type), condition (audience expression plus parameters), action (e.g., set roster state, assign task) | No |

**Rules:**
- **Production state machine:**
  - `proposed → polling → confirmed → completed`, with `cancelled` reachable from any non-terminal state.
  - States may be skipped going forward, and a production can be created directly in `proposed`, `polling`, or `confirmed`.
  - Admins can also move a production backward (e.g., un-cancel, or confirmed back to polling): from any state back to `proposed`, `polling`, or `confirmed`, with an explicit flag on the transition (interview, 2026-11-01). Each backward move is recorded as a domain event.
- **Production dates (interview, 2026-11-01)** are derived from its events, not stored:
  - The **span** runs from the earliest event start to the latest event end, over all its events, cancelled ones included. Date-range matching uses it.
  - The **anchor** ("the performance") is its last non-cancelled event. `Performed`, at-the-time facts (`AtFact`), and the relative references `Current` / `Next` use it.
- **Roster State exists only on productions.** Standalone events use invitations only.
- **Invitation mode precedence:** event > production > event type.
- **Effective roster status of a person for an event:** the RosterEventOverride if there is one, otherwise the category of the person's RosterEntry on that event's production.
- **Effective section of a person in a production:** the ProductionSectionOverride if there is one, otherwise their SectionAssignment for the production's ensemble at the production's anchor. If they have none there, it's the assignment overlapping the production's span that started last (interview, 2026-11-01). A production with no events has no effective sections.
- **Gig availability poll:** RSVPs on the `tentative` events of a production in `polling` state. There is no poll entity. An audience can use `rsvp({ production, match: 'any', upcoming: true }, values)` (#120).
- **Series (ADR-025):**
  - A series materializes real Event rows when it is saved. It must be bounded.
  - Occurrences on a BlackoutDate are skipped unless explicitly added.
  - Edits apply to "this event", "this and following" (which splits the series), or "all". An event that was edited on its own records which fields it overrides, and later "all" edits leave those fields alone.
  - Recurrence works in the series' wall-clock time, so 7 PM stays 7 PM across DST changes.
- **Schedule changes:** changing an event's start, end, or call time sets `schedule_changed_at` (call time added in the interview, 2026-11-01). An RSVP recorded before that is shown as "changed since you answered". The admin can choose to reset the RSVPs instead; the audit log keeps the old ones.
- **Cancelled events** stay visible, take no attendance, and keep their RSVPs.
- **All-day events** store dates in the event's time zone. Events may span several days. Attendance is per event, so a retreat that needs per-day attendance is several events.
- **Go/no-go coverage** (Phase 1, with section minimums): yes/maybe counts per section (using effective sections), compared with the production's section minimums. The decision itself is a manual state transition.

**Built (2026-11, #32):** the tables are `event_type`, `production`, and `event`, all forced-RLS tenant tables with the audit recipe; see "Schedule" in [`packages/db/README.md`](../packages/db/README.md#schedule) and [`packages/commands/README.md`](../packages/commands/README.md#schedule). Every column is `directory` except `custom` (`sensitive`, #116).
- **Value lists** (`@tactus/domain`, mirrored by literal check constraints): production states `proposed`, `polling`, `confirmed`, `completed`, `cancelled`; event statuses `scheduled`, `tentative`, `cancelled`; invitation modes `calendar_only`, `rsvp`, `must_attend`, `may_apply`.
- **Transitions (invariant 7)** are enforced by `production.transition`, not a trigger, because whether a move is an intended backward one is intent the database can't see. With the order `proposed < polling < confirmed < completed`, a move is **forward** to any later state (skipping is fine), or to `cancelled` from a non-terminal state. It's **backward** to `proposed`, `polling`, or `confirmed` when that's earlier than the current state, including from `completed` and from `cancelled` (un-cancelling). Staying put, `completed → cancelled`, and `cancelled → completed` are invalid. A backward move needs an explicit `backward: true`, so an "advance" button can't move a production backward. Each move emits `production.state_changed` with its direction. `production.create` accepts only `proposed`, `polling`, and `confirmed`; a historical import creates in `confirmed` and completes in the same transaction.
- **Derived production dates.** `productionSpans()` (min start, max end over all events, cancelled and all-day ones included), `productionAnchors()` (the last non-cancelled event by `(starts_at, id)`, whatever the production's state, so a polling gig can be `Next`), and `productionFirstEvents()` (its mirror, K9) in `@tactus/db` are the one definition of each. A production with no events, or whose events are all cancelled, has no anchor or first event.
- **Times.** Events store `starts_at`/`ends_at` (UTC instants) and an IANA `time_zone` that defaults to the org's; the commands reject offsets and unknown IDs. An **all-day** event also stores `start_date`/`end_date` (inclusive, in its zone), and its instants are derived from them (start of the first day to start of the day after the last), so every range query works on instants; a one-day event on a DST change spans 23 or 25 hours, and a new zone recomputes the instants. **`call_at`** is an instant at or before `starts_at`, never on an all-day event. `location` is free text, for venues only, until the Venue entity (ADR-027).
- **Precedence.** `effectiveWeight()` is the event's `weight_override` or else the type's `default_weight` (`numeric(5,2)`, read as an exact decimal string); `effectiveInvitationMode()` (TS and SQL) is event > production > event type.
- **Deferred to Phase 1:** section minimums, calendar feeds and their overrides, series, overridden fields, and blackout dates.

**Built (2026-12-29, #185).** Cancelling a production sets `production.cancelled_at` (`directory`) to the transition instant. Reopening clears it. Attendance scores keep events that started strictly before the current cancellation, including events already in progress. Events starting at or after cancellation are excluded even once their scheduled dates pass. The current production state applies under time travel, as for event status.

**Built (2026-11, #33):** the roster tables are `roster_state_def`, `roster_entry`, `roster_event_override`, and `production_section_override`, all forced-RLS tenant tables with the audit recipe and every column `directory`; see "Rosters" in [`packages/db/README.md`](../packages/db/README.md#rosters) and [`packages/commands/README.md`](../packages/commands/README.md#rosters).
- **States.** Org-named, unique per org, each with a fixed category (`candidate`, `on_roster`, `off_roster`). **A state's category can't change once any RosterEntry uses it** (`roster_state_in_use`), because that would silently rewrite history; its name, color, and order can.
- **RosterEntry** is a time-ranged fact keyed by `(org_person, production)` (`roster_entry_no_overlap`, invariant 3). `roster.set_state` replaces it at an instant (a splice, C6) and emits `roster_entry.state_changed` with the state before and after; `recordRosterHistory()` inserts a given range for imports.
- **Overrides are single-state**, not time-ranged; their history is the audit log. An event override's event must belong to a production: it stores the `production_id`, and `(org_id, event_id, production_id) → event (org_id, id, production_id)` enforces it `ON UPDATE CASCADE`, so moving the event to another production carries the override along, and making it standalone fails (`event.update` rejects it with `event_has_roster_overrides`). A section override references `production (org_id, id, ensemble_id)` `ON UPDATE CASCADE` and `section (org_id, id, ensemble_id)`, so its section is in the production's ensemble (invariant 11), and a production with section overrides can't change ensemble (`production_has_section_overrides`).
- **One definition of each rule**, as SQL builders in `@tactus/db` that take bound values or column expressions, for the API, the reports, and the audience compiler alike: `effectiveRosterStatuses()` / `effectiveRosterCategory()`, `rosterEntriesAt()`, `effectiveSections()` / `effectiveSection()`, and `eventSections()`.
  - **Effective roster status** evaluates the RosterEntry **at the event's `starts_at`** by default (callers can pass another instant), so a person whose state changed between two events gets each event's status as of its start. Standalone events have none. Under time travel (#59), a future event's status reflects entries whose ranges start before that event, including ones recorded after the pretend instant.
  - **Effective section** is the override; else the assignment active at the production's anchor `starts_at` (the same instant `AtFact` uses); else the assignment overlapping the span that started last. A production with no events has no effective sections, overrides included.
  - For a standalone event, `eventSections()` uses the person's assignment in the org's default ensemble at the event's start.
- Invariant 11's tests are in [`packages/test-db/src/rosters.test.ts`](../packages/test-db/src/rosters.test.ts) and [`packages/commands/src/rosters/rosters.test.ts`](../packages/commands/src/rosters/rosters.test.ts).
- **Not built yet:** RosterSuggestion (no Phase 0 task builds it), AutomationRule, and Engagements (invariant 26).

## 4. Intent, attendance, leave

| Entity | Key fields | Uniqueness |
|---|---|---|
| **Rsvp** | org_person, event, value (`yes` / `no` / `maybe` / `partial` / `virtual`), note (`personal`), **`source`** (`self` / `admin` / `import` / `automation`, the same vocabulary as domain-event sources; interview, 2026-11-01), `recorded_at`, `answer_changed_at`, `answer_imported` | one per `(org_person, event)` |
| **AttendanceValueDef** | name, color, **category** (`present` / `partial` / `absent` / `excused`), **credit** (numeric; NULL means excluded from the count), `flag_in_debrief` | |
| **Attendance** | org_person, event, value, source (`admin` / `kiosk` / `qr` / `leave` / `import`), note (`sensitive`, an admin's private note; interview, 2026-11-01), `recorded_at` | one per `(org_person, event)` |
| **Leave** | org_person, date range, reason (`sensitive`), status (`requested` / `approved` / `denied` / `withdrawn`), approver | |

**Rules:**
- **Data classes (interview, 2026-11-01):** RSVP and attendance values are `directory`, the RSVP note is `personal`, and the attendance note is `sensitive`, so the debrief email can't show it.
- `partial` and `virtual` RSVPs are accepted only if the org has enabled them.
- **A production-level ("whole cycle") RSVP is a bulk write** to the production's events. The production-level answer is derived, and there is no separate record.
- Attendance can only be recorded for events whose type has `tracks_attendance`.
  - **Interview (2026-11-01):** marks on an event that's later cancelled, or whose type stops tracking attendance, are kept, and every score ignores them.
- **Weighted attendance** = Σ(credit × event weight) over counted values.
- **Absence points** per event = (1 − credit) × event weight, rounded per the org's absence-rounding setting. Values with NULL credit score nothing. Escalation thresholds and at-risk counts use absence points.
- **Unmarked (interview, 2026-11-01):** a person expected at a past event (effectively on its roster, §3) with no mark counts as absent, flagged `unmarked`. `AttendanceScore` (§5) and the reports use the same rule.
- **Marked vs. AWOL.** The 2026-11-01 interview described the cutoff as "before the event started." The [attendance policy](#escalation) counts an absence as **marked** if the person has a visible RSVP whose value became `no` at or before the event's start. An imported `no` counts regardless of when it was recorded. Otherwise the absence is **AWOL**.
  - **Built (2026-12-29, #185).** Only a change of answer resets its scoring time and import status (`answer_changed_at`, `answer_imported`, both `directory`). Saving the same answer or editing the note preserves both. The latest write's `recorded_at` and `source` still determine write precedence and time-travel visibility.
- **Projected absences (interview, 2026-11-01):** a `partial` RSVP projects a credit of 0.5.
- **How these are computed (2026-12, #62):** what's AWOL, unmarked, and projected, and every total, is defined once, by the attendance policy evaluator; see the "Built (2026-12, #62)" note under [Escalation](#escalation).
- **`recorded_at`** is when the RSVP or mark was recorded. It defaults to now; imports set a best guess (ADR-024). `timeTravelFilter()` hides rows recorded after the pretend instant except imported RSVPs. Imported attendance becomes visible at the event's end.
  - **Imported RSVPs (interview, 2026-11-01)** have `source = import` and are exempt from that hiding, so they show at every instant. They keep a real `recorded_at`, so last-writer-wins still applies (§13).
- **When a leave is approved:**
  - For each covered event that tracks attendance and has no non-leave attendance mark, write the org's leave attendance value (an `excused`-category value) with `source = leave`. **A real mark always wins** over a leave mark.
    - **Covered events (interview, 2026-11-01)** are only those where the person is effectively on roster (§3). An event created or rescheduled into an approved leave gets its leave mark in the same command.
  - Suppress reminders for the covered dates (§11).
  - Create RosterSuggestions to move the person off roster for covered productions.
- When a leave is withdrawn or denied after approval, remove the attendance rows it created (`source = leave`).
- **As of an instant (interview, 2026-11-01):** a leave counts only if it was approved at or before that instant, so replays are faithful.

**Built (2026-11, #34):** the tables are `rsvp`, `attendance_value_def`, and `attendance`, all forced-RLS tenant tables with the audit recipe; see "Attendance" in [`packages/db/README.md`](../packages/db/README.md#attendance) and [`packages/commands/README.md`](../packages/commands/README.md#attendance). Leave is #117's (below).
- **`rsvp.source`** is `self`, `admin`, `import`, or `automation` (X1, K12). Imports write `import` with the import's instant as `recorded_at`; `recordedAsOf()` in `@tactus/db`, the one definition of "recorded by this instant" (K6), shows `import` RSVPs at every instant.
- **The guard trigger** `attendance_guard` (`tactus_attendance_guard()`, `SECURITY INVOKER`) enforces invariants 5, 19, and the database half of 6 for every writer: it locks the event and its type `FOR SHARE` and raises `P0001` with a literal message for a type that doesn't track attendance, a cancelled event, or an update that turns a real mark into a leave mark. The commands check first and reject with `event_not_attendance_tracked` or `event_cancelled`.
- **Last writer wins** (invariant 34): the latest `recorded_at` wins, and a tie goes to the later arrival. A real mark always replaces a leave mark and a leave mark never replaces a real one, whatever the times. `recordedAt` from a client is clamped to no later than now. A losing write changes no row, so it's kept as an `rsvp.write_superseded` or `attendance.write_superseded` domain event (ADR-030). An exact repeat does nothing. `importRsvp()` never replaces a non-import RSVP.
- **Exact arithmetic:** credits are `numeric(4,3)` in `[0, 1]` and weights `numeric(5,2)`, read as strings. `absencePoints()` and `weightedCredit()` in `@tactus/domain` compute in scaled integers, and `absencePointsSql()` and `weightedCreditSql()` in `numeric`; a property test keeps them equal.
- **Which marks count?** `countedAttendance()` uses the effective weight for marks on events that pass `countsForAttendance()`. It ignores marks on events that later stop qualifying. The attendance policy handles unmarked absences.
- The attendance note is the column `attendance_note`, so log redaction by key doesn't also catch the RSVP `note`.

**Built (2026-11, #117):** the `leave` table, a forced-RLS tenant table with the audit recipe; see "Leave" in [`packages/db/README.md`](../packages/db/README.md#leave) and [`packages/commands/README.md`](../packages/commands/README.md#leave).
- **Columns and classes:** `org_person_id`; `starts_on` and `ends_on`, **inclusive local dates in the org's time zone** (`personal`), converted to `[from, to)` instants as `dateRangeToInstants()` does; `leave_reason` (`sensitive`, named for its column because log redaction is by key); `status` (`personal`); `approver_org_person_id`; `approved_at`; and `ended_at`. The dates and reason never change: withdraw and request again.
- **Transitions:** `requested → approved | denied | withdrawn`; `approved → withdrawn | denied`; `denied` and `withdrawn` are final (`leaveTransition()`). Without required approval (`org_settings.leave_approval_required` off), a request is approved at once with no approver.
- **One active leave per date** (invariant 46): `leave_active_no_overlap`, a partial exclusion constraint over `daterange(starts_on, ends_on, '[]')` for `requested` and `approved` leaves, so each leave mark comes from exactly one leave.
- **Covered events** (`leaveCoveredEvents()` in `@tactus/db`) are production events whose `[starts_at, ends_at)` overlaps the leave's instants, that aren't cancelled, whose type tracks attendance, and where the person's effective roster category at the event's start is `on_roster` (§3). Standalone events aren't covered until invitations exist.
- **Leave marks:** approval writes the org's leave value on each covered event without a real mark, with `source = 'leave'` and **`attendance.leave_id`** set to the leave (a check ties `leave_id` to `source = 'leave'`). Withdrawing or denying an approved leave deletes exactly the marks with its `leave_id`; the audit log keeps them. A real mark always wins (invariant 6). An event created, or rescheduled or moved to another production, into an approved leave gets its mark in the same command; one moved out keeps it, and later roster changes don't re-apply leaves.
- **The leave value** is `org_settings.leave_attendance_value_id`, a composite foreign key to `attendance_value_def`. `org_settings.update` refuses a value that isn't `excused` (`leave_value_not_excused`), `attendance_value_def.update` refuses to change the configured value's category, and approval refuses without a usable value (`leave_value_not_configured`).
- **Replay faithfulness (K8):** `approved_at` is set once, on approval, and never cleared. Withdrawing or denying an approved leave sets `ended_at`. In `@tactus/db`, `approvedLeaves()` selects leaves approved as of T when `approved_at <= T AND (ended_at IS NULL OR ended_at > T)`, regardless of current status. `onApprovedLeave()` uses that history to check whether a person's approved leave overlaps a given interval. Both require `asOf`.
- **[Attendance projections](#escalation) (#62):** `policyFacts()` uses `recordedAsOf()` to determine which marks and RSVPs are visible at T. For a future event, `evaluateAttendancePolicy()` uses the credit of the visible attendance mark, including a leave mark. It considers a visible RSVP only when no mark is visible.
- **Elsewhere:** RosterSuggestions for covered productions (no task builds RosterSuggestion yet), reminder suppression (#69, with `onApprovedLeave()`), and notifications about requests and decisions (Phase 1).
## 5. Groups, positions, roles, audiences

| Entity | Key fields | Time-ranged? |
|---|---|---|
| **Group** | name, kind (`manual` / `expression`), expression (AST, JSONB, class `directory`; interview, 2026-11-01) when kind is `expression`, optional list address, allowed-senders audience | No (definition) |
| **GroupMembership** | group (manual only), org_person | **Yes** |
| **Position** | name, category, email alias, max holders (nullable) | No |
| **PositionHolder** | position, org_person | **Yes** |
| **RoleAssignment** | org_person, built-in role (`org_admin`, `member`, `section_leader`, `production_manager`, `librarian`, `membership_coordinator`, and `treasurer` once the ledger ships), scope: a Group (manual or expression; NULL = the whole org), or for `production_manager`, a production | **Yes** |
| **AudienceMember** (derived) | expression group, org_person | Materialized; refreshed by jobs (ADR-007). Answers only "now" (interview, 2026-11-01). |

**Rules:**
- **Expression groups must form a directed acyclic graph** (no cycles of references). Check this on save.
- **Recipients and allowed senders are independent audiences.**
- **Every sent message stores a snapshot of its resolved recipients** (ADR-023).
- **Role scope (interview, 2026-11-01)** is a reference to a Group, not an inline audience AST, since groups and saved audiences are one concept.
- **Materialized membership (interview, 2026-11-01):** AudienceMember answers only "who is in this expression group now"; every other instant re-evaluates the expression. It's refreshed when the group is saved, by a debounced per-org job about 10 seconds after any other change, and hourly. It's audited like every table, and a refresh writes only the difference. Permission checks never read it (below).

**Built (2026-11, #35):** the tables are `person_group` (Group; `group` is a reserved word), `group_membership`, `position`, `position_holder`, and `role_assignment`, all forced-RLS tenant tables with the audit recipe. `group_membership`, `position_holder`, and `role_assignment` are time-ranged facts (#29). See "Taxonomy" in [`packages/db/README.md`](../packages/db/README.md#taxonomy) and [`packages/commands/README.md`](../packages/commands/README.md#taxonomy).
- **Role scope** is `scope_group_id`, a reference to any Group, manual or expression (X2), or NULL for the whole org; `production_manager` is scoped by `production_id` instead. **Scope rules** (checks and `invalid_role_scope`): `org_admin` and `member` are always org-wide; `production_manager` needs a production and no group; the others take an optional group. `scope_key` (generated: the group, the production, or the nil UUID) is the no-overlap key's scope, so a person may hold one role for two scopes at once, but not twice for one.
- **Memberships are for manual groups only**, enforced by the database: `group_membership.group_kind` is always `'manual'` and references `person_group (org_id, id, kind)`.
- **The last admin:** revoking the last open org-wide `org_admin` is refused (`last_org_admin`); another must be in effect by the revocation instant.
- **`max_holders`** is enforced by the commands, with the position row locked, at every instant of the new range; lowering it below the current or future holders is refused.
- **Help position:** `org_settings.help_position_id` (§1, C7) references a position; `org_settings.update` sets it and `getOrgSettings()` returns it.
- **Deferred:** list addresses, allowed senders, and position email aliases (Phase 1 mail, ADR-023) have no columns yet; `treasurer` waits for the ledger.

**Built (2026-12, #40):** expression groups and their materialized membership.
- **AudienceMember** is `audience_member` (`group_id`, `org_person_id`; expression groups only, manual groups' members stay in `group_membership`), plus `audience_refresh`, one row per expression group: `status` (`ok` or `failed`), `error_code`, `members_as_of`, `member_count`. Both cascade with the group.
- **Commands:** `group.create` with `kind: 'expression'`, and `group.set_expression` (`null` makes the group manual and deletes its rows). A save validates the expression (`invalid_audience`), checks the DAG (`group_cycle`), and refreshes the group in the same transaction. A group that has had members can't take an expression (`group_has_members`). A manual group referenced with `during` must stay manual until those references are removed (`group_referenced_during`, #195). The conflict identifies the referencing groups the caller can see.
- **The DAG check** (invariant 8) runs in `assertAcyclicGroups()` on every save of an expression, under the org's advisory lock (`tactus.audience:<org id>`), which saves and refreshes all take, so two concurrent saves can't close a cycle together.
- **Materialized membership answers only "now".** Every other instant, including time travel, re-evaluates the expression, and so do access decisions.
- **Refreshes:** on save; by one `audience.refresh_org` job per org, about 10 seconds after the first change that emits an event; and hourly (`audience.refresh_all`), for changes only time makes.
- **A failed refresh keeps the last membership** and records `failed` with the error code in `audience_refresh`; the other groups still refresh.
- **A group delete command doesn't exist yet.** It must refuse a group that an expression references, or that expression fails closed on every refresh.

### Roles and permissions (interview, 2026-11-01)
- **Capabilities** use `area:access`. The [domain catalog](../packages/domain/src/permissions.ts) defines `AREAS`, `ACCESS` and `ROLE_CAPABILITIES` for the six built-in `ORG_ROLES` (#159 under #118). The areas are `people`, `schedule`, `attendance`, `rosters`, `auditions`, `music`, `mail`, `comms`, `production_ops` and `admin`. The three accesses are independent. For example, a production manager has `comms:write` without `comms:read`.
- **Sensitive access is per area.** Reading or writing a sensitive value requires the area's `read_sensitive` in addition to the operation's permission (ADR-017, ADR-028). `SENSITIVE_COLUMN_AREAS` maps each sensitive SQL column to one area (invariant 51).

  | Area | SQL columns |
  |---|---|
  | `attendance` | `attendance.attendance_note`, `leave.leave_reason` |
  | `auditions` | `audition.audition_notes` |
  | `people` | `org_person.custom`, `production.custom`, `event.custom` |
  | `admin` | `audit_log.old_row`, `audit_log.new_row`, `global_audit_log.old_row`, `global_audit_log.new_row`, `auth_session.token`, `auth_verification.value` |

  Future native sensitive profile fields belong to `people`. Sensitive custom fields remain admin-only (C11) on all three entities. Mapping the global audit columns grants no SQL access to them. Authentication secrets remain private to the auth adapter.

- **The approved role matrix** (R = read, W = write, S = read_sensitive; — = none):

  | Role | Applies to | people | schedule | attendance | rosters | auditions | music | mail | comms | production_ops | admin |
  |---|---|---|---|---|---|---|---|---|---|---|---|
  | `org_admin` | the whole org | R W S | R W S | R W S | R W S | R W S | R W S | R W S | R W S | R W S | R W S |
  | `member` | the whole org | R | R | — | — | — | R | — | — | — | — |
  | `section_leader` | optional group scope, as below | R | R | R W S | R | — | — | — | — | — | — |
  | `production_manager` | its production and that production's events | R | R W | R | R W | — | R | — | W | R W | — |
  | `librarian` | optional group scope, as below | R | R | — | — | — | R W | — | — | — | — |
  | `membership_coordinator` | optional group scope, as below | R W | R | R | R | R W S | — | — | — | — | — |

  - `people:read` covers directory data. Until per-field visibility ships, personal profile fields require `admin:read` (W6). Only `org_admin` holds `people:read_sensitive`.
- **Targets and scopes** (invariant 52). [`createPermissions`](../packages/commands/src/permissions/checker.ts) checks visibility under the current tenant even for an `org_admin`. `assert` reports a missing or foreign target as 404 and a visible one without a grant as 403.
  - Org-wide and unscoped roles apply to every visible target. A `production_manager` applies only to the assigned production and its events. Standalone events have no production.
  - A group scope requires membership for all person grants. On the org (the default target), production or event, a scoped role contributes only its ordinary reads. A scoped section leader can read event attendance across the choir. Check the affected person for `attendance:write` before editing and for `attendance:read_sensitive` before accessing attendance notes or leave reasons. Both require the person to be in the leader's group.
  - Active assignments combine. `orgCapabilities()` includes group-scoped reads and excludes production-only and person-only grants. `isSelf` compares the actor's non-null OrgPerson ID with the supplied ID.
- **Time and live scopes.** Supply the wall-clock instant explicitly (ADR-024). Assignments and manual memberships include the start and exclude the end. Time travel cannot revive an expired grant. Expression scopes take the org's audience lock before `isInExpressionGroup()` reads the root and its references. This keeps a concurrent edit from changing the graph halfway through a check. Membership is evaluated live at the supplied instant and never read from AudienceMember. A missing actor receives no grants. An unanswered scope grants nothing. Resolvers can defer unknown groups, but an evaluation error stops the chain and denies the check even if a later resolver would grant it. Failure logs include only fixed classifications and the timestamp.
- **Lifetime** (invariant 53). Use one checker per actor and tenant transaction in a command or request. The checker binds to the tenant at creation and checks it again before reusing assignments or answers. Changing or clearing the tenant denies access, including for cached targets. UUID comparisons ignore letter case. `operatorOr` admits a platform operator first. For other people it checks the actor's current-tenant OrgPerson at `HandlerContext.now`. System admission stays with `runCommand` and its explicit purpose lists.
- **Command authorization (2026-12, #160 and #161).** The [command registry](../packages/commands/README.md) applies the matrix to writes. A member can RSVP, request leave with a reason and withdraw it for their linked OrgPerson. Approval, denial and attendance always check the affected person, as do audition changes. An ID-only command resolves the person or production in the tenant before reading private values. Sensitive writes include explicit removals.
  - Production creation needs org-wide `schedule:write`. Event creation checks the parent production, or the org for standalone events. Event edits check the existing event and moves also check the destination. Roster overrides follow the affected production. A transaction lock keeps an event's production stable during those checks and writes.
  - Global account and org creation, linking an account, self-service profile and sharing commands, and system-only jobs retain their own admission rules. The API uses a separate request-local checker for reads (#144).
- **Imports** need `admin:read` to view and `admin:write` to run or commit (interview, 2026-11-01).

### Audience-expression grammar (v1)

**Built (2026-12-29, #140).** Event and production-start reminders pass the occurrence's production to the audience resolver. The production references `subject` and `subjectPrevious` and season reference `subject` resolve to IDs before compilation. A recurring rule, group or report schedule using these references fails validation with `subjectRefOutsideRule`.

```
Expr     := And(Expr[]) | Or(Expr[]) | Not(Expr) | Operand
TimeRef  := Now | AsOf(date) | During(range) | AtFact      // AtFact = time of the enclosing fact
ProdRef  := id | Current | Next | Previous(n) | Subject | SubjectPrevious   // relative refs roll forward
SeasonRef:= id | Current | Next | Previous(n) | Subject
Range    := absolute range | Last(n, unit) | SeasonRef | ProdRef dates
```

| Operand | Meaning |
|---|---|
| `People(ids)` | hand-picked set |
| `InSection(section, at)` | includes child sections |
| `InGroup(group, at)` | manual or expression group. An expression group at any time other than now re-evaluates its expression at that time (interview, 2026-11-01). |
| `HoldsPosition(position, at)` | |
| `HasRole(role, at)` | |
| `Roster(prod, category \| stateDef, at)` | volunteer roster only |
| `Engaged(prod, stage category, role?)` | hired and contracted people (ADR-027) |
| `Rsvp(event \| prod, values[])` / `NotResponded(event \| prod)` | On a production, `match` (`all` / `any`) and `upcoming` are explicit, and cancelled and `calendar_only` events are skipped (interview, 2026-11-01). `upcoming` limits it to events whose start is after the evaluation instant. |
| `Attended(event, values[])` | |
| `AttendanceScore(scope: Range \| ProdRef, measure, op, n, weighted?)` | counts and thresholds. `measure` is `absencePoints`, `credit`, or `rate` (interview, 2026-11-01). Unmarked expected events count as absent (§4). |
| `Task(task, status: assigned \| done \| not_done \| overdue)` | covers form assignment and response |
| `AuditionStage(stage category, season?)` | |
| `CustomField(field, op, value)` | current values only; history is in the audit log. A `sensitive` field is rejected (interview, 2026-11-01). |
| `Performed(within: Range, where?: Expr, count op n)` | **history count** of non-cancelled productions whose anchor (§3) started within the range and before now, with the person on the roster at that anchor event (interview, 2026-11-01). `where` is evaluated `AtFact`, i.e. at each production's anchor. |
| `LedgerStatus(paid \| owing \| overdue)` | v1.x, when the ledger ships (ADR-035) |

- **Time defaults:**
  - Top-level operands default to `Now`.
  - Operands inside `Performed.where` default to `AtFact`. An explicit `AtFact` is valid only there. `AttendanceScore` has no nested operands.
  - So "sopranos who performed in the last 5 years" is `Performed(Last(5y), where: InSection(Soprano))`, which checks the section *at each performance*.
  - "Sopranos now who performed in the last 5 years" is `And(InSection(Soprano), Performed(Last(5y)))`.
- **Time semantics (interview, 2026-11-01):**
  - `AsOf(date)` is the start of that local day, in the org's time zone. `During(range)` matches a fact that overlaps the range.
  - Season ranges use the inclusive local dates of §2. A production used as a range means its span (§3).
- **Relative references (interview, 2026-11-01):**
  - `Current` / `Next` production count every non-cancelled production, ordered by anchor, so a polling gig can be `Next`.
  - The current season is the latest one that has already started. It stays current through any gap before the next one starts.
  - `Subject` and `SubjectPrevious` (productions) and `Subject` (season) serve lifecycle emails (ADR-026). In the stored AST JSON, keys are camelCase: `subject`, `subjectPrevious`. They're allowed only in a reminder rule that has a subject production: `Subject` is that production, `SubjectPrevious` the eligible production just before it in the same ensemble, and the `Subject` season is its season. They don't depend on now.
- **Rejected combinations (interview, 2026-11-01):** `InGroup` on an expression group with `During(range)`, and relative references inside a group that `Performed` re-evaluates per production. The DAG check still applies to every re-evaluated group.
- **Compilation:** the compiler emits parameterized SQL from this AST only (ADR-021), never by concatenating strings.

**Built (2026-11, #37):** the strict JSON contract is [`packages/domain/src/audience/index.ts`](../packages/domain/src/audience/index.ts), exported by `@tactus/domain`. Stored expressions are `{ version: 1, root: Expr }`, with camelCase `kind` discriminators and named slots; unknown keys are rejected at every level. Defaults are positional, not stored. [`@tactus/audience`](../packages/audience/README.md) supplies pure validation and resolution, with an explicit instant and an org-scoped catalog.

- **Phase 0 operands:** `people`, `inSection`, `inGroup`, `holdsPosition`, `hasRole`, `roster`, `rsvp`, `notResponded`, `attended`, `attendanceScore`, `auditionStage`, `customField`, `performed`. `engaged`, `task`, and `ledgerStatus` are rejected until their phases.
- **Operand fields:** `rsvp` / `notResponded` take either `{ event }` or `{ production, match: 'all' | 'any', upcoming: boolean }`; `upcoming` is strictly `starts_at > evalAt`. `attendanceScore` takes `scope`, `measure` (`absencePoints`, `credit`, `rate`), `op`, `n`, and optional `weighted` (default true for credit/rate, forbidden for absence points). A rate threshold is in [0, 1]. `customField` takes `field` and a typed `test`; sensitive fields and non-person fields are rejected, and retired fields/options cannot be newly selected. Existing expressions can still resolve retired fields.
- **Calendar resolution:** `now` is the supplied instant, never a clock read. `asOf(date)` is the first instant of the local day, including a skipped midnight. `during` means overlap, not containment. `dates(from, through)` includes the entire `through` day and resolves to `[from's first instant, first instant of through + 1 day)`, or an open end for null. `last(n, unit)` is `[now - n calendar units, now)` in the org's zone, with Temporal's month/year constraining and DST behavior. Season dates use the shared `seasonRange()` from §2; `productionDates` uses §3's span (all events, including cancelled ones), or null when absent.
- **Production resolution:** only non-cancelled productions with a non-null anchor count. The anchor is §3's last non-cancelled event by `(starts_at, id)`, not the span's end. Filter to the explicit ensemble, or the default ensemble; without either, return null. Sort by `(anchor.start, production.id)`. If `k` is the first index with `anchor.end > now` (or the list length), current is `L[k]`, next is `L[k+1]`, previous(n) is `L[k-n]`; out-of-bounds references are null. Proposed and polling productions count. A subject resolves independently of now; subjectPrevious is the preceding eligible production in its ensemble, and subject season is its `seasonId`.
- **Season resolution:** sort by `(startsOn, id)`, with `today` in the org's time zone. If `k` is the last index with `startsOn <= today` (-1 before all seasons), current is `L[k]`, next is `L[k+1]`, previous(n) is `L[k-n]`. This holds the current season through gaps.
- **Expression-group re-evaluation:** expand per path, never from materialized membership. At an instant (`now` / `asOf`), the group's own defaults, relative references, `last` ranges, and RSVP/attendance visibility use that instant; explicit absolute dates keep their meaning. At a fact, explicit/defaulted `now` and event visibility become `atFact`; explicit `asOf` survives. Such a group cannot contain relative references, `last` ranges, or history operands, including through other groups. `during` on an expression group is rejected. Nested groups use the innermost time. Cycles throw, and diamond paths expand independently.
- **Resolved form:** `ResolvedAudience` contains concrete IDs (or null for a missing relative result), half-open instant ranges (or null for an empty result), and time nodes `instant`, `range`, or `atFact`. `rsvp`, `notResponded`, `attended`, `attendanceScore`, and `performed` carry `evalAt`; outside re-evaluated groups it is the supplied instant. SQL compilation follows in #38.
- **Bounds:** depth 12, 200 kind-bearing nodes (including time/range references), 50 boolean children, 2,000 unique people IDs, and 2,000 expanded nodes including time defaults. Untrusted input is bounded iteratively before recursive validation. Diagnostics contain contract paths and fixed codes only, never input values.

**Compiler core (2026-11, #38):** `evaluateAudience()`, `isAudienceMember()`, and `isInExpressionGroup()` in [`@tactus/audience`](../packages/audience/README.md) evaluate live, under the caller's tenant, with no materialized membership or cross-request cache.
- **Universe:** every OrgPerson in the org. Boolean predicates are never NULL, so `not` is the exact complement, even for an unset custom field.
- **Membership:** `InSection` includes descendants (retired definitions included) in any ensemble, using the shared `sectionSubtree()`; `HasRole` ignores an assignment's scope and means a holder of that role anywhere. Manual groups and position/role holders use their time-ranged facts; expression groups inline their resolved expressions.
- **Custom-field operators:** all types support `isSet` / `isNotSet`; text adds `eq`, `neq`, `contains`; number/date add `eq`, `neq`, `lt`, `lte`, `gt`, `gte`; select adds `eq`, `neq`, `in`; multi-select adds `hasAny`, `hasAll`; boolean adds `eq`; person-reference adds `eq`, `neq`. Text equality is case-sensitive and contains is case-insensitive, treating `%` and `_` literally. `isSet` excludes absent keys, JSON null, empty strings, and empty arrays. `neq` requires a set, correctly typed value; wrong types never raise, including numeric casts.
- **Fail closed:** unknown/dangling definition references throw `unknownReference`, never an empty set that `not` could turn into everyone. Tenant mismatch throws before catalog/member queries. A live group permission check returns false for a manual, unknown, or foreign group; errors from an expression propagate to its fail-closed caller.

**Production/event operands (2026-11, #120):**
- **Visibility:** use the shared `recordedAsOf()` for `recorded_at <= evalAt`, except that imported RSVPs are always visible. It supports aliases. `evalAt` is the supplied instant or the instant an expression group is re-evaluated at; there is no system-clock read.
- **Roster:** match production-level entries by category or state definition, at an instant or overlapping a range. Event overrides are intentionally ignored. The catalog loads spans and anchors from the shared schedule builders, including cancelled events in spans but not anchors.
- **RSVP event targets:** match visible answers; `notResponded` means no visible answer. Cancelled-event RSVPs still count.
- **RSVP production targets:** E contains the production's non-cancelled events whose effective event/production/type invitation mode is not `calendar_only`. With `upcoming`, require `starts_at > evalAt`, strictly. `rsvp(all)` requires nonempty E and a matching answer on every event; `rsvp(any)` requires one. `notResponded(all)` requires nonempty E and no visible answer on any event; `notResponded(any)` requires at least one unanswered event. An empty E or null production matches no one in all four cases.
- **Attendance:** match visible marks by category or value definition. Leave-sourced marks count normally; leave reasons are never read.
- **Audition stage:** match any of a person's auditions in the category, optionally in a resolved season. An omitted season ignores seasons; an explicit null relative result matches no one. Notes are never read.
- **Pipeline presets.** The audience tests parse, validate and evaluate the five shared definitions in `packages/domain/src/reports/pipeline.ts`. The pipeline commands install them as saved audiences (§10).

**History operands (2026-12, #119):**
- **`AttendanceScore`** counts events of productions that pass `countsForAttendance()`, including the production cancellation cutoff (§4). An event must have started by the evaluation instant and either belong to the selected production or start in the selected range `[from, to)`. An empty scope counts no events. Standalone events remain excluded.
- **Counted marks** are the policy engine's (§9, #62), so the two agree: a visible mark scores its own credit and points, whether or not the person was expected. A person expected (effectively `on_roster` at the event's start) at a past event with no visible mark has an unmarked absence: credit 0. An in-progress event without a mark scores nothing yet.
- **Measures**, with `w` the event's effective weight and `w′ = w` when `weighted`, else 1: `credit` is Σ credit × w′ over facts with a credit; `absencePoints` is Σ (1 − credit) × w, floored per fact under the org's `floor` rounding, and NULL credit scores 0; `rate` is Σ credit × w′ ÷ Σ w′ over facts with a credit. With no facts, `credit` and `absencePoints` are 0 and there is no rate, so no rate comparison matches (and `not` of one does).
- **`Performed`** counts each production `p` where (1) `p` isn't cancelled; (2) `p` has an anchor (§3: its last non-cancelled event by `(starts_at, id)`); (3) the anchor's `starts_at` is in `within` (`[from, to)`) and at or before the evaluation instant; (4) the person's effective roster category at the anchor event (override, else entry at its start) is `on_roster`; and (5) `where`, if any, holds at that fact. A person who never performed counts 0.
- **`AtFact`** is the production's anchor. `InSection` is the production's effective section (§3, #33: the override, else the assignment at the anchor, else the latest one in the span) in the section or one under it. Manual `InGroup`, `HoldsPosition`, `HasRole`, and `Roster` take the fact in force at the anchor's `starts_at`. An expression group is re-evaluated there, so its `Rsvp`, `NotResponded`, and `Attended` see what was recorded by then (imported RSVPs always), and `upcoming` means starting after the anchor. Explicit `now`, `asOf`, and `during` keep their own instants. `People`, `CustomField`, `Rsvp`, `NotResponded`, `Attended`, and `AuditionStage` written directly in `where` are evaluated as they are outside it.

## 6. Tasks, forms, auditions

| Entity | Key fields |
|---|---|
| **Task** | title, description, `due_at`, assignee kind (`person` / `audience_each` / `audience_any` / `position`), assignee reference, link (form / document / payment, nullable), visibility, calendar feed |
| **TaskCompletion** | task, org_person, completed_at, evidence reference (e.g., form response) |
| **Form** | fields (JSONB schema), public flag (embeddable), purpose tag (intake / permission / poll / waiver / tour-ID), purge-after rule |
| **FormResponse** | form, org_person (nullable for public submissions until matched), answers (data class per field), `submitted_at` |
| **AuditionStageDef** | name, order, category (`inquiry` / `scheduled` / `auditioned` / `accepted` / `waitlisted` / `declined` / `withdrawn`) |
| **Audition** | org_person, ensemble, season, stage, voice part (`section_id`, in the audition's ensemble), `inquired_at`, scheduled_at, notes (`sensitive`) |

**Rules:**
- **Task status:**
  - For `audience_each`, status is tracked per person.
  - For `audience_any` and `position`, one completion completes the task.
  - For `position`, the assignee follows whoever currently holds the office.
- **Tour ID forms** have a purge-after rule. A job hard-deletes responses N days after the linked production completes (ADR-017).
- **Public form submissions** create or match an OrgPerson (e.g., an audition inquiry creates an applicant).
- **Auditions (interview, 2026-11-01):** the voice part and `inquired_at` come from the Monday board. The stage, voice part, and dates are `directory`; only the notes are `sensitive`, readable with `auditions:read_sensitive` (§5).

**Task assignment rules (#85, #86, #380).** The [domain contract](../packages/domain/src/task-assignment.ts) accepts an assignment and personal completion facts. Keep the owner, deadlines and completion history private. It excludes case text and evidence. No workflow, event, API, table or permission is activated by these rules.

- Resolve `taskAssigneeAudience()` with the tenant's validated audience catalog. Use the relevant instant for a position so the obligation follows the office. A vacancy matches nobody. Pass only server-resolved members for this tenant, task and instant to `taskStatusAt()`.
- From the inclusive assignment instant, every current assignee matches `assigned` and exactly one of `done` and `not_done`. An incomplete task also matches `overdue` strictly after its due instant. Count authorized completions from assignment through the evaluation instant, including late completions. A completed shared task stays complete across office turnover.
- A future command must check permissions at the wall clock, lock the obligation and recheck membership before applying `taskCompletionDecision()`. The shared key omits individual ownership using a null person ID. Preserve the actual completer on the completion. Enforce uniqueness for shared keys as well as individual keys in storage.
- Visibility, retention of case data, delegation, reopening, and whether an audience's membership is live or frozen need decisions before persistence. The `task` audience operand still awaits tenant-backed data and compilation.

**Built (2026-11, #36):** the tables are `audition_stage_def` and `audition`, forced-RLS tenant tables with the audit recipe; see "Auditions" in [`packages/db/README.md`](../packages/db/README.md#auditions) and [`packages/commands/README.md`](../packages/commands/README.md#auditions).
- **Stages** are org-named, unique per org, each with a fixed category (`inquiry`, `scheduled`, `auditioned`, `accepted`, `waitlisted`, `declined`, `withdrawn`). **A stage's category can't change once any audition uses it** (`audition_stage_in_use`), as for roster states (§3); its name and order can.
- **One audition per `(org_person, ensemble, season)`** (the unique index `audition_key`). A person who re-inquires in the same season moves the same audition back through the stages; the stage history is the audit log and `audition.stage_changed` events.
- **Two columns beyond the original model**, both from the Monday board: `section_id`, the voice part, which must be in the audition's ensemble (`(org_id, section_id, ensemble_id) → section (org_id, id, ensemble_id)`), and `inquired_at`. The Monday import (#133) fills `org_person.bio`. Website and “how they heard” are optional, admin-only OrgPerson custom fields.
- **Data classes:** the stage, voice part, and dates are `directory`; **`audition_notes` is `sensitive`**. It's named for its column, not `notes`, because log redaction is by key: `audition_notes` and `auditionNotes` are redacted at any depth, and a bare `notes` would redact every `notes` field. No event, rejection, or error carries it, and `auditionStages()` never selects it; it reaches only `audit_log`'s `sensitive` row columns (#27), so a future history view must filter it.
- `auditionStages()` in `@tactus/db` is each audition's current stage and category; #38 compiles `AuditionStage` on it.

## 7. Music, assets, programs

| Entity | Key fields |
|---|---|
| **Work** | title, alternate title, composer, lyricist, language, duration, notes |
| **Edition** | work, arranger, publisher, voicing, key, catalog number, copyright holder/year, custom fields |
| **MusicFile** | edition, kind (`score` / `part` / `track` / `recording`), **part tags** (sections or free labels), storage key, uploaded_by |
| **PlannedPiece** | work, edition (nullable until chosen), production (nullable = org backlog), status (`idea` / `proposed` / `confirmed`), order, `premiere`, duration override, notes |
| **Register** | name (Music copies, Uniforms, Equipment, …), field definitions |
| **Asset** | register, label/number, edition (nullable, for music copies), condition, value fields, custom fields |
| **Loan** | asset, org_person, `valid_during` (out → returned), due date |
| **Program** / **ProgramItem** / **ProgramTemplate** | event; items with order, category, duration, assignee (person or position), edition (nullable), notes |

**Rules:**
- Files are visible to org members only (copyright policy); access is via short-lived presigned URLs (ADR-013).
- Members see files tagged with their effective section first.
- An asset has at most one open loan at a time (no overlapping `valid_during` per asset).
- **A production's set list** is its `confirmed` PlannedPieces in order. Moving a piece to another production or to the backlog is an update to its placement; the audit log keeps the moves (ADR-027).

## 8. Social and comms

| Entity | Key fields |
|---|---|
| **Comment** | subject (entity type + id), author, body (sanitized rich text), mentions (org_person ids), parent (for threads) |
| **Post** (bulletin) | title, body, audience, `expires_at` |
| **SuggestionCategory** | name, processor position, `allow_anonymous` |
| **Suggestion** | category, body, author (NULL when anonymous), status |

**Rules:**
- A comment inherits its subject's visibility.
- @mention autocomplete offers only people who can see the subject.
- Mentions produce notifications.
- A suggestion can be anonymous only if its category allows it.
- The notification model is in §11 (ADR-026).

### Mail (ADR-023)

| Entity | Key fields |
|---|---|
| **Group** (mail settings, when it has an address) | address local part, reply policy (`sender` / `recipient_choice` / `list`), `moderate_all`, unauthorized-sender action (`hold` / `reject`), archive access (`recipients` / `current_members`), `required`, subject prefix, attachment threshold |
| **ListOptOut** | group, org_person (single-state + audit) |
| **DeliveryPreference** | group, org_person, mode (`each` / `daily_digest` / `app_only`) |
| **Thread** | subject, started_at, group(s) |
| **ThreadMute** | thread, org_person |
| **Message** | thread, author (org_person, or external address), sent as (person / position), source (`email` / `app`), Message-ID, In-Reply-To, body (sanitized), raw storage key, status (`held` / `rejected` / `sent`), scheduled_at |
| **MessageRecipient** | message, org_person, address, delivery status (`sent` / `app_only` / `digest_pending` / `bounced` / `complained` / `suppressed`) |
| **ModerationItem** | message, reason (`unauthorized` / `auth_failed` / `moderated_list`), decision, moderator |
| **ReplyToken** | token, subject (comment / mention / bulletin), org_person, expires_at |
| **Suppression** (global, not tenant-scoped) | email address, reason, source event |

**Rules:**
- **MessageRecipient is the snapshot.** It's written once, when the message is sent, with one row per `(message, org_person)`. That uniqueness is what de-duplicates cross-posted messages.
- **Recipients-only archives:** a person can read a message only if a MessageRecipient row links them to it.
- **Each message's recipients** are the union of its target lists' audiences, minus ListOptOuts for those lists, minus Suppression.
  - Everyone in that set gets a MessageRecipient row, so they can read the message in the archive.
  - Delivery mode only decides **how** the message reaches them: email now, in tomorrow's digest, or in the app only.

## 9. Production ops (ADR-027) and escalation

| Entity | Key fields |
|---|---|
| **EngagementRole** | name (Violin I, Soprano soloist, Conductor, …), org-defined |
| **EngagementStageDef** | name, order, category (`prospect` / `offered` / `confirmed` / `declined` / `cancelled`) |
| **Engagement** | production, org_person, role, stage, fee kind (`flat` / `per_service`), fee amount (`personal`), checklist flags (contract sent, contract signed, W-9 received, music sent, paid), notes |
| **EngagementService** | engagement, event |
| **EngagementDocument** | engagement, kind (`contract_unsigned` / `contract_signed` / `w9`), storage key, data class (`w9` is `sensitive`) |
| **UploadLink** | engagement, purpose (`signed_contract` / `w9`), token hash, `expires_at`, `used_at` |
| **Payment** | engagement, amount, date, method, note (`personal`) |
| **CallList** / **CallListEntry** | role; org_person + rank |
| **Venue** | name, address, capacity, good-for tags, contacts (org_person references or plain entries), notes, custom fields (rates) |
| **VenueBooking** | event, venue, status (`hold` / `confirmed` / `contracted` / `paid`), cost |

**Rules:**
- An EngagementService's event belongs to the engagement's production.
- Engaged people aren't on the volunteer roster. `Roster(...)` never matches them; `Engaged(...)` does.
- Fees and payments are visible only to org admins, the production's manager, and the engaged person.
- An UploadLink works once, until it expires, and only for its one engagement and purpose. W-9 uploads go straight to `sensitive` storage and are never parsed.
- "Last hired" and the hire count are derived from Engagements. "Last used" for a venue is derived from events.

### Escalation
- **EscalationLadder / EscalationCase:** org-defined steps, visibility audience, notification templates, retention. Case notes are `sensitive`.
  - **Existing ladder.** Each step has a point threshold, name and guidance. Counting scopes are production, season and rolling window.
  - **Interview (2026-11-01):** the ladder also holds the at-risk threshold and whether projected absences count. A report schedule may override both.

**Built (2026-12, #62):** the tables are `escalation_ladder` (`ensemble_id`, `name`, `scope`, `window_days`, `at_risk_threshold` (NULL means no at-risk list), `at_risk_counts_projected`) and `escalation_step` (`ladder_id`, `position`, `threshold`, `name`, `guidance`), all `directory`. There is **one ladder per ensemble**. `attendance_policy.configure` creates or replaces it, and `evaluateAttendancePolicy()` in `@tactus/db` (also exposed through the `@tactus/commands` read API) is the one definition of every number, as of the clock's instant:
1. A person is **expected** at an event if their effective roster category at its start is `on_roster`. Candidates never are.
2. **Counted events** are non-cancelled events of productions in the ladder's ensemble whose type tracks attendance. For a cancelled production they must have started before cancellation. Standalone events aren't counted until invitations exist.
3. An event is **past** once it has ended, **in progress** from its start to its end, and otherwise **future**.
4. **Points so far** come from past and in-progress events. A visible mark scores its own points, expected or not. An expected person with no visible mark at a past event scores as credit 0, flagged `unmarked`. An in-progress event without a mark scores nothing yet.
5. **Projected points** come from future events. A visible mark (such as a leave mark) wins. Otherwise a visible RSVP `no` projects credit 0, `partial` projects 0.5, and anything else nothing.
6. An absence (a mark in the `absent` category, or an unmarked one) is **marked** if the person has a visible `no` RSVP whose answer was set at or before the event's start or came from an import. Otherwise it is **AWOL**. The [regression test](../packages/commands/src/attendance/policy.test.ts) checks that a member's `no` recorded exactly at the start yields `marked` and one recorded a microsecond later yields `awol`.
7. Each absence carries the **running total** of points through its event, in `(starts_at, id)` order.
8. The **step reached** is the highest whose threshold is at most the points (exact decimals).
9. **At risk:** the ladder (or the caller's override) has a threshold, the person is expected at an event in scope, and their points so far, plus projected ones if it says so, reach it.
10. **Scopes**, around an anchor event: `production` (its production's counted events), `season` (those of every production in the same ensemble and season), and `rolling_window` (the ensemble's counted events starting in `[at − window_days days, at]`, a day being 24 hours; nothing is projected).
11. With **no ladder**, the scope is the production, with no steps and no at-risk threshold.

**Target model ([D08–17](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities)).** Version policies by effective time within their tenant and ensemble. Resolve the production’s adopted version before evaluation. For production-scoped edits, existing productions keep their current rules unless explicitly selected. Preview entries and exits, support explicit adoption and compare alternatives without side effects. Keep policy history separate from the schedule definition used for replay.

Evaluate weighted points, percentages, consecutive absences, required events and categories with composable conditions. Reuse the evaluator for reports, warnings and cases. Deduplicate actions per tenant, person, step and period by default. Isolate advanced recurrence from historical evaluation. Record an authorized override and notify configured leaders without vetoing the action. Use the [Cantori guidance](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) as editable preset content.

**Policy versions (2027-01-02, #377).** Each configuration saves the complete ladder and ordered steps in `attendance_policy_version`. A version applies from its inclusive effective instant. Later revisions win ties. Read the effective version at the report instant and check permissions at the wall clock. A first configuration covers existing productions. Later production-scoped changes grandfather existing productions unless an administrator explicitly selects them in `attendance_policy_adoption`. Season and rolling rules follow the ensemble. A pre-upgrade ladder has a baseline at migration only. Earlier definitions are unavailable. Saving and comparing versions initiate no follow-up or delivery.

## 10. Import, evaluation, and reports (ADR-024)

**Built (2026-12-29, #65).** Each `pipeline_section` orders one manual or expression group in the next-production pipeline and marks it for action or information. The optional preset key identifies one of five ordinary saved audiences covering undecided singers, returners, joining and uncommitted auditionees, and departures. Membership is evaluated live at the requested instant. Deleting the group removes its section.

**Built (2026-12-29, #139).** Each ReportSchedule names a registered kind, its parameters, a set of ISO weekdays and a local time in the org zone, one to ten audience or position recipients, an optional Reply-To position, and an active flag. Kind code decides whether to send. One `report_run` per scheduled instant records the result, recipient count, access exclusions and any fixed failure code. Changes invalidate pending plans. Deletion removes runs while retained notifications keep their origin ID.

| Entity | Key fields |
|---|---|
| **ImportSource** | connector (`choirgenius` / `monday`), `secret_ref` (a SecretStore reference, never the secret itself), last fetched |
| **ImportProfile** | sources, saved decisions: identity matches, taxonomy mapping, production boundaries, value mappings |
| **ImportRun** | profile, initiating actor, org name and time zone for mapping, mode, `wipe` (default false), `wiped_at` (nullable instant), progress, counts, start and finish times, error code and status (`queued`, `fetching`, `mapping`, `awaiting_review`, `committing`, `committed`, `failed`, `cancelled`). Source snapshots stay in private object storage. The preview combines run counts and review items. |
| **ImportDecision** | profile, review kind, subject key, subject fingerprint and validated choice. Replay requires the same fingerprint. |
| **ImportReviewItem** | one `import_review_item` per run, kind and subject key, with fingerprint, proposal, default, blocking flag, sort key and status (`pending`, `decided`, `defaulted`). Proposals exclude sensitive fields. |
| **ImportReviewCluster** | one `import_review_cluster` per available target in a run, with elected external key, revision, display name, normalized emails and short source context |
| **ExternalRef** | source, external type, external ID, Tactus entity type + id, creating run (when known), whether first bound as an alias, whether the preferred person key |
| **ReportSchedule** | report kind (`rehearsal_debrief` / `pre_rehearsal` / `pipeline` / …), schedule, recipients (audience or position), send conditions, parameters (overrides of the ladder's at-risk threshold and whether projected absences count) |
| **CapturedMail** | `org_id`, `id`, `origin` (report / reminder / list / notification), `origin_id`, `reason` (not_allowlisted / replay), `as_of` (replays only), `intended_recipients`, `from_header`, `reply_to`, `subject`, `text_body`, `html_body`, `headers`, `idempotency_key`, `captured_at` |
| **MailAllowlistEntry** | `org_id`, `id`, normalized `address`, optional `note`, `created_at`. **Interview (2026-11-01):** a tenant table managed by org admins, at most 50 per org (revisit before public signup). It replaces the allowlist on Org. |
| **PipelineSection** | a saved audience shown in the next-production pipeline view, and its order (interview, 2026-11-01) |

**Rehearsal debrief (#63).** The `rehearsal_debrief` ReportSchedule kind selects the latest counted event of an allowed type ending in the configured lookback, including the scheduled instant. It shows section attendance, prior notice, missing marks, policy guidance, flagged values and unexpected marks. Production roster and candidate counts use the report instant. Risk follows the ensemble's policy scope and optional report overrides. Event attendance readers, including group-scoped section leaders, can see the whole choir. The report excludes notes, reasons and addresses.

**Pre-rehearsal dashboard (#64).** The `pre_rehearsal` ReportSchedule kind uses the next or in-progress attendance-tracking production event of an allowed type. It sends on the event’s local start date. Among expected singers, an excused mark takes precedence over intent. Yes, Partial and Virtual are confirmed. Other columns count Maybe, Absent and Not marked. Event attendance readers, including group-scoped section leaders, see all sections without notes or leave reasons.

What the old Cantori reports become: nags and welcome emails are ReminderRules (§11), and report emails are notifications in the Admin reports category. Report emails carry no member email addresses; names link to the app (interview, 2026-11-01).

**Rules:**
- `ImportSource.secret_ref` is an opaque `gsm:<id>` or `file:<id>` reference (#47). The ID is `tactus-<name>-<12 lowercase hex digits>`. Use [`parseSecretRef()`](../packages/secrets/README.md) before use. Keep the reference out of logs because the name can include org and source IDs.
- A ChoirGenius source is bound to its site (the origin of `baseUrl`) once credentials are set or an `ExternalRef` points to it. This keeps stored credentials and imported IDs tied to the same choir. The label and `historyFrom` remain editable outside active runs.
- `ExternalRef` is unique per `(org, source, external type, external ID)`. Re-imports and incremental refresh upsert through it.
- **Built (2026-12-29, #134).** Org administrators can link an unmatched record to a current identity cluster. The target’s preferred key remains primary and the new key becomes an alias. A stale link requires review. The picker uses only personal preview fields, contributes no review counts and is purged with review items during a wipe. Production proposals list events after the reviewed assignments, with the approved type and effective weight.
- **Built (2026-12-29, #56).** Each run fixes the org name and time zone for preview and commit. An import retry uses only preexisting external references to match people. Each new binding records its creating run so a partially committed alias cannot change the reviewed identity or its history keys. Commit validates every binding. Each person can have one preferred key per org. Commit records the reviewed key so a surviving alias can take over if the original key disappears. It stays preferred through evaluation wipes that preserve the administrator, including when the original key returns. A partition must keep the references to the same existing person together.
- **Fetched source data** is stored in object storage and parsed in the worker. An import commits only while the org's `status` is `evaluation` (interview, 2026-11-01).
- **Built (2026-12, #126).** The profile preset stays fixed throughout an active run so preview and commit use the same mapping rules. The run retains the completed upload ID for each source across an evaluation wipe.
- **Built (2026-12-29, #52).** [Wipe and re-import](../packages/import/README.md#wipe-and-re-import) requires evaluation status, the exact org slug and a previous run that committed or failed after committing a batch. A failure before the first committed batch can be retried directly. After fetching all sources and reviewing new or changed items, the worker wipes at commit and replays the saved profile. A new pending item can return the run to review after the wipe. The `wiped_at` marker prevents another purge.
  - **Anchors** are account-linked OrgPersons with an org-wide `org_admin` assignment active at the wipe instant. At least one anchor must have an open-ended assignment because the wipe removes future grants. The wipe keeps every anchor’s account link, profile fields, active admin assignment and external refs. It clears custom values with their field definitions and rolls back unless every anchor still qualifies for `login_access`. The wipe policy preserves import settings and run history, org settings, policy bindings and the mail allowlist.
  - The purge retains only the initiating run’s original `import.run_started` event from earlier domain history. It removes earlier runs’ events and audit history for purged tables. The retained event links to the run’s insert audit (ADR-022).
- **Built (2026-11, #60).** Evaluation mail goes only to allowlisted addresses. One CapturedMail row holds the other distinct recipients per message. Replays capture everyone, including in live orgs. The admin outbox always shows the current captures. Wipes preserve MailAllowlistEntry and purge CapturedMail.
- **Replay (#61).** A current org admin can replay one report schedule or reminder rule at a past or present instant. Use its current definition even if inactive, with the chosen instant in place of cadence or offset. A relative reminder takes one matching subject. Read recorded data, approved leave and caps as of that instant. Capture each addressed message once and record one `scheduled_run.replayed` event even for an empty plan. Replays never send, enqueue jobs or alter notifications, run history or caps.
- **Time travel** is set per request (`Tactus-As-Of`), kept per tab. A current org admin can pin the domain clock to a past instant. Commands are rejected while it's set.
  - **Interview (2026-11-01).** Permission checks and role-assignment activity always use the wall clock (§5). A replay of a scheduled run is a command that takes its instant in the body, so it's never sent under time travel.

## 11. Notifications (ADR-026)

**Built (2026-12-29, #140).** The [reminder presets](../packages/notify/README.md#reminder-presets) install editable rules and templates. `unanswered_rsvp_nag` lists each singer's unanswered upcoming events, optionally filtered by type. The `recipient.unanswered_events` list excludes events whose effective invitation mode is `calendar_only`. A rule using this list skips an otherwise eligible recipient with no qualifying event and counts them in `reminder_run.suppressed_empty`. The `welcome_new` and `welcome_returner` rules target members joining the subject production after sitting out its predecessor. Acceptance in the subject season distinguishes new members from returners.

**Built (2026-12-29, #69).** `reminder_rule` stores a weekly local cadence or a minute offset from an event or the first non-cancelled event of a production. Rules can filter by event type or select an ensemble (defaulting to the org's default). Cancelled subjects never fire. `reminder_run` records one outcome per rule and event ID, production ID or recurring local date. Moving a subject cannot repeat its run. `reminder_skip` tracks missed relative occurrences by subject key and fire time, separately from completed runs. Each person gets at most one notification per run. Approved leave covering the local fire day or the subject event suppresses it. The cap defaults to one per person per rule per 24 hours. Urgency is normal or low, and the category excludes account security. See the [invariant 22 tests](../packages/mail/src/reminders.test.ts).

**Built (2026-12-29, #68).** `notification` records a source as `origin` (report or reminder), `origin_id` (schedule or rule) and `run_id`. The unique key `(org_id, run_id, recipient_org_person_id)` enforces one inbox item per person per run. The rendered `email` is stored at commit and is null when there is no address. `notification_delivery` records the result per channel. Inbox state (`read_at`, `done_at`, `archived_at`) and `opened_at` await #88.

**Built (2026-12-29, #67).** The org-scoped `message_template` stores a unique name, kind, subject, Markdown body, catalog version and update instant. The version 1 catalogs cover `event_relative`, `production_start_relative` and `recurring`. [Catalog tests](../packages/notify/src/templates/catalogs/catalogs.test.ts) enforce invariant 21 on every field, including list items.

| Entity | Scope | Key fields |
|---|---|---|
| **NotificationSettings** | Global (person) | digest time, quiet hours (start/end, in the display zone) |
| **NotificationPreference** | Org | org_person, category, channels (`push` / `email`) |
| **NotificationCategoryPolicy** | Org | category, default channels, `mandatory_email` |
| **PushDevice** | Global (person) | provider token, platform, `last_seen_at`, `revoked_at` |
| **MessageTemplate** | Org | kind, subject and body (Liquid), merge-field catalog version |
| **ReminderRule** | Org | trigger (`event_relative` / `production_start_relative` / `task_due_relative` / `recurring`), offset or schedule, audience (AST), template, category, urgency, Reply-To position (nullable = no-reply), frequency cap, `active` |
| **Notification** | Org | recipient org_person, category, urgency, subject (entity type + id), source (domain event or rule run), payload (no `sensitive` values), `read_at`, `done_at`, `archived_at` |
| **NotificationDelivery** | Org | notification, channel (`push` / `email` / `digest`), status (`queued` / `held` / `sent` / `captured` / `bounced` / `failed`), `sent_at`, `opened_at` (email only), provider message ID |

**Rules:**
- The inbox is per org: it lists that org's Notifications for the person.
- Notifications are hard-deleted 1 year after creation. Their deliveries go with them.
- An org's admins can see `read_at` and `opened_at` for notifications the org sent. Open tracking follows the org setting.
- **Leave (interview, 2026-11-01):** a reminder rule skips a person on approved leave on the day it fires, and drops the events their leave marked from the list each person gets.
- **Reply-To (interview, 2026-11-01)** carries the Reply-To position's current holders' addresses, at most 5.

## 12. Calendar feeds (ADR-025)

| Entity | Scope | Key fields |
|---|---|---|
| **FeedToken** | Global (person) or org | kind (`my_schedule` / `org_feed`), person, org + CalendarFeed (for `org_feed`), token hash, `revoked_at` |

- **My schedule** is one feed per person, spanning all of their orgs.
- **Org feeds** are per person and per CalendarFeed, and contain what that person can see. Each event goes to its type's feed unless the event overrides it; tasks name their feed.
- **The public feed** has one URL per org, needs no token, and contains only `public` events.

## 13. API credentials and webhooks (ADR-028)

A valid session identifies the person and session. It grants no organization access by itself. Code requests, verification and lookup use the anonymous audit actor. Sign-out uses the signed-in person. The worker provisions logins as a system actor with purpose `job.auth.bootstrap_people` through `person.create`.

| Entity | Key fields |
|---|---|
| **ServiceAccount** | name, role assignments (like an OrgPerson's), created_by |
| **ApiCredential** | kind (`service_account` / `pat` / `oauth` / `kiosk`), owner (service account, or org_person for PAT/OAuth, or the pairing admin for kiosk), OAuth client (nullable), scopes, data-class ceiling, token hash, visible prefix, device label (kiosk), `last_used_at`, `expires_at`, `revoked_at` |
| **OAuthClient** (global, after cutover) | name, redirect URIs, publisher, `public` flag |
| **WebhookEndpoint** | owner credential, URL, signing secrets (current + previous during rotation; via SecretStore), event types, status (`active` / `disabled`), consecutive failures |
| **WebhookDelivery** | endpoint, domain event, attempt count, status (`pending` / `delivered` / `failed`), last response code, `next_attempt_at` |
| **IdempotencyRecord** | credential, key, request hash, stored response, `expires_at` |

**Rules:**
- An audit row's actor is a person, a service account, or a credential acting for a person. `SET LOCAL` carries whichever it is.
  - **2026-11, #27:** a public, unauthenticated request (a form submission, upload link, or unsubscribe; ADR-028) is the `anonymous` actor kind, with no actor ID and a required request ID. Only migrations may write with no actor at all.
  - **Interview (2026-11-01):** imports, seeding, and jobs write as the `system` actor kind, which names its job or purpose. A command admits it only if the command opts in.
    - **2026-11, #114:** a `system` actor has a named purpose (such as `seed.synthetic`, `import.commit`, or `job.<task>`), no ID, and a required request ID. It's accepted only by commands that list its purpose, which skip `authorize` for it, and every audit row and domain event it writes records the purpose (`actor_purpose`). Only the worker entrypoint may build one, so no request carries it (invariant 43).
- A credential's effective permissions are its owner's permissions intersected with its scopes and data-class ceiling.
- A `kiosk` credential can only read the expected roster for the day's events (names, photos, sections) and write check-ins, for one org (ADR-030).
- **Offline writes** (ADR-030) arrive with the device's `recorded_at`, clamped to the server's current time. For RSVPs and attendance, the latest `recorded_at` wins.
  - **Interview (2026-11-01):** a losing write changes nothing and emits a `rsvp.write_superseded` or `attendance.write_superseded` domain event with its value and `recorded_at`.

## 14. Platform governance (ADR-029)

| Entity | Scope | Key fields |
|---|---|---|
| **OrgRequest** | Global | org name, website, type, size, contact, status (`pending` / `approved` / `rejected`), reviewer, notes |
| **AbuseReport** | Global | reporter (nullable), org, subject (message, file, public page), reason, status, resolution |
| **EnforcementAction** | Global | org, from/to enforcement state, reason, operator, `notified_at` |
| **DmcaNotice** | Global | org, file(s), claimant, status (`received` / `taken_down` / `countered` / `restored`), dates |
| **SupportGrant** | Org | granted_by (org admin), `valid_during`, reason |
| **SupportAccessLog** | Org | grant (nullable = break-glass), operator, resource accessed, timestamp |
| **AddedNotice** | Org | org_person, `sent_at`, `opted_out_at` |

Org gains `tier` (`probation` / `standard` / `patron` / `patron_plus`), `enforcement_state` (`active` / `restricted` / `suspended`), and `last_login_at`.

| Entity | Scope | Key fields |
|---|---|---|
| **UsageCounter** (ADR-031) | Org | metric (`storage_bytes` / `emails_sent`), day, value |
| **QuotaGrace** (ADR-031) | Org | year, `valid_during` (30 days) |

**Rules:**
- No list mail reaches an OrgPerson until their AddedNotice has been sent.
- A `restricted` org sends no outbound mail and serves no public pages. A `suspended` org is read-only, except for export.
- Operator reads of tenant data require an active SupportGrant or break-glass. Either way, every read writes a SupportAccessLog row, which the org can see.

## 15. Ledger (ADR-035; ships v1.x)

| Entity | Key fields |
|---|---|
| **FeeSchedule** | name, amount, frequency (`season` / `term` / `year`), audience (AST), due date rule, grace days, `active` |
| **LedgerEntry** | org_person, kind (`charge` / `payment` / `credit` / `reversal`), amount (`personal`), date, memo, source (fee schedule, one-off charge, payment claim, admin), reverses (entry, for `reversal`), reason (`sensitive`, for credits) |
| **PaymentClaim** | org_person, amount, method, date, note, status (`pending` / `confirmed` / `rejected`), confirming admin |

Org settings gain a currency and payment instructions (Venmo, Zelle, and cheque details, plus a memo-code format).

**Rules:**
- A person's balance in an org is the sum of their LedgerEntries.
- Confirming a PaymentClaim writes one `payment` entry.
- Overdue means a charge is unpaid past its due date plus the schedule's grace days.

## Invariants (each one gets a test)
1. A reference to another org's row fails at the database (composite foreign keys).
2. An org-A request for an org-B resource returns 404 (cross-tenant tests, ADR-021).
   - [`cross-tenant.test.ts`](../apps/api/src/cross-tenant/cross-tenant.test.ts) (2026-12, #22) uses the [fixture registry](../apps/api/src/cross-tenant/) to check an own-org control, a foreign org, foreign path and query IDs together and individually, and foreign body references.
3. No overlapping `valid_during` ranges for the same key in any time-ranged table.
   - Every time-ranged table proves it by calling `describeNoOverlap()` from `@tactus/test-db` (2026-11, #29). `section_assignment` does in [`packages/test-db/src/structure.test.ts`](../packages/test-db/src/structure.test.ts) (#31), and `roster_entry` in [`packages/test-db/src/rosters.test.ts`](../packages/test-db/src/rosters.test.ts) (#33).
4. One Rsvp and one Attendance per `(org_person, event)`. Tests: [`packages/test-db/src/attendance.test.ts`](../packages/test-db/src/attendance.test.ts) and [`packages/commands/src/attendance/attendance.test.ts`](../packages/commands/src/attendance/attendance.test.ts).
5. Attendance only on events whose type tracks attendance. Tests: [`packages/test-db/src/attendance.test.ts`](../packages/test-db/src/attendance.test.ts) and [`packages/commands/src/attendance/attendance.test.ts`](../packages/commands/src/attendance/attendance.test.ts).
6. A leave never overwrites a non-leave attendance mark. Tests: [`packages/test-db/src/attendance.test.ts`](../packages/test-db/src/attendance.test.ts) and [`packages/commands/src/attendance/attendance.test.ts`](../packages/commands/src/attendance/attendance.test.ts); end to end through approval and withdrawal (#117), [`packages/commands/src/leave/leave.test.ts`](../packages/commands/src/leave/leave.test.ts).
7. Production state transitions follow the state machine.
8. Expression groups form a directed acyclic graph. Tests: [`packages/commands/src/audience/audience.test.ts`](../packages/commands/src/audience/audience.test.ts).
9. Audience compilation emits only parameterized SQL. #38 covers exact SQL snapshots and literal invariance in `packages/audience/src/compile.test.ts`.
   - 2026-12-27 (#39) added `packages/audience/src/compiler-fuzz.test.ts` for statement shape, parameter binding and parser robustness. In the same directory, `equivalence.test.ts` compares results with an independent in-memory evaluator for two synthetic organizations and checks hostile literals, tenant isolation, complements and error redaction.
10. `sensitive` values never appear in logs, Sentry events, emails, or push payloads (enforced with a redaction test over fixtures).
    - [Template previews and author test sends](../apps/api/src/message-templates.test.ts) check the rendered response, captured mail, delivered MIME and logs with sensitive OrgPerson canaries.
    - The harness (2026-10-23, #23) is `canary()`, `expectNoCanaries()`, and `captureLogs()` from `@tactus/observability/testing`. [`packages/observability/src/invariant-10.test.ts`](../packages/observability/src/invariant-10.test.ts) plants a canary in every `sensitive` column of the synthetic fixture schema and of the production schema, logs it in every row and error shape, including real Drizzle and Postgres errors, and checks that no canary reaches the output.
    - [Notification email](../packages/mail/src/invariant-10.test.ts) (#68) checks every merge catalog through the stored inbox, evaluation capture, recording provider, delivery rows and logs.
    - Each sink adds its own scenario to this test, including logs (#23), server Sentry (#50), [browser (#147)](../apps/web/src/sentry.test.ts), mail (#66, #68) and push (#88). See [the package README](../packages/observability/README.md#adding-a-sink-to-the-invariant-10-test).
    - `AppError` (2026-11, #104) is covered by [`packages/observability/src/invariant-10-app-error.test.ts`](../packages/observability/src/invariant-10-app-error.test.ts): canaries in `details` and in `cause`, including real Drizzle and pg errors, never reach the logs. The mail transports' scenario (2026-11, #66) is [`packages/mail/src/invariant-10.test.ts`](../packages/mail/src/invariant-10.test.ts): what a message carries reaches no log line or error, whatever the server replies. An `AppError` thrown from an API route logs only its `errorName` ([`apps/api/src/app-error.test.ts`](../apps/api/src/app-error.test.ts)).
    - Hosted deployments (#123) extend this check to request, database and provider logs. Before #83 use synthetic canaries to verify that credentials, SQL parameters and failed row values stay out of diagnostics, including during emergency access and a restore drill. Record coverage gaps and resolve them with the operator. See [runtime checks](../infra/README.md#before-rollout-and-real-imports).
11. A production section override belongs to the production's ensemble.
    - The tests (2026-11, #33) are "invariant 11 and override integrity" in [`packages/test-db/src/rosters.test.ts`](../packages/test-db/src/rosters.test.ts) (the 3-column foreign keys, including a cascaded ensemble change) and the `section_not_in_ensemble` and `production_has_section_overrides` rejections in [`packages/commands/src/rosters/rosters.test.ts`](../packages/commands/src/rosters/rosters.test.ts).
12. Account deletion leaves every OrgPerson intact, with `person_id = NULL`.
    - The tests (2026-11, #115) are "person.delete (invariant 12)" in [`packages/commands/src/people/sync.test.ts`](../packages/commands/src/people/sync.test.ts).
13. Seasons don't overlap within an org.
    - The tests (2026-11, #31) are "invariant 13: seasons" in [`packages/test-db/src/structure.test.ts`](../packages/test-db/src/structure.test.ts) (the `season_no_overlap` exclusion constraint) and the `season_overlap` rejections in [`packages/commands/src/structure/structure.test.ts`](../packages/commands/src/structure/structure.test.ts).
14. While an org is in `evaluation`, no mail leaves for an address that isn't on its allowlist.
    - The seeded test “invariant 14” in [gate.test.ts](../packages/mail/src/evaluation/gate.test.ts) checks delivery and capture across 500 envelopes (2026-11, #60).
15. Wipe-and-reimport is rejected for a `live` org. Both `requireEvaluation()` (#58) and the database function `tactus_purge_org_history()` check and lock the evaluation org (#128).
    - [Replay tests](../packages/import/src/replay.test.ts) cover start and go-live before the commit job. [Purge tests](../packages/commands/src/wipe.test.ts) exercise the underlying database guard.
16. Every command fails while a time-travel instant is set.
    - The hook and its test over every registered command (2026-11, #28) are in [`packages/commands/src/hooks.test.ts`](../packages/commands/src/hooks.test.ts): `runCommand()` refuses before parsing, connecting, or reading the clock.
    - [API tests](../apps/api/src/time-travel.test.ts) exercise every documented write, command refusal and attempted inserts on read paths (2026-11, #59). [Transaction tests](../packages/commands/src/run.test.ts) check read-only enforcement, RLS and the wall clock. [Attendance tests](../packages/commands/src/attendance/attendance.test.ts) cover visibility at microsecond boundaries.
17. No code reads the system clock directly; the time always comes from the injected `Clock` (lint rule). Better Auth's internal reads are a documented library exception (ADR-009).
    - The [`tactus/no-system-clock` tests](../tooling/eslint-plugin-tactus/src/rules/no-system-clock.test.ts) cover direct reads through `Date` and `Temporal.Now` and allow `clock.now()` (#13).
18. Every EventSeries is bounded, and none of its generated occurrences falls on a BlackoutDate unless that date was explicitly added.
19. Attendance can't be recorded for a cancelled event. Tests: [`packages/test-db/src/attendance.test.ts`](../packages/test-db/src/attendance.test.ts) and [`packages/commands/src/attendance/attendance.test.ts`](../packages/commands/src/attendance/attendance.test.ts).
20. ICS feeds never include `sensitive` values, and a revoked feed token returns 404.
21. No message template can reference a `sensitive` field. [Catalog sources](../packages/notify/src/templates/catalogs/catalogs.test.ts), [projection and rendering](../packages/notify/src/templates/engine.test.ts), [save-time validation](../packages/commands/src/notify/message-template.test.ts), [API errors](../apps/api/src/message-templates.test.ts).
22. A reminder rule never messages a person on approved leave on the day it fires, never lists an event their leave marked, and never messages the same person twice in one run (wording updated in the interview, 2026-11-01).
    - RSVP reminders omit calendar-only events from each recipient's unanswered list and skip the recipient if that list is empty (2026-12-29, #140).
    - The [notification schema](../packages/test-db/src/notifications.test.ts) and [commit tests](../packages/mail/src/notifications.test.ts) cover duplicate recipients and repeated runs (#68). The [reminder tests](../packages/mail/src/reminders.test.ts) cover leave, overlapping audiences, concurrent ticks and rescheduling (#69). They also cover invitation-mode precedence, empty unanswered lists and subject-relative welcomes (#140).
23. Push is never delivered during a person's quiet hours unless the notification is urgent.
24. An EngagementService's event belongs to the engagement's production.
25. An UploadLink accepts exactly one upload, before it expires, for its one engagement and purpose.
26. `Roster(...)` audiences never include a person only because they have an Engagement.
27. An API credential never exceeds its owner's permissions, and reads an area's `sensitive` values only with that area's `read_sensitive` (per area since the interview, 2026-11-01).
28. A webhook URL that resolves to a private, link-local, or metadata address is rejected when subscribing and at delivery. The address rules are `classifyAddress()` and `checkUrl()` in `@tactus/http-guard`, tested there; the webhook task adds the subscribe and delivery tests.
29. Webhook payloads never include `sensitive` values.
30. Reusing an Idempotency-Key with a different request body returns 422, not a second write.
31. No list mail reaches a person before their AddedNotice was sent.
32. A `restricted` or `suspended` org sends no outbound mail.
33. Every operator read of tenant data has a SupportAccessLog row.
34. A late-arriving offline write never overwrites a value with a later `recorded_at`. Tests: [`packages/test-db/src/attendance.test.ts`](../packages/test-db/src/attendance.test.ts) and [`packages/commands/src/attendance/attendance.test.ts`](../packages/commands/src/attendance/attendance.test.ts).
35. A `kiosk` credential can't read anything beyond the day's expected roster, or write anything but check-ins.
36. Being over quota never blocks reads, exports, RSVPs, attendance, login codes, account and security mail, or urgent notifications.
37. LedgerEntries are never updated or deleted, except by tenant purge or person purge. An entry can be reversed at most once.
38. With a tenant set, the app role can't read or write another org's rows, even with a query that omits `org_id` (forced RLS).
    - The test (2026-10, #21) is the isolation suite in [`packages/test-db/src/rls.test.ts`](../packages/test-db/src/rls.test.ts), which runs as `tactus_app` against synthetic tables created with the generated DDL plus FORCE.
39. Every insert, update, or delete of a row in a `public` table writes exactly one audit row in the same transaction. Audit rows are never updated or deleted except by purge (the wipe of an evaluation org, #128, is a purge).
    - A [wipe](../packages/commands/src/wipe.test.ts) deletes an evaluation org's purge-table rows, domain events and their audit history in one transaction, without changing any other org (NEW-52a-1 in #128). The sole [replay exception](../packages/import/src/replay.test.ts) keeps the initiating `import.run_started` event (#52).
    - The tests (2026-11, #27) are the capture and append-only suites in [`packages/test-db/src/audit.test.ts`](../packages/test-db/src/audit.test.ts), plus `checkAuditCoverage()` on the migrated template.
40. A write without `tactus.now`, or an app-role write without an actor, fails.
    - The test (2026-11, #27) is the fail-closed suite in [`packages/test-db/src/audit.test.ts`](../packages/test-db/src/audit.test.ts).
41. Every org-scoped command that writes appends at least one domain event in the same transaction, and each event records that transaction's ID.
    - The tests (2026-11, #28) are "running a command" in [`packages/commands/src/run.test.ts`](../packages/commands/src/run.test.ts).
42. A time-ranged fact changes only by closing its open range; its start and its other columns never change.
    - The tests (2026-11, #29) are the guard suite that `describeNoOverlap()` generates, run for `synthetic_membership` in [`packages/test-db/src/facts.test.ts`](../packages/test-db/src/facts.test.ts) and by each product fact table.
43. A `system` actor writes only through commands that list its purpose; no request carries one. (NEW-28-system-jobs-1 in #114's spec.)
    - The tests (2026-11, #114) are in [`packages/commands/src/system.test.ts`](../packages/commands/src/system.test.ts), the system cases of the fail-closed suite in [`packages/test-db/src/audit.test.ts`](../packages/test-db/src/audit.test.ts), and "the system actor" in [`apps/api/src/structure.test.ts`](../apps/api/src/structure.test.ts), which keeps `@tactus/commands/system` and the literal `kind: 'system'` out of `apps/api/src/` except the worker entrypoint.
44. There is at most one OrgPerson per `(org, person)`. (NEW-30-1 in #30's spec.)
    - The test (2026-11, #30) is "invariant 44" in [`packages/test-db/src/people.test.ts`](../packages/test-db/src/people.test.ts): a second OrgPerson with the same `person_id` in one org fails with `23505` (the partial unique index `org_person_person_key`); the same person in two orgs, and any number of unlinked OrgPersons, succeed.
45. A section's parent, and a section assignment's section, belong to the same ensemble, and the section hierarchy has no cycles. (NEW-31-1 in #31's spec.)
    - The tests (2026-11, #31) are "invariant 45" in [`packages/test-db/src/structure.test.ts`](../packages/test-db/src/structure.test.ts): a parent or an assignment's section in another ensemble fails with `23503` (3-column composite foreign keys to `section_ensemble_key`); self-parenting fails with `23514`; two- and three-step cycles fail with `P0001` from `tactus_section_no_cycle()`, whose messages hold no values; and two concurrent re-parentings can't both commit. Through the commands, they're `ensemble_mismatch` and `section_cycle` ([`packages/commands/src/structure/structure.test.ts`](../packages/commands/src/structure/structure.test.ts)).
46. At most one requested or approved leave covers any date for a person. (NEW-34-leave-1 in #117's spec, K11.)
    - The tests (2026-11, #117) are "invariant 46" in [`packages/test-db/src/leave.test.ts`](../packages/test-db/src/leave.test.ts): two active leaves over one date fail with `23P01` (the partial exclusion constraint `leave_active_no_overlap`); denied, withdrawn, and adjacent ones succeed. Through `leave.request` it's `leave_overlap` ([`packages/commands/src/leave/leave.test.ts`](../packages/commands/src/leave/leave.test.ts)).
47. A person's edit reaches an org's copy only for fields the person shares with that org and the org hasn't overridden. (NEW-30b-1 in #115's spec.)
    - The tests (2026-11, #115) are "person.update_profile (invariant 47)" and the sharing and override tests in [`packages/commands/src/people/sync.test.ts`](../packages/commands/src/people/sync.test.ts).
48. Every org has exactly one `login_access` binding, and it can be changed but never removed. (NEW-policy-binding-1 in #154's spec.)
    - Defaults, backfill, uniqueness and fixture coverage are in [`packages/test-db/src/policy-binding.test.ts`](../packages/test-db/src/policy-binding.test.ts); same-transaction org creation and `required_policy` command guards are in [`packages/commands/src/people/policy-binding.test.ts`](../packages/commands/src/people/policy-binding.test.ts). Migration/purge operations remain privileged maintenance paths.
49. Every org starts in `evaluation`, and its `status` only moves from `evaluation` to `live`, once. (NEW-58-1 in #58's spec.)
    - The tests (2026-11, #58) are [`packages/test-db/src/org-lifecycle.test.ts`](../packages/test-db/src/org-lifecycle.test.ts) for the database guard, and "org.go_live" in [`packages/commands/src/people/go-live.test.ts`](../packages/commands/src/people/go-live.test.ts) for the command.
50. No org goes live while a go-live gate is unmet. (NEW-58-2 in #58's spec.)
    - The tests (2026-11, #58) are "go-live gates" in [`packages/commands/src/people/go-live.test.ts`](../packages/commands/src/people/go-live.test.ts), plus [`packages/commands/src/people/go-live-structure.test.ts`](../packages/commands/src/people/go-live-structure.test.ts), which keeps an ungated `goLive()` call out of shipped code.
51. Every sensitive SQL column maps to one permission area. [Coverage tests](../packages/commands/src/permissions/sensitive-columns.test.ts) include a synthetic unmapped column.
52. Permission grants follow §5 at the supplied wall-clock instant on tenant-visible targets. The [role matrix](../packages/commands/src/permissions/matrix.test.ts), [checker](../packages/commands/src/permissions/checker.test.ts) and [live scope tests](../packages/commands/src/permissions/resolvers.test.ts) cover scope, time and failure cases.
53. Permission assignments and answers are cached only inside one checker instance bound to one org. [Checker tests](../packages/commands/src/permissions/checker.test.ts) verify isolation across tenant switches, grants and revocations.
54. Two records from the same exclusive group never become one OrgPerson without an administrator decision. [Identity tests](../packages/import/src/identity/match.test.ts) cover shared addresses and indirect links (NEW-55-1 in #55).
55. Import credentials stay in the secret store and the worker’s in-memory connector context. The database stores only the reference. [Lifecycle tests](../packages/import/src/lifecycle.test.ts) check logs, jobs, audit records, events and run errors with synthetic canaries (NEW-51b-1 in #126).
56. A wipe keeps the org’s import settings, the anchors and their access. At least one anchor holds an open-ended org-wide `org_admin` assignment, and every anchor remains in `login_access`. [Replay tests](../packages/import/src/replay.test.ts) verify retention and rollback (NEW-52-1 in #52).

## Open questions
None. New ones get added here as they come up.
