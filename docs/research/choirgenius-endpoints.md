# ChoirGenius connector observations

## Vocabulary discovery (#129, 2026-12-24)

This section covers the rendered administrator listings. Raw response formatting, build version, account joins and event filter joins still need verification. Examples below are invented. No site-specific terms, identifiers or member values are required.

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
