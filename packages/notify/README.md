# @tactus/notify

## Org templates

Use `compileTemplate({ subject, body }, CATALOGS[kind])` for all stored templates.
Compilation returns a template or issues with a code, part, one-based line and
column, and an optional path. The commands in `@tactus/commands` recompile the
full source on every save. They store the catalog version and require
org-wide `comms:write`. No recipient data belongs in the source.

Load a batch with `loadMergeData(tx, ctx, args)` inside the caller's tenant
read transaction. Pass the configured app origin in `ctx.appOrigin` or set
`TACTUS_APP_ORIGIN`. The loader uses the API's origin validator and the
tenant's `/o/<slug>` path. It loads only the requested OrgPersons and their
own visible RSVPs. The caller chooses recipients. A foreign subject yields
an empty map. Never share this map across requests.

Pass one entry and the org's locale and time zone to `renderForRecipient`.
The subject is plain text with controls flattened, trimmed to 200 characters.
The body renders to Markdown for the text part. Each substitution escapes
Markdown punctuation and flattens newlines before markdown-it renders
CommonMark with HTML, automatic linkification and typographic substitutions
off. Links allow only HTTPS, HTTP and mailto destinations.

```liquid
Hello {{ recipient.first_name }},

**{{ event.title }}** starts {{ event.starts_at | date_local: 'datetime', event.time_zone }}.
[View event]({{ event.url }})
```

## System templates

Only code can call `compileSystemTemplate({ subject, text, html }, catalog)`.
Invalid source throws. Code owns the HTML markup and must use safe contexts
for substitutions. Outputs in HTML are HTML-escaped. The plain text body
and subject use no escaping. Code-owned text goes in `src/messages/en.json`
as ICU messages. For example,
`{{ 'event_count' | t: name: recipient.first_name, count: 2 }}`
uses the org locale with English fallback. A missing key fails rendering.

## Sandbox

Each mode has a single LiquidJS engine. Every part receives a fresh context.
Variables and filters are strict, property access is own-only, truthiness
follows Liquid, and globals are empty. No dynamic partials, relative references
or file reads are available. Each part allows 20,000 source characters, a
100 ms render limit and 1,000,000 allocation units. Static output and
substitutions count toward the allocation limit. For org templates the body
budget covers Liquid and Markdown conversion together, including the parser's
line indexes and tokens and the resulting HTML. The deadline is checked during
parsing and again on completion. Rendering errors carry a fixed message and
code. Never log the underlying Liquid errors.

- Tags are `if`, `elsif`, `else`, `unless`, `case`, `when`, `for`, `break`,
  `continue`, `assign`, `capture`, `comment`, `echo` and `liquid`.
- Filters are `append`, `prepend`, `capitalize`, `downcase`, `upcase`, `strip`,
  `lstrip`, `rstrip`, `truncate`, `truncatewords`, `replace`, `remove`, `split`,
  `join`, `first`, `last`, `size`, `sort`, `map`, `where`, `default`, `plus`,
  `minus`, `times`, `divided_by`, `modulo`, `round`, `escape`, `url_encode` and
  `date_local`. The `raw` filter is a compatibility identity with escaping
  still enabled. Only system templates have `t`.
- `date_local` takes an ISO instant field, a style (`date`, `time`, `datetime`
  or `weekday_date`) and an optional zone. The default is the org's time
  zone. Use the event's zone for event times. The `now` field comes from the
  caller's clock. Liquid's clock-reading `date` filter is disabled.

## Catalogs and invariant 21

Version 1 of each catalog includes `org.name`, `recipient.first_name`,
`recipient.display_name`, `app.url` and `now`. The `event_relative` catalog adds
`event.*` and `recipient.rsvp`. The `production_start_relative` catalog exposes
`production.*`, including the first event, performance and ordered list of
non-cancelled events. For `recurring` those fields use `context_production.*`
and are present only if a context production is selected.

To add a field, declare its path, type, description, classification and source
columns in `src/templates/catalogs`. List items use relative paths. Computed
URLs have no column sources. A sensitive, missing or unclassified source is
never allowed, including in nested lists. Personal fields can only describe
the recipient. Update the batched loader, check catalog version compatibility,
and test the field with synthetic data, including time travel and isolation.
The compiler validates reads, loop item types, aliases and literal property
filter arguments. Each matching `when` runs in source order. For a dynamic
match the compiler requires reads to work across the possible bindings, so
it can reject templates that depend on relationships between data values.
Loop assignments are checked again until the fields available at the start
of an iteration stabilize. All analysis passes share a budget of 20,000
template node visits per part. Exhausting it produces `too_large`.

The renderer separately projects the data through the catalog before Liquid
sees it. Strict rendering still checks missing values, including assignments
skipped by an empty loop. See `catalogs.test.ts` and `engine.test.ts`.

## Dependencies

LiquidJS implements ADR-026 with built-in resource limits. The installed MIT
release also depends on commander for its CLI. Markdown-it (MIT) provides the
CommonMark parser and link validation hook. It depends on argparse, entities,
linkify-it, mdurl, punycode.js and uc.micro. The API's existing
intl-messageformat (BSD-3-Clause) provides ICU plural and argument formatting.
These packages use the workspace release-age policy and require no additional
build-script permissions.
