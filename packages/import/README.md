# @tactus/import

This private worker package implements the import engine. Jobs own the run lifecycle, credentials, cleanup and retry policy (#126). Nothing registers at module load. The composition root supplies the connectors, stages, writers, clock, database pool and imports object store.

## Fetch a snapshot

1. Define a connector with `defineConnector`. Give it configuration and credential schemas, a connection check, a fetch method and a schema per record kind. Prefix kinds with the connector name, such as `choirgenius.account`. Validate the assembled list with `validateConnectors`. Keep the Monday connector in its own package.
2. Resolve the opaque secret reference in the worker. Pass credentials only in the connector context. Use the guarded HTTP client, honor the abort signal and size limits, use the injected sleep function and report only phase and numeric progress. Never log responses, secrets or record values.
3. Call `createSnapshotStore(store, orgId, runId)` with the private imports bucket. Open `writer(sourceId, connector.records)`, await each write, then await `close()` for per-kind counts. Pass only the write capability to the connector. Use strict schemas with plain JSON records. Structured records must survive validation unchanged. Scalar transforms run on the original wire value. The per-record limit is 1 MiB before compression.
4. If fetching fails, call `abort()` to release the producer and destroy its streams. Observe `close()` for every writer. The worker stops waiting on cancellation or timeout. A failed writer with an upload ID tries to delete each of its own keys up to five times, including earlier completions and late uploads. Once `close()` succeeds, `abort()` leaves those objects intact because the database may already have recorded the upload ID. Only the run owner calls `deleteAll()`, which removes **every source in that run**.

Each declared kind has a gzip NDJSON object, even if empty. The worker writes `orgs/<org_id>/imports/<run_id>/<source_id>/<upload_id>/<kind>.ndjson.gz`. Each attempt has its own upload ID. After all files for a source close, `import.mark_fetched` records the upload ID on the run and emits `import.source_fetched` in one transaction. Retries and mapping read `import_run.uploads`, which survives the evaluation wipe that deletes domain events. Standalone snapshots without an upload ID retain their original paths. Keep snapshots immutable through mapping and commit. Read them through the scoped reader. Source records can contain sensitive fields and never enter the database as a raw copy.

## Map and review

Define a stage with `defineStage`. Declare its unique name, prerequisite names in `after`, review kinds and a deterministic `run`. Consume earlier data with `prior` and read existing external identities with `refs.get`. Return ordered writes and any data later stages need. The engine rejects missing prerequisites and cycles.

Call `decide` once per kind and subject. Build a stable key with `subjectKey(sourceId, type, externalId)`. It percent-encodes each part before joining with a slash. Include every fact relevant to the decision in the subject. The fingerprint is SHA-256 over canonical JSON with sorted object keys, ordered arrays and Temporal values rendered as strings. A Temporal value and its string representation therefore compare equally.

A saved value applies only if its fingerprint matches and its schema still parses. Otherwise a blocking item is pending and a nonblocking item uses its default. Proposals may contain personal information but must exclude sensitive data. Restrict decision values to IDs, enums, flags and approved labels. A changed subject leaves its old decision intact. When saved choices conflict in a new preview, `decide` accepts `reopen: true` to require a correction or reset under the original fingerprint. Pending items use their valid fallback for the preview.

Remapping preserves a review ID only while the kind, subject key and fingerprint match. When another admin changes the facts behind a proposal, submitting or resetting its old ID returns `CommandNotFound`. Review kinds may define `valueFor(defaultValue, proposal)` to validate choices against the current item. Identity partitions must include every member key exactly once. Sets of zero-based member indices in `proposal.linked` identify bindings to one existing person. A choice splitting them reopens for review with a default that keeps them together. An invalid choice rejects the entire batch with `invalid_value` and its index.

`runMapping` uses the system purpose `job.import.map` or `job.import.commit`. It replaces review items and counts atomically through `import.record_mapping`. The preview consists of those rows and counts. Each run keeps the org name and time zone from `import.start_run`. For older runs, the first successful mapping pins these settings under the run lock. Later org edits apply to subsequent runs. Keep the returned plan in trusted worker memory. Recompute after a decision or snapshot change. Its review revision binds it to the saved values and the review content, independently of row order.

The worker supplies `runMapping` with a map from registered operations to entity types. Each planned write contributes one to `counts.planned` for its entity type, regardless of aliases or references. For example, an applicant’s profile update and the original person upsert both count toward `org_person`. Each mapping pass replaces these totals, including when the new plan is empty. Commit replaces the preview totals with the writers’ actual outcomes in `counts.entities`.

## Commit and resume

Define a writer with `defineWriter`, an operation name, entity type, input schema and a transaction-level product operation. Use the supplied transaction and context. Apply the existing ID when present and return the entity ID and outcome. For a natural key, declare `natural: true`, upsert on the product's own unique key, and send a null external key without aliases.

`commitPlan` rejects pending items. Each batch of up to 500 writes runs as `import.commit` with event source `import`. The command checks evaluation status, locks the run and checks the review revision. It resolves references in order. A primary key and its aliases must converge on the same entity. Missing references or conflicting identities roll back the batch. Successful batches retain their audit rows, product events and one `import.batch_committed` event.

After a failure, remap if inputs changed and retry from the beginning. Existing external refs and natural upserts prevent duplicate entities. The synthetic fixtures exported by `@tactus/import/testing` exercise the pipeline with an in-memory store and disposable PostgreSQL.

Each handler starts its 30-minute deadline before loading the source or run. It covers reads, connector work, progress, upload publication, mapping, commit and successful status changes. An interrupted transaction rolls back and any suspended writer loses access to its connection. Earlier committed batches remain available to the retry.

After a fetch, mapping or commit error, the worker immediately rechecks the run and tries to record the outcome. If recovery fails, it waits 100 ms before retrying and doubles the wait up to one second. All recovery reads, writes and waits share one 10-second deadline. Each attempt reloads the run to respect concurrent cancellation or a write that already committed. If the last fetch attempt fails while still queued, the worker records `queued → fetching → failed` to release the run.

If database access stays unavailable through the final recovery window, the job can exhaust its attempts while the run remains active. A run in `committing` blocks new runs and admins cannot cancel it. After restoring database access, an operator should use the task and job ID from the [worker’s failed job warning](../../apps/api/README.md#the-worker) to inspect the run and arrange a retry if it is still active.

## ChoirGenius events and grids

| Record kind | External type | Source key | Data classes |
| --- | --- | --- | --- |
| `choirgenius.event_type` | `cg.event_type` | `typeId` | Directory name |
| `choirgenius.event` | `cg.event` | `eventKey` (listing ID) | Directory title, type and local schedule |
| `choirgenius.grid_row` | — | `rowKey` (display name fingerprint) | Personal row name, optional account ID and resolution |
| `choirgenius.attendance` | — | Row and event keys | Directory value |
| `choirgenius.forecast` | — | Row and event keys | Directory value |

Both report filters supply event types. The connector compares them to the catalog and counts discrepancies in `cg.events.issues`. The administrator's event listing supplies stable IDs, including events missing from both grids. Times remain local wall times. Cancellation stays unknown. A date-only display and matching midnight to 23:59 times indicate an all-day event.

Each report requests all accounts and all events for each supported type in contiguous inclusive windows of up to 366 days from `historyFrom` through one year after today (UTC). ChoirGenius has used both inclusive and exclusive end dates. Each POST requests one extra day, then the connector clips columns to the window and joins by event ID, checking the date and type. CSV exports are limited to 32 MiB each. The synchronous `csv-parse` tokenizer handles quoted fields, bare CR separators and the empty records in zero-event exports.

Rows resolve independently by exact trimmed, NFC-normalized display name. Missing and ambiguous matches retain the row and its cells without an account ID. Blank cells produce no record. Attendance keeps `1`, `0.5` and `0`. Forecast also keeps `v`, `LR`, `LA`, `LD`, `I`, `A`, `AA` and `AD` for later mapping. Both normalize `.5` to `0.5`. In synthetic exports, partial RSVPs have no corresponding code and render as blanks.

## ChoirGenius accounts

The connector reads every visible account, including blocked accounts, through the guarded HTTP client. It uses a host-only session and serial requests. It restarts a changing account scan once before writing records. Tests use an in-memory Hono site with synthetic accounts, contacts and taxonomies.

| Record kind | External type | Source key | Data classes |
| --- | --- | --- | --- |
| `choirgenius.account` | `cg.account` | `accountId` (uid) | Directory names, nickname, pronouns, voice part, roles, labels, subgroups and status. Personal emails, phones, address and complete birthday. |
| `choirgenius.label` | `cg.label` | `externalId` (term ID) | Directory name and account count |
| `choirgenius.subgroup` | `cg.subgroup` | `externalId` (term ID) | Directory name and account count |
| `choirgenius.role` | `cg.role` | `externalId` (role value) | Directory name and account count |
| `choirgenius.voice_part` | `cg.voice_part` | `externalId` (term ID) | Directory name and account count |

Only allowlisted fields enter the snapshot. Sensitive profile extras and photos stay out. Equal catalog names remain distinct. Ambiguous voices and missing or inconsistent assignments contribute to the `cg.catalog.issues` progress count. Month/day birthdays are omitted and counted in `cg.birthday.incomplete`. No submitted credential, profile value or source URL is needed for progress reporting.

## Identity matching

Register `identityStage(providers)` before person and fact mappings. Each provider validates its snapshot record and returns a strict `PersonCandidate` or null. Give it an exclusive group per account system or season board and a continuity group for rosters that repeat across seasons. Only external references to OrgPersons that predate this run count as existing identities. The lookup marks bindings added in earlier batches of this run with `createdInThisRun`. That keeps the reviewed matches and primary keys stable on retry. Commit checks all references, including those new bindings.

Read `prior<IdentityResult>('identity')` and resolve each key with `clusterOf(key)`. Omit a skipped cluster and all facts keyed to it. For the primary key and display name, prefer the last committed key (`personPrimary`), then an original binding, then an existing alias (`createdAsAlias`), then unbound candidates. Break ties by source precedence and stable key order. If the previous primary is missing, commit records the replacement without changing any binding. It retains priority and its saved choices across evaluation wipes even if the original later returns. Emails are normalized and deduplicated. The primary candidate comes first unless providers supply a higher `emailPrecedence` or, for a tie, a newer `contactDate`. If that contact's name differs, the cluster exposes it as `contactName` without changing the primary key. The pure `matchPeople` entry point takes saved decisions and an existing-ID map indexed by `identityKey(key)`. It also returns the review items.

| Review kind | Default | When an administrator must answer |
| --- | --- | --- |
| `identity.email_match` | Same person, or different when a saved manual link is at risk | Required when an automatic match would replace a manual link on an unbound record. A split prevents indirect matches through other addresses. |
| `identity.shared_email` | Different people | Optional. Accounts in the same exclusive group can share an address. |
| `identity.link` | Same for an exact normalized name, different for a partial name, conflicting emails, different existing identities or a manual link at risk | Always. When the keys already identify different OrgPersons (`existing_entities`), only `different` is valid. A saved `same` reopens for review. |
| `identity.partition` | Separate repeated exclusive keys, keeping earlier attachments | Always. Include each member key exactly once. |
| `identity.unmatched` | Create | Optional. Skip the person or select another current cluster to link. An invalidated link requires review. |

The identity stage publishes one searchable projection per available cluster, including retained people with no review item. The picker shows the base identity before manual links and season edits. Its name and valid email addresses follow source precedence. Reordering seasons can change the final profile’s preferred name or email while leaving the picker and its revision unchanged. Each projection also contains the elected key, source context and a revision covering the current members. The picker is independent of the review counts.

A manual link adds a singleton’s key as an alias of the selected cluster and keeps the target’s elected primary. The profile saves only the external key and revision with the link action. Neither a prior split nor a partition can be bypassed through an indirect link. Missing, skipped or changed targets reopen the decision. When a new email match or roster continuation would absorb the unbound source of a saved link, the pair requires review before commit. Choosing different people keeps the original link if it is still valid. Choosing the same person explicitly accepts the new match. A link cannot merge distinct retained identities.

Email matching trims and lowercases Unicode compatibility forms and retains dots and plus tags. For contact selection, `ProfileFields` validates the original spelling of each address before deduplication. This keeps Unicode lookalikes out of profile addresses even when they help identify a match. Name matching ignores accents, punctuation, common titles and suffixes. First and last tokens suggest a partial match. Equal full names on different boards in a continuity group carry forward automatically when addresses agree or are absent.

Reviews use stable sorted external keys. Pair fingerprints depend only on normalized names and sorted addresses. The preview contains display names, addresses and short source labels. Providers must exclude sensitive fields.

## People, structure and taxonomy

The [worker factory](../../apps/api/src/jobs/imports.ts) uses [`importMapping`](src/mapping/index.ts) when explicitly called. This pairs all eight stages with their writers. Supply `stages` and `writers` together to replace the mapping. The first four stages (`peopleStages`) and their writers (`peopleWriters`) establish the common identities and calendar for all downstream stages.

1. `identityStage(peopleProviders)` prepares the roster board order once for this pass. An existing reference wins, followed by a CG account (300), a roster item (200 plus season ordinal) and an audition item (100). Each Monday board is exclusive. Only roster boards share continuity.
2. `people` creates one OrgPerson per accepted cluster. Its primary key and every alias become external references. Later mappings can read `prior<PeopleResult>('people')` for the accepted clusters, CG accounts, roster rows and boards. For an approved merge, `accounts` lists the primary CG account first when it is the cluster anchor, then other accounts in external-key order. The first supplies the profile, the first with a voice supplies the CG part, and all contribute labels and subgroups once per person. This stage prepares both season reviews and groups each person's roster rows by approved season in `bySeason`. Use the resulting `MappedPerson.cluster` for contact order after season edits.
3. `structure` provides `prior<StructureResult>('structure')` with the ensemble key, seasons, approved ranges by board ID and both voice-part maps. Derived entities use the first source in stable ID order. Renaming a season keeps its source label as the key.
4. `taxonomy` uses those same ranges and accepted people. The import instant for history without a source date is the run's stored start, unchanged across mapping passes and retries.

[ADR-024](../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11) requires a wipe before a new bulk import. The wipe clears previous assignments and memberships. ChoirGenius-only history in a new run starts at that run's import instant. A retry of the same run reuses the original instant and fact keys.

| Source and default | Review kind | Administrator choices |
| --- | --- | --- |
| CG names, nickname, pronouns, first phone, address and complete birthday. Without CG, take the latest approved roster season's name even when an audition is newer. Without a roster, use the latest audition, ordered by audition date or, if missing, inquiry date. Split the Monday name at its last space. | Identity reviews above | Match, separate or skip people. A skipped cluster contributes no profile or history. |
| Use the first valid email from all roster seasons, then auditions, then CG. Roster seasons follow approved dates, newest first. Auditions run newest first with undated rows last. Skip missing addresses and those the OrgPerson profile cannot store. | Identity reviews above and `people.emails` | When identity proposals omit any address, a read-only, nonblocking proposal shows the cluster’s display name and addresses in contact order. It accepts no decision. Additional addresses stay in the preview and cluster. |
| One default ensemble with the org's name | `structure.ensemble` | Rename the ensemble. |
| Seasons start on 1 September | `structure.season_start` | Set one recurring `MM-DD` for the profile. |
| Roster boards, audition groups containing `YYYY-YY` and otherwise uncovered CG event years supply seasons. For example, `2025-26` runs from 1 September 2025 through 31 August 2026. | `structure.season` | Rename or change inclusive dates. Submit adjacent edits together. Overlapping dates and duplicate names reject the batch. If new seasons conflict with saved edits, the affected choices reopen. |
| Voice labels such as Soprano 1 and S1 share a leaf under Soprano. The latest roster board by approved season dates supplies order and lowercase colors. Reordering seasons keeps the shared leaf's original source key. A missing color uses the parent's palette entry. | `structure.voice_part` | Set parent, name, abbreviation and color or choose no section. An unrecognized label blocks until answered. An edit on either alias controls a shared leaf. Incompatible edits reopen together. A section and a parent cannot share a name, including when a section names itself as its parent. Rename one or choose a different parent. When merged rows assign different sections in one season, split the identity or resolve the conflicting labels to at most one section. |
| Monday supplies each season's section. Adjacent ranges in the same section merge. People with only a CG account receive their CG section from the import instant. | `structure.section_disagreement` | Keep Monday or use CG for the latest conflicting season. |
| CG labels and subgroups become manual groups from the import instant. | `taxonomy.cg_label`, `taxonomy.cg_subgroup` | Rename or drop each group. A source name that fails `GroupName` blocks until explicitly renamed or dropped. |
| Monday Chorus emails and Social emails become manual groups. Section Leader and Section Coordinator become positions. A checked flag applies once per person and season, even across merged rows. | `taxonomy.monday_flag` | Set the name and choose group, position or drop. |
| CG roles are dropped. They confer no permissions. | None | See the number of dropped role records in `counts.dropped['choirgenius.role']`. |

All three taxonomy review kinds share the same group names. Duplicate group names or duplicate position names reopen every affected choice, including saved answers. Rename or drop a conflicting item to proceed. A group and a position may share a name.

Profiles must pass `ProfileFields`. For example, a postal address needs a street line and a two-letter country code. For CG, match assigned alpha-2 codes and their unambiguous English region names from `Intl.DisplayNames` without regard to case. If a source value cannot be represented, mapping stops with a fixed error that excludes contact data.

Only labels and flags, approved dates, names and enumerated choices enter these new saved decisions. Label and flag fingerprints depend on their names, voice parts on label and color, seasons on their derived dates. Membership changes leave those decisions intact. When a label, subgroup or voice part exceeds the external ID or encoded review key limit, the mapping appends `.digest` to its key type and uses a fingerprint as its ID. The proposal still shows the full label. Each history key includes the fact kind, cluster primary key, target key and start instant. A retry with an identical range is a no-op. A correction replaces the fact in the same transaction, retaining its ID and external binding.

## Monday auditions

The `auditions` stage runs after `structure`. Each accepted identity cluster can have one audition per ensemble and season. An item's `monday.item/<itemId>` reference identifies the OrgPerson. Its separate `monday.audition/<itemId>` reference identifies the audition.

| Source and default | Review kind | Administrator choices |
| --- | --- | --- |
| Each distinct result keeps its name. Accepted → `accepted`, Waitlist → `waitlisted`, Rejected → `declined`, Cancelled → `withdrawn`. | `auditions.result_label` | Rename or set the category. Unknown labels block. Labels containing “offer” suggest `accepted`, others suggest `auditioned`. Resolve duplicate stage names before commit. |
| A blank result gives Inquiry without a date, Auditioned before the run's start, or Scheduled at or after that instant. | Derived from dates | Use the start of the local day for inquiry and audition dates in the run's org zone. Use the audition time when present. |
| A group title containing `YYYY-YY` selects that year's reviewed season. The mapper skips `YYYY-MM-DD` dates and keeps looking for a season label. Titles without a season label block for review. | `auditions.group_season` | Select a season by name or skip the group's auditions and profile values. Identity reviews remain separate. A missing season or multiple auditions for the same person in a season reopen the affected choices. |
| The Monday voice label uses the same section mapping as rosters. | `structure.voice_part` | Select a section or none. An audition alone creates no section assignment. |
| Bio fills `org_person.bio`. Website and How they heard about us become personal, admin-only text fields keyed `website` and `heard_about`. | `auditions.custom_fields` | Rename or drop either custom field. A dropped field has no definition or values. The newest nonblank source value fills each empty profile field independently. Replays preserve existing values. |

Result labels use `monday.audition_result/<label>`, inferred stages use `import.audition_stage/<category>`, and custom fields use `import.custom_field/<key>`. The natural profile writer resolves the person's existing reference. Only the audition write receives `auditionNotes` for the sensitive `audition_notes` column. Never include notes in review subjects, proposals, events or diagnostics.

## Schedule

The schedule uses the reviewed seasons and default ensemble from `structure`. Downstream stages read `prior<ScheduleResult>('schedule')`. Its `events` map holds the CG record, external keys, approved role, timing, tracking flag, effective weight and weight override by event key. `productionOf(eventKey)` and `cycleFor(boardId, columnId)` return the included production's external key or `undefined`.

| Source and default | Review kind | Administrator choices |
| --- | --- | --- |
| Rehearsal is a rehearsal. Concert and Gig are performances. All three track attendance. Public Workshop, Meeting, Board Dates and Social Event are standalone and untracked. Every type starts at weight 1. | `schedule.event_type` | Set the name, color, attendance flag, default weight and production role. Unknown or missing types require a decision. Duplicate target names reopen the affected choices. |
| Each cycle column on a Monday roster board supplies one production named for the column. In seasons without a board, consecutive CG performances at most seven days apart form a production named for the first performance and its month and year. | `schedule.production` | Rename the production, mark it as a one-off or exclude it. The preview keeps the full source title, season and connector. Assigned event dates, titles, approved types and effective weights follow the reviewed windows on every pass. Event moves leave the source fingerprint intact. |
| The Cantori preset assigns weight 2 to titles containing “retreat”. The generic preset has no rules. | `schedule.weight_rules` | Set an ordered list of case-insensitive literal substrings and weights. The first match overrides the event weight and leaves the event type intact. |
| Rehearsals and performances outside every included window become standalone. | `schedule.unplaced_events` | Check the read-only count. Events with an explicitly standalone role are excluded from it. |

Each cycle covers dates after the previous included cycle through its own final performance date, inclusive. The first starts on the reviewed season's first day. One-offs take precedence only on their own inclusive dates and leave surrounding cycle boundaries intact. An excluded production contributes no write or boundary. Events in gaps between seasons stay standalone.

The mapper converts local wall times to instants in the org's IANA time zone. Explicit all-day events and dates without times use the same inclusive start and end date. Replays retain a locally set call time if the event remains timed and the call is at or before its start. New events default to scheduled. An explicit cancellation flag sets or clears cancellation. An unknown flag preserves existing status. New types use RSVP for Rehearsal and Social Event, mandatory attendance for Concert, applications for Gig and calendar only otherwise. Replays preserve existing invitation settings.

Each production starts confirmed. The writer completes it in the same transaction if every assigned event has ended by the stored import instant. A final date without a timed performance stays current through the full local day. An overnight performance keeps its start date for placement and stays current until its end instant. Replay can advance an existing production but never reopens it. The product derives its span from the imported events.

Bindings use `cg.event_type/<typeId>`, `monday.cycle/<boardId>/<columnId>` or `cg.production/<first performance eventKey>`, and `cg.event/<eventKey>`. Type decisions depend on the CG name, production decisions on the source title and performance dates, and weight rules on the preset. Adding a rehearsal leaves those choices intact.

## Rosters, RSVPs and attendance

The `rosters` stage follows `schedule` and provides the grids used by `attendance`. The roster stage resolves grid rows once, so assigning a row affects both date overrides and the attendance stage.

| Source and default | Review kind | Administrator choices |
| --- | --- | --- |
| Monday cycle labels Yes and Partial mean on roster, Maybe means candidate and No means off roster. Use the latest board's colors and order, falling back to the synthetic palette when a color is absent. | `rosters.status_label` | Choose a state name, category and color, or ignore the label. Every unknown label blocks until answered. Duplicate target names and merged rows with contradictory states reopen for review. |
| A Partial singer's forecast of 0 for a performance in that production makes them off roster for that date only. | `rosters.partial_override` | Disable the rule or select a different source label mapped to an on-roster state. Labels must be nonblank and match exactly, including spaces. |
| CG forecast 1, 0.5, 0 and v mean yes, maybe, no and virtual. Blanks and leave, invitation and application codes give no RSVP. | `rsvp.values` | Map each of the four codes. Only an explicit mapping to partial enables Partial RSVPs. |
| CG attendance 1 and 0 mean Present and Absent. Generic maps 0.5 to Partial. Cantori maps 0.5 to Late for normal events and Partial when the reviewed effective weight exceeds 1. Both have credit 0.5. Only Late is flagged in debriefs. | `attendance.values` | Edit value definitions and the normal and weighted mappings. Names must be unique and every target must exist. |
| Ambiguous and unmatched grid rows are dropped. A personal proposal lists the row name, cell count and accepted clusters matching its normalized name. | `attendance.unresolved_row` | Explicitly assign a cluster or drop the row. Suggestions never assign a person. A skipped cluster contributes no cells. |
| Attendance marks on cancelled or untracked events are omitted before checking for conflicts. | `attendance.skipped` | Read-only counts by reason. A cell on a cancelled event counts once even if its type also ignores attendance. |

If a row name becomes unique on replay, a saved drop still excludes the row. A saved assignment to a different or missing person blocks commit until the administrator reviews the new match. The same decision governs RSVPs, attendance and Partial overrides.

When accounts merged into one person disagree on a forecast or mark, each affected row blocks commit under `attendance.unresolved_row`. Split the accounts in identity review or assign the row to keep to its linked person and drop conflicting rows. An assignment that still conflicts reopens for review. If duplicate display names put conflicting cells under a single row key, the row defaults to drop. Correct the export to import that row safely.

Each nonblank, accepted Monday status opens one entry at the reviewed season's local start with no end. CG-only productions have no inferred entries. External keys use `monday.status_label` for states, `import.fact` with the person and production or event for roster facts, and `import.attendance_value` for value names. Label and row decisions use their source text as the fingerprint input. The value maps use the profile preset. Personal row names stay out of writes and diagnostics.

Cantori sets absence rounding to `floor`, initializes an empty leave setting to Excused (excluded from scoring) and installs `ATTENDANCE_POLICY_PRESETS.cantori` only when the default ensemble has no policy. These defaults also apply to Monday-only profiles. Without CG, the importer skips grid reviews and leaves RSVP settings alone. For an empty Cantori leave setting it reuses an existing Excused value with category `excused` and null credit, preserving its color, sort order and debrief flag. It creates the value only if missing and refuses an incompatible value or binding. The settings and policy keys are `import.org_settings/default` and `import.attendance_policy/default`.

If a reviewed definition matches the configured leave value by name, category and credit, the importer reuses that value with its original color, sort order and debrief flag. A conflicting name or binding reopens `attendance.values` with `conflictingLeaveValue`. Rename the imported definition and its targets or align its category and credit with the configured value.

RSVP and attendance writes use the natural person and event key and create no external references. Member and admin answers survive imports. Imported answers remain visible at every instant. Imported marks use the event's end, subject to the attendance operation's clamp at the command time. Retrying an identical mark preserves the original timestamp, including a clamped one.

## Run lifecycle

The HTTP app imports `@tactus/import/api` for connector configuration schemas, review kinds, task definitions and flags. Its [default registration](src/api.ts) includes both connector configuration schemas and the [identity](src/identity/model.ts), [people, structure and taxonomy](src/mapping/reviews.ts), [schedule](src/mapping/schedule-reviews.ts), [audition](src/mapping/audition-reviews.ts) and [roster, RSVP and attendance](src/mapping/attendance-reviews.ts) review schemas. Both registries enforce each kind's `valueFor` and `valueSet` rules. A `readOnly` kind displays its fallback in the preview and is excluded from decision submissions. This entry point has no connector sessions, worker job handlers or system actors. Keep registration in sync with the worker when adding a stage or connector.

Use `importSchemaRegistry({ connectors, stages, flags })` in the API command context. The [worker factory](../../apps/api/src/jobs/imports.ts) supplies both connectors to `createImportWorker` from `@tactus/import/jobs` along with a `tactus_app` pool, clock, logger, secret reader, object store, `createGuardedClient` and entity writers. Both processes use `importFlagsFromEnv` to read the comma-separated org UUIDs in `TACTUS_MONDAY_IMPORT_ORGS`. An empty or missing list disables Monday for every org.

The [worker](../../apps/api/src/run-worker.ts) leaves import jobs queued by default. [Local imports](../../apps/api/README.md#local-imports) require explicit opt-in, a private file reader, loopback Garage storage and a local database. The API and worker share the Monday allowlist. The worker supplies the guarded HTTPS client to both connectors. Hosted processing remains disabled. The lifecycle below applies once the worker registers the handlers.

1. An admin saves the profile and sources. Setting a new secret reference or requesting a check queues `import.check_source` for one attempt. The worker checks credentials in memory. If the database loses the acknowledgement, the worker retries only saving the result. It checks for an existing result under the source lock before writing again.
2. `import.start_run` requires evaluation status and queues `import.fetch`. Only one run can be active. Changing the profile preset or creating, updating or deleting sources during a run returns `run_active` because each mapping pass reads the current preset and sources. Unless the run requests a [wipe](#wipe-and-re-import), starting it also queues cleanup for the earlier run IDs, even if the new run is cancelled before fetching begins. The fetch job moves `queued` to `fetching`, fetches ChoirGenius then Monday, and moves to `mapping`. A retryable fetch failure allows up to three attempts, resuming at the unfinished source. The job uses one guarded client with the strictest response limit among its sources.
3. `import.map` rebuilds the preview and advances to `awaiting_review`. Recording or resetting decisions queues another mapping pass. Each transition to `mapping` saves a fresh `mappingId` in the run's progress and queues it with the run ID. The worker verifies this ID under the run lock before replacing review items or changing status. A delayed result or failure from a previous pass cannot change the new pass. With automatic commit and no pending proposals, the worker advances immediately to `committing`. An explicit `import.commit_run` checks the same pending items and evaluation status.
4. `import.commit` only processes runs in `committing`. It rebuilds the plan, checks each batch and records the final counts before moving to `committed`. Mapping and commit each get three attempts. On the last attempt or a permanent fetch failure, the worker tries to mark the run `failed` with only a stable error code [within the recovery deadline](#commit-and-resume).
5. `import.cancel_run` can cancel any active run before commit. The worker checks cancellation between requests and aborts outstanding work. A cancelled or committed run queues `import.cleanup` for up to five attempts. Each tenant's run jobs use one queue so cleanup follows any outstanding writer.

Admin commands retain their initiating actor. Worker bookkeeping uses the system actor with purpose `job.import.<task>` and event source `system`. Mapping and entity writes use source `import`, with purpose `import.commit` for entity batches. Commands enqueue follow-up jobs in the same transaction as the status change. Job payloads contain only source, run or mapping IDs.

## Wipe and re-import

An admin of an evaluation org with a committed run or a failed run with committed batches can request `mode: 'replay'`, `wipe: true` and type the exact org slug in `confirmSlug`. Wiping is available only as part of a replay. Starting another run requires `wipe: true` after a successful import or a failure with committed batches. A failure before committing any batch can be retried normally. Otherwise the command returns `wipe_required`.

1. The worker fetches every source and maps against the existing data. It reuses saved answers with matching subject keys and fingerprints. A failed fetch leaves the previous data and snapshots intact. With `autoCommit` enabled, new or changed blocking proposals pause the run for review.
2. At commit, `import.wipe_for_run` locks the evaluation org and the run and verifies that each source published an upload. In one transaction it keeps the profile, sources and credential references, decisions, all run rows, policy bindings, mail allowlist and org settings. It clears the settings’ position and attendance value references. [WIPE_POLICY](../db/src/purge.ts) governs the remaining tables, including configuration created by hand.
3. An **anchor** is an OrgPerson linked to an account with an org-wide `org_admin` assignment active at the command’s wall-clock instant. The wipe checks that the assignment has no group or production scope. At least one anchor must have an open-ended assignment or the wipe fails with `wipe_would_lock_out`. This protects the [last admin](../../docs/domain-model.md#5-groups-positions-roles-audiences) because the purge removes future assignments, including scheduled successors. The wipe keeps every current anchor’s account link, profile fields, qualifying assignment and external references, even when that assignment has an end date. It clears each anchor’s `custom` values along with their field definitions so a reused key cannot expose old data or refer to a deleted person.
4. Before committing, the worker evaluates `login_access` live for each anchor against the remaining rows. A denied or indeterminate result rolls back the purge with `wipe_would_lock_out`. This and `org_not_in_evaluation` fail the run with `commit_conflict`. On success the transaction stamps `wiped_at` and emits `import.org_wiped` with the run ID and counts.
5. After that transaction commits, the worker deletes earlier snapshots for this org and maps the current snapshot again. Retained references let writers update anchors in place. New pending items return the run to `awaiting_review` with the wipe already committed. Cancellation stays disabled because commit has begun. After review or a job interruption, the worker repeats snapshot cleanup and mapping. A populated `wiped_at` prevents a second purge. Later batch failures cannot undo the completed wipe.

The purge preserves the current run’s original `import.run_started` event in place, including its actor, request and transaction IDs. Every other earlier event goes, including the previous wipe’s start and this run’s fetch events. The `eventsDeleted` count excludes the retained event. Audit history for purged tables and `domain_event` is still cleared. The surviving event links to the retained `import_run` insert audit by transaction ID. A missing, ambiguous or unverifiable start rolls back the wipe and fails the run with `commit_conflict`.
