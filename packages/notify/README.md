# @tactus/notify

## Org templates

The [template API](../../apps/api/README.md#message-templates) exposes saved
templates, editor catalogs, previews and author-only test sends. Test sends
use the shared renderer and sender identity. The org mail gate sends only
to the author's org email address in a live org. In evaluation, it captures
the message unless that address is allowlisted. Test sends create no inbox
items or queued deliveries. Scheduled reports and reminders remain blocked
in live orgs until the [delivery readiness check](#plan-and-commit) passes (#88).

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
Both `production.events` and `context_production.events` omit events with a
visible leave mark for the recipient. The first event and performance still
refer to the whole production. Live previews and test sends use committed
RSVPs and marks. Historical previews use the selected instant and reminder
runs use the fire instant.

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

## Plan and commit

Plan in a tenant read transaction. A source resolves recipients and builds
one `PlannedEmail` per person. Each item has a source kind and ID, category,
urgency, optional event or production reference, a plain inbox title (up to
200 Unicode code points) and summary (up to 500), and a rendered message. Set
`mail: null` for recipients with no address. They still get the inbox item.

Pass a `NotifyConfig` with the application origin and an allowed sender
domain from `TACTUS_MAIL_FROM_DOMAINS` to `senderIdentity`. Use a personal
project domain for testbeds. A position supplies up to five normalized,
distinct addresses active at the planning instant. Null means no Reply-To.
Use `buildOutboundMail({ orgId, category, sender, to, rendered })` to create
a transactional message for one recipient. Pass only `address` and optional
`name` for each address. Extra fields are rejected. The transport assigns Message-ID.

Production uses `noTokenMinter`. Replays use `inertTokenMinter` and capture
the plan directly, without committing it. Phase 0 requests no tokens.
Without an additional review, `channelsFor` selects email for every category. Preferences, unsubscribe
and open tracking (#88) must ship before go-live. While any are missing,
`liveMailReadiness()` blocks go-live and all live notification deliveries
except `account_security`.

In the source's authorized command, call
`commitPlannedEmails(tx, ctx, { origin, originId, runId }, planned)`.
It validates the entire batch before writing, using the same strict
`OutboundMailSchema` as the transport. It processes recipients in ID order.
Each new inbox row stores a snapshot of the validated message.
Each addressed recipient also gets a queued delivery
and a job. Reusing a run ID skips existing recipients. The rows, job and
`notifications.committed` counts share the caller's transaction.

### Consent and suppression checks

The optional fifth argument to `commitPlannedEmails` is a synchronous
`NotificationMailLookup` over trusted records loaded for this transaction.
It may only remove email from an otherwise authorized plan. Never accept a
snapshot from a browser or cache one between requests. Missing, mismatched or
unavailable records keep the inbox item with null email and create no delivery
or job. A repeated run cannot requeue a suppressed recipient.

[The shared rules](../domain/src/mail-consent.ts) bind each decision to the org,
OrgPerson, normalized destination and category or list. Organization email
defaults yield to a member's preference. Explicit opt-out disables optional
email. Account and security notifications and categories marked mandatory
require a manage-preferences link. Optional notifications and every list,
including required lists, require one-click unsubscribe. An imported or
admin-added list member needs the addition notice first. A public signup needs
double opt-in. Evaluate each list separately before deduplicating recipients.

`addedMemberNotice` evaluates the separate [ADR-029 addition notice](../../docs/technical-design.md#adr-029-org-signup-gate-and-abuse-controls-accepted-2026-10-11).
Use one trusted record per org and OrgPerson across lists and repeated admin
or import additions. Bind the normalized destination to that record. Supply
the tenant's current locked lifecycle, the real wall clock, current
`liveMailReadiness()`, explicit non-replay context, tenant limits, breaker,
enforcement, suppression and opt-out checks. Only an unsent, eligible addition
at or after go-live returns `one_click`. An accepted notice returns
`unchanged`. Pending or uncertain attempts, missing evidence, opt-outs and
public signups yield no notice.

A decision creates no permission or delivery record. Before live use, reserve
the attempt atomically, recheck restrictions, include a protected one-click
opt-out and reconcile uncertain outcomes before retrying. Only accepted notice
evidence can satisfy that prerequisite for list mail. Honor a subsequent
opt-out in the applicable list consent check. Treat addresses, opt-outs and
delivery history as private records. Never include them in diagnostics.
No gate, token, job or external sending behavior changes here.

For already authenticated and classified feedback, `suppressionFromFeedback`
checks the accepted delivery's org, provider message ID and exact normalized
recipient. Investigate unmatched events. Use a single platform suppression per
address, deduplicating by source event and address. A suppression in one org
blocks the same address in every org. Only a private address check enters
eligibility. Never reveal the originating org, event or reason to another
tenant. Treat addresses and preferences as personal and feedback as private
platform abuse data. Keep them out of events, jobs, logs and diagnostics.

[The offline circuit breaker](../domain/src/mail-circuit.ts) evaluates each
org independently. Supply trusted prior state, operator-approved thresholds as
decimal fractions, and a measurement window and expiry for each rate. Each
complete count covers its exact `[from, to)` interval and remains usable from
`to` until the exclusive expiry according to the wall clock. Missing evidence,
zero denominators, expired counts and threshold equality all block mail.
A healthy window after a trip indicates recovery while keeping the circuit
open. No reset, timer or live delivery path is provided. A closed circuit
satisfies only the circuit check in `orgMailEligibility`.

[The synthetic probation quota](../domain/src/mail-quota.ts) shares one
counter per org and caller-defined day across list and ordinary notification
mail. Supply trusted classifications and complete, nonoverlapping
`[from, to)` intervals, limits and opening usage for the drill. Each eligible
recipient reserves one slot. An exhausted day blocks retries. A missing day
or a change of day during reservation fails closed. Account and security
mail and urgent notifications are exempt from quota under invariant 36.
Consent, suppression, enforcement and breaker checks still apply. Platform
login mail never enters this path.

Each run owns fresh process-local counters. The [quota tests](../domain/src/mail-quota.test.ts)
exercise failed atomic exchanges, recovery at a supplied boundary and a
23-hour interval. No cap, calendar or live policy is selected. Production
still needs authorized Postgres accounting in the same transaction as the
send, retry deduplication and reconciliation of uncertain outcomes. No
reservation here may be used as a live authorization.

[Domain tests](../domain/src/mail-consent.test.ts),
[circuit tests](../domain/src/mail-circuit.test.ts) and
[inbox tests](../mail/src/notifications.test.ts) supply offline evidence for
#389. Only tests provide the lookup. The Phase 0 gates stay closed. Before
activation, implement authorized preference and unsubscribe writes, protected
links, required footers and headers, authenticated feedback ingestion, durable
suppression, per-attempt rechecks, atomic tenant limits, monitored circuit
breakers and response. Operator decisions on thresholds and recovery remain
open. A consent result alone never enables delivery, lifts staging restrictions
or permits a live send during a replay.

### Synthetic mail drills

Run the [local harness](../../scripts/ses-drills.ts) from a clean, independently
verified candidate checkout. Set `REVISION` to its full lowercase commit SHA.
The harness checks the format only. The caller must verify the checkout.
Use Node 26 and the frozen workspace dependencies.

```sh
pnpm exec vitest run scripts/ses-drills.test.ts
node --conditions=@tactus/source scripts/ses-drills.ts "$REVISION" admin |
  node scripts/ses-readiness.ts "$REVISION" admin
node --conditions=@tactus/source scripts/ses-drills.ts "$REVISION" import |
  node scripts/ses-readiness.ts "$REVISION" import
```

Each drill emits a JSON evidence envelope for #389. The checker verifies the
revision and addition source. Expect an incomplete result
with `abuse_response` missing and no failed traces. The harness cannot exercise
abuse handling. A successful generator exit only indicates
that it produced a transcript. Check the observations and inspect the
implementation at the same revision.

Each trace starts with fresh fixtures. Only the revision, addition source and fixed
organization aliases, stimuli and outcomes enter the report. The shared address and control
address are synthetic personal data. The local preference records, delivery
IDs, feedback, samples and private source identifiers stay in memory.

| Trace | What the observed outcomes mean |
| --- | --- |
| `signup` | The public-list decision blocks pending membership and rejects another org's confirmation evidence. The fixture changes its local record only after a matching double opt-in decision. |
| `added_notice` | A synthetic ready org plans a notice for an admin addition or import. The local fixture records acceptance only after a one-click decision, checks eligibility before and after notice opt-out and verifies that a repeated addition yields no second notice. A separate test supplies the real, currently closed readiness gate. |
| `list_unsubscribe`, `category_unsubscribe` | The fixture records a verified action in a scoped in-memory set. Repeated additions to that set have no effect. The domain decision returns the required link type. For notifications, `inbox_only` means the actual planner omitted email. No inbox row is written. |
| `bounce`, `complaint` | A recording client returns a synthetic SES receipt. The correlator rejects another org’s configuration set and matches SES-shaped feedback to the original envelope. A local store records one suppression on replay. Blocked attempts produce zero recorded SES calls in either org. The local lookup exposes only the address and block flag. |
| `quota` | A list and a notification read the last slot concurrently in one process. The trace requires exactly one successful reservation and one failed atomic exchange followed by exhaustion. It checks the losing retry, an independent tenant, the next supplied day and the actual consent and notification decisions. |
| `breaker` | Two healthy tenants receive separate synthetic threshold crossings. Each actual circuit decision feeds the notification planner. The test rates, counts and windows have no operational defaults. |

Here `accepted` means eligible in the local simulation. No provider is invoked.
These drills assume verified inputs. They cannot establish authentication,
authorization, HTTP unsubscribe or confirmation, durable state, link rendering,
SES acceptance, live monitoring or delivery readiness. Keep #77 and all
existing gates closed pending separate evidence and review. The
[negative tests](../../scripts/ses-drills.test.ts) exercise broken integration
and verify that diagnostic details never enter the report.

## Delivery

Only `job.notify.deliver_email` may send or fail a delivery. The worker locks
the queued row, checks live readiness and calls `OrgMailer`. In evaluation,
only allowlisted addresses reach the provider. Other recipients get a
`captured` delivery linked to the outbox row. A successful provider call
records `sent`, both provider and message IDs, and the wall-clock instant.
The worker ignores completed deliveries. Held and bounced states await
later channel and feedback processing.

For a provider rejection or a gate error, the worker rolls back the send
to a savepoint, discarding any capture. It keeps the delivery locked until
it commits `failed` with a fixed code and emits the completion event.

Retryable provider failures roll back the entire transaction and Graphile
retries with backoff, up to five attempts. After the last rollback the
worker runs `notification_delivery.fail` in a separate transaction. A duplicate
job that acquires the lock between those transactions can try the send
again while the delivery is still queued. The worker records the queue's
attempt number on completion.

Delivery is **at least once**. If a provider accepts the message and the
database commit fails, the retry may send another copy.

## Reminder rules

Each rule references a saved template of the same kind. Org-wide `comms:write`
allows creation, replacement and deletion. `comms:read` allows reading rules and
cursor-paged run counts. A referenced template cannot be deleted. Deleting a
rule removes its runs and leaves the originating rule ID on inbox items.

| Trigger | Fire time | Occurrence key |
| --- | --- | --- |
| `event_relative` | Event start plus a minute offset, optionally filtered by event type | `event:<id>` |
| `production_start_relative` | First non-cancelled event start plus a minute offset in the selected or default ensemble | `production:<id>` |
| `recurring` | Weekly cadence in the org time zone, with optional context production | `recurring:<YYYY-MM-DD>` |

Cancelled events and productions never fire. The org tick considers active
rules in the same 60-minute window as reports, from the latest edit onward.
It warns once per missed occurrence. Weekly rules advance a local schedule's
cutoff. Relative rules record the subject key and missed fire time in
`reminder_skip` so even a later insertion with an earlier fire time gets
counted. A skipped subject can still run if it moves to a future time.
A unique key prevents another run after a reschedule, a retry or a concurrent
tick. Before committing, the worker rechecks the rule revision. For relative
reminders it waits for schedule edits to the production or standalone event,
then rechecks subject eligibility, event ID, production, start and end under
lock. A move to another production or to standalone invalidates the planned
audience even if the times match.
A later tick can replan within the window. The worker commits notifications,
deliveries, jobs and the completed run together. Empty runs record `nothing_to_send`.
Planning errors produce a terminal `failed` run with a fixed error code.

The worker discovers due occurrences with `findOccurrences` and passes
`noTokenMinter`. A replay constructs one `relativeOccurrence` for the
requested subject or one `recurringOccurrence` for the org-local date.
It ignores the active flag, cadence and offset. Cancelled events or
productions, productions without a non-cancelled first event and subjects
outside the rule's event type or ensemble filter yield an empty plan.
Both paths call
`planReminderRun` in a read-only tenant transaction pinned to the fire
instant. A replay uses `inertTokenMinter`, just like a report replay.
The API then runs `evaluation.replay_scheduled_run` at the wall clock.
It passes each addressed message to `OrgMailer` with `replay.asOf`.
Only captures, their audit trail and the replay event persist. There are
no deliveries, notifications, run records, cap changes or jobs.

The planner evaluates the audience at the fire instant and suppresses
approved leave as of that instant. It checks the org-local calendar day
from midnight to the next midnight and any overlap with the subject event's
`[starts_at, ends_at)`, using the first event for a production. It then counts
each person's notifications for that rule in
`(firesAt - capDays × 24 hours, firesAt]`. The default cap is one per day.
The worker rechecks the cap under the rule lock at commit to account for
other delayed or simultaneous runs. This check includes visible commits
with later timestamps because command clocks freeze before lock acquisition.
Each distinct recipient gets one inbox item, even with no address. Runs
store suppression and missing-address counts.
Position holders supply Reply-To. There are no staff copies. Normal and low
urgency are allowed, and account security is reserved for the system.
The same evaluation and live delivery gates apply as for reports.

### Reminder presets

With org-wide `comms:write`, call `POST /api/v1/orgs/{orgId}/reminder-rules/presets`
once per preset. The request takes a `preset` key and optional `overrides`.
For example, this installs a paused rule for review.

```json
{ "preset": "unanswered_rsvp_nag", "overrides": { "active": false } }
```

The response is 201 with `rule` and `template`. Both are ordinary editable
records. The template starts in the org locale with English fallback.
Changing the locale later leaves its wording intact. Installations default
to active, with no Reply-To. Set `replyToPositionId` for replies. Neither
preset family copies staff. The live readiness check still applies.

- `unanswered_rsvp_nag` runs Tuesdays at 07:30 local time, capped at one
  reminder per person per six days. Override `cadence` to change the schedule.
  The audience is the current production roster with an unanswered upcoming
  RSVP. The recurring catalog's `recipient.unanswered_events` lists future
  events in that production in start order, filtered by `contextEventTypeIds`
  (all types by default). It excludes cancelled events and events whose
  effective invitation mode is `calendar_only`. The event's override takes
  precedence over the production's override, then the event type's default.
  Calendar-only events remain in `context_production.events`. The recipient
  must be on the effective roster at event start with neither a visible RSVP
  nor an attendance mark at the fire instant. Leave marks count as answers.
  The list supplies `title`, `starts_at`, `time_zone` and the event page `url`.
  When a template uses this list, the planner skips recipients whose lists
  are empty (`skipRecipientIfEmpty`) and increments `suppressedEmpty` for
  each one. For example, an unanswered concert can put a singer in the
  audience, but a rehearsal-only reminder skips them if all their unanswered
  rehearsals are calendar-only.
- `welcome_new` and `welcome_returner` fire 14 days before a production's first
  non-cancelled event in the default ensemble. Override `offsetMinutes` or
  `ensembleId` to change these defaults. Both audiences require an on-roster
  entry for the subject production and none for its eligible predecessor.
  New members have an accepted audition in the subject season. Returners
  do not. The comparisons hold even after the previous concert ends.

For Cantori, use `America/New_York`, set the nag's `contextEventTypeIds` to
an array containing just the Rehearsal type ID, and set `replyToPositionId`
to the attendance position ID. For both welcomes, start with Python's target
date, 14 calendar days before the current concert. Choose the desired local
send time that day. Set `offsetMinutes` to the signed elapsed minutes from
the **next** production's first event to that target, accounting for DST.
For example, if that event is exactly seven 24-hour days after the concert
and the target is exactly fourteen 24-hour days before it, use `-30240`.

A fixed offset can drift from Python as the gap changes. For each historical
pair of productions, [replay the welcome rule](../../apps/api/README.md#replay-one-scheduled-run)
twice with the next production as the subject. Set `asOf` to Python's target
instant, then to the first event's start plus `offsetMinutes`. Compare the
recipients and rendered dates in the two sets of captured messages. Check
season boundaries explicitly. Python skipped the last cycle, while Tactus
evaluates each production with a first event, even at the start of a new season.

## Report schedules

Inject a registry from the composition root with
`createReportKindRegistry(kinds, reportPermissions)`. The permission lookup
comes from `@tactus/commands`. Without one, every candidate is excluded.

Set the worker's `TACTUS_APP_ORIGIN` and `TACTUS_NOTIFY_MAIL_DOMAIN` to the
application origin and sender base domain. Include the corresponding org
sender domains in `TACTUS_MAIL_FROM_DOMAINS`. Missing or invalid settings fail
planning closed. The live readiness gate still applies to Admin reports.
Evaluation sends only to allowlisted destinations and captures other mail.

Weekly cadences use sorted, unique ISO weekdays (Monday is 1) and a local
`HH:MM` in the org zone. Select all seven days for a daily report. Temporal
moves times in a DST gap forward by the gap and picks the earlier instant in
a fold. Every minute `notify.tick` enqueues a tenant-scoped `notify.org_tick`.
Register another `DueFinder` in the worker's `createTick` list to share this
window. The report finder considers occurrences in the last 60 minutes,
excluding the start and including the end. It warns once for stale dates,
skips inactive schedules and ignores occurrences before the latest edit.

`planReportRun` reads through a read-only transaction with the clock pinned
to the occurrence. Resolve audience membership and positions at that time.
Recipients need a linked, provisioned and verified login. They must also meet
the current login policy and pass the kind's current app access check.
The worker acquires the lifecycle lock and checks live readiness. After
the mail gate locks the allowlist, it calls the worker's report check before
either capture or send. The check locks the report and access rows, then
evaluates role and policy validity at the current wall-clock instant.
The delivery update, event and audit record keep the command's original
timestamp. The schedule, identity, address, login policy, existing recipient
assignments and report subject stay locked through the send.
A dynamic login policy can also depend on other
facts, including newly inserted rows. Changes to those facts after the check
cannot retract a message already handed to the sender.

The run's `excludedCount` warns admins of inaccessible recipients without
revealing their identities. A delivery-time exclusion happens before any
capture or send, so the worker commits the warning and the failed delivery
together. A duplicate job leaves the count unchanged.
A replay uses the same planner with inert tokens and never commits its output.
A worker commits the run, notifications and jobs together. A planning failure
records a fixed code and completes the occurrence.

### Adding a kind

1. Implement `ReportKind<P>` with a unique snake_case name, urgency and a
   strict Zod object with defaults. Parameters must be directory data.
   Declare tenant IDs in `parameterReferences` so schedule creation and
   replacement reject missing or foreign resources with 404.
2. Share `canView` with the app view for the same org and subject. Include
   every relevant target and reject missing or unverifiable targets.
3. Make `plan` return `send: false` when the send condition fails. Otherwise
   return the report data, subject reference and short inbox description.
   Apply canonical roster, scoring and as-of queries at the pinned instant.
4. Define a merge field catalog with classified column sources and a
   code-owned system template. Registration checks the catalog and compiles
   once. Rendering uses the org locale and zone, once per occurrence.
5. Add the kind in `apps/api/src/reports.ts` for both entrypoints. Test
   conditions, time travel, access revocation, delivery and sensitive-data
   canaries. The synthetic RSVP kind lives only in `@tactus/notify/testing`.

### Pre-rehearsal dashboard (#64)

`pre_rehearsal` replaces the same-day projected report. It picks the first
non-cancelled, attendance-tracking production event that has not ended at the
scheduled instant. The optional `eventTypeIds` array limits that search to
those types. The default `null` allows all types, and an empty array allows
none. The schedule sends only on the event's start date in its own time zone.

The table counts expected singers by their effective section, in tree order,
with unassigned singers last. A visible excused mark overrides any RSVP.
Yes, Partial and Virtual count as Confirmed. Maybe, No and missing answers
count as Maybe, Absent and Not marked. The email lists everyone except
unexcused Yes respondents by name, with links to their pages in this org.
It omits addresses, RSVP notes, attendance notes and leave reasons.

For Cantori, set the org zone to `America/New_York`, choose all seven
weekdays at `14:00` and put only the Rehearsal type ID in `eventTypeIds`.
Use the debrief's attendance and section leader positions as recipients
and the attendance position for Reply-To. Each recipient needs current
`attendance:read` access to the event. A group-scoped section leader can
read this whole-choir report. This does not expand editing or sensitive
access. The live delivery gate still applies.

### Next-production pipeline (#65)

`pipeline` compares the current production with the next by non-cancelled
performance order. A polling gig can be next. The header shows each
production's first and last non-cancelled events. Both the header and
relative audience references use the org's default ensemble unless the
caller supplies `ensembleId`. Explicit references in a group still apply.

Install the following saved audiences once. Each remains an ordinary
expression group. Singing means the `on_roster` category, including Partial.
Undecided means `candidate`. Acceptance refers to the current season.

| Preset key | Who appears | Emphasis |
| --- | --- | --- |
| `next_undecided` | Undecided for the next production | Action |
| `returners` | Sitting out now, singing next, no acceptance this season | Info |
| `joining_auditionees` | Accepted, sitting out now, singing next | Info |
| `uncommitted_auditionees` | Accepted, singing in neither production | Action |
| `departures` | Singing now, neither singing nor undecided next | Info |

An accepted auditionee can appear in both action sections. The view
evaluates every configured group live at the requested instant. The email
links names to member pages. Viewing and receiving require org-wide
`rosters:read` and `auditions:read` at the wall clock.

If any configured audience can no longer be evaluated on a send date,
the worker records the occurrence as `failed` with `plan_error`. It sends
no partial report. Correct the audience or remove its pipeline section
before the next occurrence.

The schedule checks one to four `sendOn` rules on each occurrence in the
org zone. `midpoint` adds half the calendar days between the first event
and performance to the first event date, rounding down.
`days_before_performance` subtracts `days` (1–120) from the performance
date. Matching multiple rules still sends once. There must be a next
production. Set `nextInSameSeason` to true to skip the season's last
production. It defaults to false.

For Cantori, install all five presets and schedule `pipeline` every day
(ISO weekdays 1–7) at 09:00 in `America/New_York`. Select the attendance
and artistic-director positions as recipients. The schedule's optional
`replyToPositionId` defaults to `null`, which omits Reply-To. To direct
replies to the attendance team, set it to the attendance position ID.
Use the default dates and require the same season with these parameters.

```json
{
  "sendOn": [
    { "kind": "midpoint" },
    { "kind": "days_before_performance", "days": 14 }
  ],
  "nextInSameSeason": true,
  "ensembleId": null
}
```

The existing live delivery readiness check applies.

### Rehearsal debrief (#63)

`rehearsal_debrief` replaces the nightly attendance report. “This Week”
becomes a section table for the selected event. It counts expected singers
as attended (present or partial), absent (including missing marks after
the event ends), or excused. Each value with `flag_in_debrief` also gets a
column and a named list. A Late mark can count as both attended and Late.
Absence details show prior notice (Marked or AWOL?), running points and
the policy step. Guidance appears once per reached step, in ladder order.
When the policy has no score for an expected absence, such as a future
mark or a rehearsal outside the rolling window, only the counts include
that absence. The debrief explains the omission and hides the name from
both the absence and flagged lists. Production risk still uses the current
policy evaluation.
Missing marks prompt follow-up. “Marked but not on the roster” lists
unexpected marks separately from the counts.

“This Cycle” shows the production span and current roster by section,
candidates to confirm, and people at risk. Risk uses the policy scope,
which can cover a season or rolling window. The list shows total and
current points, flagged marks and the current step. Names link to member
pages. Reports exclude addresses, notes and leave reasons.

The schedule selects the latest counted event ending in
`(firesAt − lookbackHours, firesAt]`. It sends nothing if none qualifies.
`lookbackHours` is an integer from 1 to 168 and defaults to 24.
`eventTypeIds` defaults to `null` for all types. An empty list allows none.
Creating or replacing a schedule requires every listed event type to exist in the org.
Optional `atRiskThreshold` (positive decimal string, or `null` to disable)
and `countProjected` (boolean) override the ladder for this report only.

For Cantori, use the `cantori` policy preset and schedule all seven weekdays
at `22:00` in `America/New_York` with a 24-hour lookback and only the
Rehearsal type ID. Send to the attendance and section leader positions
with Reply-To set to the attendance position. Recipients need current
event attendance read access at planning and delivery. The live delivery
gate still applies.
