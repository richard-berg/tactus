# ChoirGenius connector observations

## Vocabulary discovery (#129, 2026-12-24)

This section covers the rendered administrator listings. Raw response formatting, build version and account joins still need verification. Examples below are invented. No site-specific terms, identifiers or member values are required.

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

Every observed row had a distinct detail link of the form `/event/{id}`. Use the numeric path component as the source event key within the installation. Ignore edit links. Recheck ID stability across refreshes. The default Event column displayed a name and either a date alone or a date with a start and end time. Date-only rows need an explicit all-day check. The sampled detail page exposed **Event type**, **Title**, **Date** and **Repeating** under **Basic event info**. **Your status** describes the viewer. Cancellation, time zone and cross-midnight handling still need evidence. Check the listing response for structured fields before considering one request per event.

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

### Matching and synthetic tests

The rendered grids contained no ordinary `/event/{id}` links. This leaves open whether raw header attributes or exports carry IDs. In the administrative listing multiple events shared a date, and some even shared a time range. Every observed date and title pair was unique. This is sample evidence only.

Prefer an explicit source ID. Otherwise restrict candidates by selected event type, local date and exact title when available. Require one unambiguous match per column. Never pick the first candidate or collapse repeated headers into a dictionary keyed by date. Exercise a synthetic pair with identical dates and times but different titles, then make both titles identical and require an ambiguity error. Verify the actual export fields before treating this as a wire contract.
