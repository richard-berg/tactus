# ChoirGenius connector observations

Observed on 2026-12-24 for #129. The login page advertised Drupal 7. No ChoirGenius build number was visible. See the [synthetic response examples](../../packages/import/src/connectors/choirgenius/fixtures/shapes/). HTML examples isolate the relevant controls, omitting layout and unrelated fields. The examples use invented data throughout. No live credential, identifier or response body belongs in source control.

## Session and request policy

1. Use the guarded HTTP client and the configured tenant origin. `GET /user/login` returned HTML with hidden `form_build_id` and `form_id`, text `name`, password `pass` and a submit control `op`. A single ordinary `POST /user/login` succeeded with only `name`, `pass` and `form_id=user_login` encoded as `application/x-www-form-urlencoded`.
2. With redirects off, success was HTTP 302, an absolute same-origin Location at `/`, a one-byte body and a session cookie named `SSESS` followed by 32 hexadecimal characters. Treat the cookie as opaque and host-only. No expiry was advertised. Never persist or log it. The example uses a reserved host and a dummy cookie. `GET /user/logout` returned 302.
3. Treat a returned login form, missing session or redirect back to login as authentication failure. The failure HTML is a synthetic negative test. No deliberately bad login was attempted. Failure status, redirect and flood thresholds were not advertised. Never retry rejected credentials. On a later session loss use #53's one reauthentication limit.
4. No published request quota or idle timeout was visible. Follow #53's conservative policy of one request at a time, at least 500 ms between requests, respecting Retry-After on 429. Bound response sizes, page counts and retries. A successful observation does not establish a server limit.

## DataTables and profiles

Both listings use form-encoded `POST /g4datatables_ajax_data_router`. The following fields worked without a column list. Responses were UTF-8 `application/json` with a leading LF, then a compact object in the order `draw` (number), `data` (rows), `recordsTotal` and `recordsFiltered` (decimal strings). The JSON examples preserve that layout, including escaped HTML. Parse JSON before reading fields.

| Field | Accounts | Events |
|---|---|---|
| `class` | `AccountAccessTable` | `ManageEventsTable` |
| `search[value]` | `status="@any"` with literal double quotes | `start>09-01-2015` for an example local history start |
| `search[regex]` | `false` | `false` |
| `draw` | `1` | `1` |
| `start` | `0` initially | `0` initially |
| `length` | `100` for paging, `-1` for All | `-1` for All |

All returned complete collections in this sample. No finite maximum was advertised. Use bounded pages in the connector. The second 100-account page agreed with the corresponding slice of All. Validate counts, advance by rows received, detect duplicate IDs and fail on truncated pages as specified by #53. Explicit Any returned equal counts including blocked accounts. Leaving the default filter in place omitted a record.

### Account rows

`accounts.json` contains the full observed key set. Use string `uid` as the external ID. It matched `DT_RowId` and remained stable on a repeated read. Display names can collide. Treat markup and serialized data as untrusted. Never execute or deserialize the opaque `data` field.

| Keys | Handling |
|---|---|
| `uid`, `DT_RowId`, `login`, `data`, `account_creation` | Use the ID. Ignore login details, serialized extras and presentation text. |
| `status`, `status_name`, `account_type`, `account_type_name`, `member_type` | Status and account type are value/label objects with string values. Preserve status independently of membership. |
| `whole_name`, `first_name`, `last_name`, `other_names`, `nickname`, `company_name`, `primary_email`, `pronouns`, `voice_part` | Prefer structured fields. Allow empty and null optional fields. Resolve voice part against the catalog, flag ambiguous matches. |
| `roles`, `subgroup`, `label` | Lists of value/label objects. Populated IDs were numbers. Ignore the empty-string pair on a roleless account. Retain the account. |
| `role`, `role_machine`, `roleid`, `subgroups`, `subgroupids`, `labels`, `labelids` | Nullable parallel strings, sometimes delimited by `::`. Prefer the structured lists. |
| `account_type_icon`, `formatted_name`, `share_address`, `bio`, `gender` | Outside the Phase 0 snapshot allowlist. Ignore presentation markup and unrelated profile information. |

