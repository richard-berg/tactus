# @tactus/import

This private worker package implements the import engine. Jobs own the run lifecycle, credentials, cleanup and retry policy (#126). Nothing registers at module load. The composition root supplies the connectors, stages, writers, clock, database pool and imports object store.

## Fetch a snapshot

1. Define a connector with `defineConnector`. Give it configuration and credential schemas, a connection check, a fetch method and a schema per record kind. Prefix kinds with the connector name, such as `choirgenius.account`. Validate the assembled list with `validateConnectors`. Keep the Monday connector in its own package.
2. Resolve the opaque secret reference in the worker. Pass credentials only in the connector context. Use the guarded HTTP client, honor the abort signal and size limits, use the injected sleep function and report only phase and numeric progress. Never log responses, secrets or record values.
3. Call `createSnapshotStore(store, orgId, runId)` with the private imports bucket. Open `writer(sourceId, connector.records)`, await each write, then await `close()` for per-kind counts. Pass only the write capability to the connector. Use strict schemas with plain JSON records. Structured records must survive validation unchanged. Scalar transforms run on the original wire value. The per-record limit is 1 MiB before compression.
4. If fetching fails, call `abort()` to release the producer and destroy its streams. Observe `close()` for every writer. The worker stops waiting on cancellation or timeout. A late upload deletes only its own attempt key, with up to five attempts in case the run's cleanup has already finished. A sibling object may already have completed. Only the run owner calls `deleteAll()`, which removes **every source in that run**.

Each declared kind has a gzip NDJSON object, even if empty. The worker writes `orgs/<org_id>/imports/<run_id>/<source_id>/<upload_id>/<kind>.ndjson.gz`. Each attempt has its own upload ID. After all files for a source close, `import.mark_fetched` records the upload ID on the run and emits `import.source_fetched` in one transaction. Retries and mapping read `import_run.uploads`, which survives the evaluation wipe that deletes domain events. Standalone snapshots without an upload ID retain their original paths. Keep snapshots immutable through mapping and commit. Read them through the scoped reader. Source records can contain sensitive fields and never enter the database as a raw copy.

## Map and review

Define a stage with `defineStage`. Declare its unique name, prerequisite names in `after`, review kinds and a deterministic `run`. Consume earlier data with `prior` and read existing external identities with `refs.get`. Return ordered writes and any data later stages need. The engine rejects missing prerequisites and cycles.

Call `decide` once per kind and subject. Build a stable key with `subjectKey(sourceId, type, externalId)`. It percent-encodes each part before joining with a slash. Include every fact relevant to the decision in the subject. The fingerprint is SHA-256 over canonical JSON with sorted object keys, ordered arrays and Temporal values rendered as strings. A Temporal value and its string representation therefore compare equally.

A saved value applies only if its fingerprint matches and its schema still parses. Otherwise a blocking item is pending and a nonblocking item uses its default. Proposals may contain personal information but must exclude sensitive data. Restrict decision values to IDs, enums, flags and approved labels. A changed subject leaves its old decision intact. When saved choices conflict in a new preview, `decide` accepts `reopen: true` to require a correction or reset under the original fingerprint. Pending items use their valid fallback for the preview.

Remapping preserves a review ID only while the kind, subject key and fingerprint match. When another admin changes the facts behind a proposal, submitting or resetting its old ID returns `CommandNotFound`. Review kinds may define `valueFor(defaultValue, proposal)` to validate choices against the current item. Identity partitions must include every member key exactly once. Sets of zero-based member indices in `proposal.linked` identify bindings to one existing person. A choice splitting them reopens for review with a default that keeps them together. An invalid choice rejects the entire batch with `invalid_value` and its index.

`runMapping` uses the system purpose `job.import.map` or `job.import.commit`. It replaces review items and counts atomically through `import.record_mapping`. The preview consists of those rows and counts. Each run keeps the org name and time zone from `import.start_run`. For older runs, the first successful mapping pins these settings under the run lock. Later org edits apply to subsequent runs. Keep the returned plan in trusted worker memory. Recompute after a decision or snapshot change. Its review revision binds it to the saved values and the review content, independently of row order.

The worker supplies `runMapping` with a map from registered operations to entity types. Each planned write contributes one to `counts.planned` for its entity type, regardless of aliases or references. Each mapping pass replaces these totals, including when the new plan is empty. Commit replaces the preview totals with the writers’ actual outcomes in `counts.entities`.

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
| `identity.email_match` | Same person | Optional. A split prevents indirect matches through other addresses. |
| `identity.shared_email` | Different people | Optional. Accounts in the same exclusive group can share an address. |
| `identity.link` | Same for an exact normalized name, different for a partial name, conflicting emails or different existing identities | Always. When the keys already identify different OrgPersons (`existing_entities`), only `different` is valid. A saved `same` reopens for review. |
| `identity.partition` | Separate repeated exclusive keys, keeping earlier attachments | Always. Include each member key exactly once. |
| `identity.unmatched` | Create | Optional. Select skip to exclude this person. |

Email matching trims and lowercases Unicode compatibility forms and retains dots and plus tags. For contact selection, `ProfileFields` validates the original spelling of each address before deduplication. This keeps Unicode lookalikes out of profile addresses even when they help identify a match. Name matching ignores accents, punctuation, common titles and suffixes. First and last tokens suggest a partial match. Equal full names on different boards in a continuity group carry forward automatically when addresses agree or are absent.

Reviews use stable sorted external keys. Pair fingerprints depend only on normalized names and sorted addresses. The preview contains display names, addresses and short source labels. Providers must exclude sensitive fields.

## People, structure and taxonomy

The [worker factory](../../apps/api/src/jobs/imports.ts) uses `peopleStages` and `peopleWriters` by default. An explicit mapping can replace both together. The [API registry](src/api.ts) shares the [identity](src/identity/model.ts) and [mapping](src/mapping/reviews.ts) review schemas with these stages. The worker remains responsible for enabling the disposable Monday connector.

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
| Each roster board and each otherwise uncovered CG event year supplies a season. For example, `2025-26` runs from 1 September 2025 through 31 August 2026. | `structure.season` | Rename or change inclusive dates. Submit adjacent edits together. Overlapping dates and duplicate names reject the batch. If new seasons conflict with saved edits, the affected choices reopen. |
| Voice labels such as Soprano 1 and S1 share a leaf under Soprano. The latest roster board by approved season dates supplies order and lowercase colors. Reordering seasons keeps the shared leaf's original source key. A missing color uses the parent's palette entry. | `structure.voice_part` | Set parent, name, abbreviation and color or choose no section. An unrecognized label blocks until answered. An edit on either alias controls a shared leaf. Incompatible edits reopen together. A section and a parent cannot share a name, including when a section names itself as its parent. Rename one or choose a different parent. When merged rows assign different sections in one season, split the identity or resolve the conflicting labels to at most one section. |
| Monday supplies each season's section. Adjacent ranges in the same section merge. People with only a CG account receive their CG section from the import instant. | `structure.section_disagreement` | Keep Monday or use CG for the latest conflicting season. |
| CG labels and subgroups become manual groups from the import instant. | `taxonomy.cg_label`, `taxonomy.cg_subgroup` | Rename or drop each group. A source name that fails `GroupName` blocks until explicitly renamed or dropped. |
| Monday Chorus emails and Social emails become manual groups. Section Leader and Section Coordinator become positions. A checked flag applies once per person and season, even across merged rows. | `taxonomy.monday_flag` | Set the name and choose group, position or drop. |
| CG roles are dropped. They confer no permissions. | None | See the number of dropped role records in `counts.dropped['choirgenius.role']`. |

All three taxonomy review kinds share the same group names. Duplicate group names or duplicate position names reopen every affected choice, including saved answers. Rename or drop a conflicting item to proceed. A group and a position may share a name.

Profiles must pass `ProfileFields`. For example, a postal address needs a street line and a two-letter country code. For CG, match assigned alpha-2 codes and their unambiguous English region names from `Intl.DisplayNames` without regard to case. If a source value cannot be represented, mapping stops with a fixed error that excludes contact data.

Only labels and flags, approved dates, names and enumerated choices enter these new saved decisions. Label and flag fingerprints depend on their names, voice parts on label and color, seasons on their derived dates. Membership changes leave those decisions intact. When a label, subgroup or voice part exceeds the external ID or encoded review key limit, the mapping appends `.digest` to its key type and uses a fingerprint as its ID. The proposal still shows the full label. The mapping never uses audition notes. Each history key includes the fact kind, cluster primary key, target key and start instant. A retry with an identical range is a no-op. A correction replaces the fact in the same transaction, retaining its ID and external binding.

## Run lifecycle

The HTTP app imports `@tactus/import/api` for connector configuration schemas, review kinds, task definitions and flags. Its default registration includes the ChoirGenius and Monday configuration schemas and the identity, people, structure and taxonomy review kinds. Both registries enforce each kind's `valueFor` and `valueSet` rules. A `readOnly` kind displays its fallback in the preview and is excluded from decision submissions. This entry point has no connector sessions, worker job handlers or system actors. Keep registration in sync with the worker when adding a stage or connector.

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
