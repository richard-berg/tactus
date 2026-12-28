# @tactus/import

This private worker package implements the import engine. Jobs own the run lifecycle, credentials, cleanup and retry policy (#126). Nothing registers at module load. The composition root supplies the connectors, stages, writers, clock, database pool and imports object store.

## Fetch a snapshot

1. Define a connector with `defineConnector`. Give it configuration and credential schemas, a connection check, a fetch method and a schema per record kind. Prefix kinds with the connector name, such as `choirgenius.account`. Validate the assembled list with `validateConnectors`. Keep the Monday connector in its own package.
2. Resolve the opaque secret reference in the worker. Pass credentials only in the connector context. Use the guarded HTTP client, honor the abort signal and size limits, use the injected sleep function and report only phase and numeric progress. Never log responses, secrets or record values.
3. Call `createSnapshotStore(store, orgId, runId)` with the private imports bucket. Open `writer(sourceId, connector.records)`, await each write, then await `close()` for per-kind counts. Pass only the write capability to the connector. Use strict schemas with plain JSON records. Structured records must survive validation unchanged. Scalar transforms run on the original wire value. The per-record limit is 1 MiB before compression.
4. If fetching fails, call `abort()` to release the producer and destroy its streams. Await settlement of `close()` for every writer before deleting the run prefix. An adapter that has stalled must terminate its own request. A sibling object may already have completed. Only the run owner calls `deleteAll()`, which removes **every source in that run**.

Each declared kind has a gzip NDJSON object, even if empty. The key is `orgs/<org_id>/imports/<run_id>/<source_id>/<kind>.ndjson.gz`. Keep snapshots immutable through mapping and commit. Read them through the scoped reader. Source records can contain sensitive fields and never enter the database as a raw copy.

## Map and review

Define a stage with `defineStage`. Declare its unique name, prerequisite names in `after`, review kinds and a deterministic `run`. Consume earlier data with `prior` and read existing external identities with `refs.get`. Return ordered writes and any data later stages need. The engine rejects missing prerequisites and cycles.

Call `decide` once per kind and subject. Build a stable key with `subjectKey(sourceId, type, externalId)`. It percent-encodes each part before joining with a slash. Include every fact relevant to the decision in the subject. The fingerprint is SHA-256 over canonical JSON with sorted object keys, ordered arrays and Temporal values rendered as strings. A Temporal value and its string representation therefore compare equally.

A saved value applies only if its fingerprint matches and its schema still parses. Otherwise a blocking item is pending and a nonblocking item uses its default. Proposals may contain personal information but must exclude sensitive data. Restrict decision values to IDs, enums, flags and approved labels. A changed subject leaves its old decision intact.

`runMapping` uses the system purpose `job.import.map` or `job.import.commit`. It replaces review items and counts atomically through `import.record_mapping`. The preview consists of those rows and counts. Keep the returned plan in trusted worker memory. Recompute after a decision or snapshot change. Its review revision binds it to the saved values and the review content, independently of row order.

## Commit and resume

Define a writer with `defineWriter`, an operation name, entity type, input schema and a transaction-level product operation. Use the supplied transaction and context. Apply the existing ID when present and return the entity ID and outcome. For a natural key, declare `natural: true`, upsert on the product's own unique key, and send a null external key without aliases.

`commitPlan` rejects pending items. Each batch of up to 500 writes runs as `import.commit` with event source `import`. The command checks evaluation status, locks the run and checks the review revision. It resolves references in order. A primary key and its aliases must converge on the same entity. Missing references or conflicting identities roll back the batch. Successful batches retain their audit rows, product events and one `import.batch_committed` event.

After a failure, remap if inputs changed and retry from the beginning. Existing external refs and natural upserts prevent duplicate entities. The synthetic fixtures exported by `@tactus/import/testing` exercise the pipeline with an in-memory store and disposable PostgreSQL.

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

Register `identityStage(providers)` before person and fact mappings. Each provider validates its snapshot record and returns a strict `PersonCandidate` or null. Give it an exclusive group per account system or season board and a continuity group for rosters that repeat across seasons. Only external references to OrgPersons count as existing identities.

Read `prior<IdentityResult>('identity')` and resolve each key with `clusterOf(key)`. Omit a skipped cluster and all facts keyed to it. The primary key and display name come from an existing reference first, then precedence and stable key order. Emails are normalized and deduplicated, primary first. The pure `matchPeople` entry point takes saved decisions and an existing-ID map indexed by `identityKey(key)`. It also returns the review items.

| Review kind | Default | When an administrator must answer |
| --- | --- | --- |
| `identity.email_match` | Same person | Optional. A split prevents indirect matches through other addresses. |
| `identity.shared_email` | Different people | Optional. Accounts in the same exclusive group can share an address. |
| `identity.link` | Same for an exact normalized name, different for a partial name, conflicting emails or different existing identities | Always |
| `identity.partition` | Separate repeated exclusive keys, keeping earlier attachments | Always. Include each member key exactly once. |
| `identity.unmatched` | Create | Optional. Select skip to exclude this person. |

Email normalization trims and lowercases Unicode compatibility forms and retains dots and plus tags. Name matching ignores accents, punctuation, common titles and suffixes. First and last tokens suggest a partial match. Equal full names on different boards in a continuity group carry forward automatically when addresses agree or are absent.

Reviews use stable sorted external keys. Pair fingerprints depend only on normalized names and sorted addresses. The preview contains display names, addresses and short source labels. Providers must exclude sensitive fields.