For missing contact fields read `GET /user/{uid}` as HTML without opening Edit. Match the trimmed `.field-label` within each `.field`, including the colon, then iterate `.field-items .field-item`. For **Contact:** select phone entries by `.fa-phone-square`, including nested emphasis. Separate the trailing subtype. Prefer the table's primary email to obfuscated HTML. Skip social links. For **Address:** use `.adr` with `.street-address`, `.locality`, `.region`, `.postal-code` and `.country-name`. **Birthday:** may have only a month and day. Omit an incomplete `PlainDateString` and report the limitation. Never invent a year. No need for an account CSV for these observed fields. Never collect medical or emergency fields.

### Bulk account export (#53, #87)

The authenticated `/tools/imex` menu linked to `/imex/export/G4AccountImex` for account export. Its other links for accounts, events, memberships and music opened upload forms. No event export link appeared here. Keep using the event listing and grids for #130.

The account export page uses the same DataTables router as the directory. POST with `class=AccountExportTable` and the same explicit Any search and paging parameters above. In this check, pages of 100 and the All response returned the same unique `uid` set as `AccountAccessTable`. Use the JSON rows directly. The displayed column list omits the join key.

**Phase 0 boundary.** Keep the narrower route above for #53. The bulk response also carries medical, insurance, emergency contact and private note fields, including keys outside the displayed columns. No field projection was verified. Hiding columns in the browser cannot establish that the server omitted them. Never log or persist whole responses. Revisit bulk retrieval for #87 under the sensitive-data controls.

| Export field | Handling for the final import |
| --- | --- |
| `uid`, names, status, roles, subgroups, labels and voice part | Matched the directory by ID in this check. Validate duplicate and missing IDs independently on each read. |
| `primary_email`, `personal_mail`, `work_mail`, `other_mail` | Primary email differed for some IDs. The export had address-shaped strings where the directory returned strings without an at sign. This does not verify deliverability. Keep source provenance and flag conflicts. The three category fields are arrays of strings. |
| `mobile_phone`, `home_phone`, `work_phone` | Arrays of strings. Preserve multiple entries and allow empty lists. |
| `street`, `additional`, `city`, `province`, `postal_code`, `country` | Nullable strings. Allow empty components. |
| `birthday` | Null or `MM-DD-YYYY` in this sample. The profile may show only month and day. Verify year semantics before treating an exported year as a known birth year. |
| Relationship and custom fields | Empty placeholders can occur inside arrays. Populated family links were not verified. Treat custom fields as tenant-specific and exclude them by default. |

## Vocabulary discovery (#129, 2026-12-24)

Catalogs are independent of assignments. Include unused labels, subgroups and voice parts with zero counts. Use the account's numeric role values and labels for roles observed in use. No independent role ID catalog was visible. The report form also supplies role selection keys, which are distinct from numeric IDs.

1. Read `GET /settings/vocabs`. The index shows Name, Description, Type and Actions. Follow the **manage terms** link in each row. Check pagination and reconcile the number of rows with the index total. This installation offered **Add custom vocabulary**, so the built-in list below is a starting point, not an allowlist.
2. Read the linked `GET /settings/vocabs/{vocabulary}` listing. Preserve source order. Detect an explicit empty list separately from a login page, access failure or unexpected layout. The table may expose a Weight column. Read columns by their header rather than position.
3. Within each row, use the numeric path segment in the **edit** link `/taxonomy/term/{id}/edit`, ignoring the destination query parameter. Do not open that link or submit the form. The name link can be a friendly alias or a numeric taxonomy link, even within a single vocabulary. An alias is unreliable as an identifier.
4. Keep the display text and machine key separately. Parse the final parenthesized key from the right because the display name can contain parentheses. Preserve unknown forms for review. A rename can leave an older machine key in place. Never derive a key from a display name.
5. Scope a source term to the importing organization, source installation, vocabulary and term ID. Normalize integer and decimal-string IDs consistently. Keep different vocabularies separate even when their keys and display names match. Flag conflicting IDs or unresolved references in the import preview. Verify identity across refreshes before assuming a term survives deletion and recreation.

### Built-in vocabulary paths

Append each path component to `/settings/vocabs/`. The last column describes connector handling or an open question, not evidence that every term is used.

