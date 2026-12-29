# @tactus/import-monday

This read-only Cantori connector is temporary ([ADR-024](../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11)). It takes a full snapshot. Review decisions, mappings and writes are separate import stages.

## Deployment and configuration

Set `TACTUS_MONDAY_IMPORT_ORGS` to the same comma-separated allowlist of org UUIDs for the API and worker. An empty or missing list disables Monday for everyone. Both processes use `importFlagsFromEnv` at startup to validate the UUIDs before opening database connections. The import commands check the org at source creation and run start. The import handlers check again before accessing credentials or contacting Monday. Unlisted orgs receive `connector_disabled`.

The [API registry](../import/src/api.ts) uses `MondayConfig` from `@tactus/domain`. Only the [worker import composition root](../../apps/api/src/jobs/imports.ts) may import this package. Its `createWorkerImports(options, settings.importFlags)` factory supplies both connectors and the parsed flags to the [import worker](../import/README.md). The worker leaves the handlers unregistered unless [local imports](../../apps/api/README.md#local-imports) are enabled explicitly. Hosted processing remains disabled. Setting the allowlist alone does not start import jobs or provision secrets.

- Use `MondayConfig` with a numeric `workspaceId` string of 1–20 digits. Store the personal token separately as the sole `token` field in the source's SecretStore JSON. Never put a token in the config or job payload.
- `rosterBoardPattern` defaults to `^Roster (\d{4})-(\d{2})$`. `auditionsBoardPattern` defaults to `^Auditions$`. If a board matches both patterns, the fetch stops before reading its items to protect audition notes. Both match case-sensitively and are limited to 200 characters. Use simple captures and character classes. The validator disallows repeated groups, lookarounds and backreferences and bounds alternation and variable repetition.
- Override individual titles with `columns`. Matching ignores case and leading or trailing whitespace. The defaults are Email, Voice Part, Chorus Emails, Social Emails, Section Leader, Section Coordinator, Bio, Website, How they heard about us, Inquiry Date, Audition Date, Result and Notes. See [the schemas](../domain/src/import-monday.ts) for field names.

### Capturing the roster season

Every roster board needs a `seasonLabel` in the form `YYYY`, `YYYY-YY` or `YYYY-YYYY` for the mapping stage (#56). Capture only the year or years in `rosterBoardPattern`. The connector joins nonempty captures in order with a hyphen. A pattern such as `^Roster .+$` passes configuration validation and fetches matching boards, but leaves the label missing and causes mapping to fail.

| Board name | Pattern | Season label |
| --- | --- | --- |
| Roster 2025-26 | `^Roster (\d{4})-(\d{2})$` (default) | `2025-26` |
| Singers 2025/2026 | `^Singers (\d{4})/(\d{4})$` | `2025-2026` |
| Members 2026 | `^Members (\d{4})$` | `2026` |

## Reading Monday

The [queries](src/protocol.ts) use GraphQL variables over guarded JSON POSTs to `https://api.monday.com/v2`. The personal token is the entire Authorization header. Redirects are disabled. The API version is pinned to `2025-07`, listed in maintenance with no retirement announced in [Monday's version table](https://developer.monday.com/api-reference/docs/api-versioning) on 2026-12-29.

1. `Check` verifies both the current user and the requested workspace ID.
2. `Boards` discovers workspace boards 50 at a time, including archived boards. It saves every board, even when neither name pattern matches. If the first page is empty, the connector runs `Check` before accepting an empty snapshot. A missing workspace fails with `unexpected_response`.
3. `Items` requests the first 200 items for each matching board. Both board queries explicitly use `state: all` because [the default is active](https://developer.monday.com/api-reference/reference/boards).
4. `MoreItems` sends each opaque cursor to `next_items_page` until the cursor is null. A repeated cursor, a cursor containing the token, an item ID repeated anywhere in the fetch or a continuation past page 100 fails the import.

Each query requests remaining complexity and reset time. Below one million points the next query waits until reset. [Rate limits](https://developer.monday.com/api-reference/docs/error-handling) allow three retries with waits capped at 60 seconds. Network failures, interrupted response bodies and server failures share two retries per query. A size limit violation stops the fetch immediately. Authentication failures stop immediately. A GraphQL error invalidates even partial data. Logs include only recognized error codes from Monday. Error messages and response bodies never enter diagnostics.

## Snapshot fields and privacy

| Record | External identity | Directory | Personal | Sensitive |
| --- | --- | --- | --- | --- |
| `monday.board` | `monday.board` by `boardId` | Board name, state, role, season label, groups, status columns with label order and color, concert cycle dates | — | — |
| `monday.roster_item` | `monday.item` by `itemId` | Board and group IDs, name, voice part, cycle statuses and four flags | Email | — |
| `monday.audition_item` | `monday.item` by `itemId` | Board and group IDs, group title, name and voice part | Email, bio, website, referral, inquiry date, audition date and time, result | `auditionNotes` |

Use the typed column values when available. [Date values](https://developer.monday.com/api-reference/reference/date) retain the local dates and times Monday returns to the token owner. Status columns ending in `Dec 14, 2025`, `Dec 12-14, 2025` or `Nov 30-Dec 2, 2025` identify cycles. Blank cycle statuses become null. A checked checkbox or a case-insensitive Yes sets a flag. The board includes status labels seen on items even when their settings lack a position or color.

The [audition mapping](../import/README.md#monday-auditions) carries notes from the private snapshot to `audition.audition_notes`. Every board, including archived and unmatched boards, reserves both `Notes` and its configured replacement. Neither title contributes status labels, concert cycles or ordinary fields. Only the configured column on an auditions board can populate `auditionNotes`. Duplicate matches for that column, a second field using a reserved column or a source value reflecting the token cause the fetch to fail. The field name matches the sensitive database column for redaction. Never put its contents in a review item, an event, a job payload, a log or an outbound message.

## Testing and removal

Run `pnpm --filter @tactus/import-monday test` with Docker available. The [two-source integration test](src/mapping.test.ts) combines Monday and ChoirGenius snapshots and commits the [people, structure and taxonomy mapping](../import/README.md#people-structure-and-taxonomy) against disposable PostgreSQL. Keeping the test here preserves the worker-only connector boundary. The test-only [renderer](src/fixtures/render.ts) turns a generated synthetic plan into boards and items. The [fake](src/fixtures/fake-monday.ts) handles only the four query documents in memory. Tests use the real snapshot writer and reader and advance a fixed clock without waiting.

The [schedule integration test](src/schedule.test.ts) combines [Monday cycles and older ChoirGenius events](../import/README.md#schedule), commits the reviewed productions and events, then replays the profile with an additional rehearsal.

After cutover, disable the flag in both processes, retire Monday sources and their secrets, and finish snapshot cleanup. Remove the worker registration and API schema entry, this package, its workspace links and Docker manifest copies, the Monday providers and mapping branches in `@tactus/import`, the domain schemas and the lint boundary. Remove `monday` from `CONNECTOR_KINDS` and the database constraint with a new generated migration after accounting for existing rows. Regenerate the lockfile and verify the resulting workspace.