| Path component | Meaning | Connector handling |
|---|---|---|
| `event_type` | Event classification | Compare IDs and names with the attendance and forecast form options in #130. Fetch grids only for supported options. Flag discrepancies. |
| `formtag` | Form tags | Keep separate from account labels. |
| `gender` | Gender | Independent of pronouns. Never infer from a voice part or title. |
| `honorific` | Personal title | Preserve separately from given and family names. |
| `label` | Private classification | For account assignments, use the label ID. ADR-024 maps these to manual groups at import time. |
| `member_type` | Membership level | Distinguish from account type, status and access roles. Check whether the account supplies a machine key. |
| `musiclearning_status` | Learning progress | Read the Leaders Only checkbox per term. It restricts which options a member can select. |
| `music_tags` | Music classification | A tag can share its name with an event type. Keep a separate namespace. |
| `product_category` | Store grouping | Applies to products. Never infer membership from it. |
| `program_activity_categories` | Run-sheet activity category | Distinguish activities within an event from its event type. |
| `pronouns` | Pronoun choices | An empty list does not establish that profile pronouns are absent. Inspect custom-field definitions separately. |
| `section_split` | Divisi subdivisions | Keep distinct from voice part. No parent relationship is established by a matching suffix. |
| `source` | How someone discovered the organization | Machine keys can be historical. Preserve both values and ask about ambiguous mappings. |
| `subgroup` | Teams and committees | Map to manual groups independently of labels. Preserve groups with no observed assignments. |
| `voice_part` | Voice classification | Preserve order, abbreviation and color. Use as a fallback to season-specific section assignments per ADR-024. |
| `yesno` | Binary custom-field choices | A missing value remains unknown. Never coerce it to the negative option. |

### Relationships and edge cases

- `GET /settings/customfield` lists field name, type, requiredness, vocabulary, multiplicity, access, area and weight. A text field can share a name with a vocabulary and have no binding to it. Match by explicit binding and field type. No populated binding was available to confirm its wire representation.
- Role management was absent from the observed vocabulary index. Account roles, membership levels and labels have distinct semantics. ADR-024 drops source permissions. Never grant privileges based on a group label.
- Voice part colors appeared as both CSS RGB and hexadecimal strings. Abbreviations can omit the subdivision suffix. Preserve explicit values and flag ambiguous name-only matches. A visual grouping alone does not establish a section hierarchy.
- Synthetic test cases should include `Example (North) (old_key)`, the same key in two vocabularies, a numeric-looking key, both link styles, duplicate names, an empty catalog and an unassigned term. Exercise checked and unchecked learning flags, custom field collisions and missing edit links. No live response belongs in a test fixture.

## Events and grids (#129, 2026-12-24)

### Finding events

Use the administrator's **Events** listing at `/calendar/manage_events`. The personal views at `/calendar/calendar` and `/calendar/events` do not establish coverage of the organization. The administrative listing also defaults to a recent **Range start**. Pick a start before the intended history, check the filtered and total counts and paginate. The **All** option worked for several hundred rows. The UI summarized the date filter with `>`. Verify the boundary before relying on inclusion of events that start exactly on that date.

Use the router response in `events.json`. Every observed `event_id` was a distinct decimal string matching `DT_RowId`. Detail links use `/event/{id}`. Each occurrence gets its own key. Never collapse occurrences by `repeating_series`. Keep all listed events even if neither export includes them. The date filter included the first observed day in a boundary check. Request a small overlap and clip locally.

- Use `label` for the title and `event_type` for the numeric-string term ID. Every observed type resolved in the catalog. Ignore HTML in `title`, `location` and `invitations`, and exclude notes, addresses and online links from connector records.
- `start` and `end` were local wall times in `YYYY-MM-DD HH:mm:ss`. Keep them local pending the organization's IANA time zone. Use the normalized local date. Date-only `date` displays matched exactly the same-day 00:00:00 to 23:59:00 rows. Use both signals for all-day inference. Flag contradictions for review. No cross-midnight example was available.
- No cancellation field appeared in the JSON, column picker or sampled detail. Omit the optional flag when unknown. Never infer cancellation from missing invitations, grid absence or the viewer's status.

### Report forms

| Report | Path |
|---|---|
| Attendance | `/report/attendance_grid_report` |
| Forecast | `/report/attendance_grid_forecast_report` |

Load each form in the current session. Both use POST. Preserve each form's own hidden `form_build_id`, `form_token` and `form_id` in memory. Never log their values. The visible field names are `sets[]`, `event_type[]`, `range_start[date]`, `range_end[date]` and `show_all_events`. The two submit controls are `filter` and `export`. Verify the exact export submission separately.

- The event type option values on **both** forms matched every numeric term ID from `/settings/vocabs/event_type`. Discover the options each run and compare with the catalog. Do not hard-code types or IDs.
- Account sets offered All accounts, roles, subgroups, labels and voice parts. Explicitly choose **All accounts** and **Show all events**. The latter was off by default and the report warns that invitations can restrict event coverage. The forecast body had one fewer row than attendance even with identical dates and those settings. Compare accounts by source identity and surface discrepancies. Never align two grids by row position.
- The page warns that a dash covers both an uninvited account and one with no response. Preserve that ambiguity. Do not derive a decline, absence or invitation from the dash.
- Both HTML grids included the start date and excluded the end date. A window ending on a day with two events omitted both. Moving just the end forward one day included both as separate columns. A full calendar year also rendered in both reports. This establishes a tested range, not a maximum. For #130, retain the one-day over-fetch and clip by local date to the requested inclusive window. Check CSV behavior independently.

### Grid exports

Post the current hidden fields from that report with these form values. Both reports accepted the full requested history from September 2015 to January 2028 in one export. No maximum was advertised. Keep #130's bounded windows of up to 366 days.

| Field | Value |
|---|---|
| `sets[]` | `g4account::public::public` (All accounts). Includes nonmembers. The member-only filter excludes them. |
| `event_type[]` | One current option ID for a per-type export. Omitting the field returned all types. |
| `range_start[date]`, `range_end[date]` | `MM-DD-YYYY` in the source calendar. Both exports also excluded the selected end date in the two-event boundary test. |
| `show_all_events` | `1` |
| `export` | `Export`. For an HTML view use the `filter` submit control instead. |

The other sets use `g4account::role::{key}`, `g4account::subgroup::{key}`, `g4account::label::{key}` and `g4cg_account::voice_part::{key}`. Copy literal option values. The membership of a set can change. In this sample All accounts included every directory name in attendance. The forecast omitted one blocked account. Do not equate absence with a negative response.

**CSV layout.** Both exports were `application/csv`, UTF-8 without BOM. Remove one leading LF before parsing. The observed record separator was a single CR, including a final CR. Preserve empty records and trailing cells. Use a CSV parser with quoted fields, including quoted titles containing commas. Accept LF and CRLF variants from #130.

| Record | Column zero | Remaining columns |
|---|---|---|
| 1 | `whole_name` | One numeric **event ID** per column. Never discard this row. |
| 2 | Empty | Event titles |
| 3 | Empty | Dates in `MM-DD-YYYY`, including duplicates |
| 4 onward | Display name only | Corresponding cell codes, including blank cells |

The ID row resolved every exported column in **both** full-history grids to exactly one listing record. All corresponding titles and local dates agreed. Two listed events with no invitations did not occur in either export. Use the listing as the event inventory. A valid zero-event export has a single-field `whole_name` header, two empty records and one name per remaining row. See `empty.csv`.

Return positional `eventIds` alongside `titles`, `dates` and `rows`. Treat IDs as opaque decimal strings. Join by installation and event ID, cross-check date and type, and report structural inconsistencies by index only. Never join by date, title or column order across files. Both repeated dates and repeated time ranges occurred. Resolve each grid's names independently against the accounts. Preserve unmatched and ambiguous rows for review.

| Source | Codes and meanings |
|---|---|
| Attendance | `1` present, `0.5` partial, `0` absent. Apply any organization-specific attendance mapping later. |
| Forecast | `1` Will, `0.5` Might, `0` Won't, lowercase `v` Virtual. Might maps to RSVP maybe. |
| Forecast leave | `LR` requested, `LA` accepted, `LD` denied |
| Forecast invitation and application | `I` invited, `A` applied, `AA` application accepted, `AD` application denied |
| Both | Blank means no recorded response in the export. Preserve the account and skip the cell. |

The HTML legend identified all forecast codes. `LD` and `A` were legend-only in this sample. Retain the raw nonblank codes in the staging snapshot. Keep leave, invitation and application states distinct from RSVPs. Reject unexpected codes without echoing their contents. The example grids deliberately include those rare states, a duplicate date and title pair, a missing forecast row and an event absent from both grids.
