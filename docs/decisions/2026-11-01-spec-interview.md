# Spec interview decisions (2026-11-01)

The operator settled these while rewriting the Phase 0 "Needs spec" issues into full task specs. Issue specs cite them by code (C1, X8, K3, ...). Design-level decisions are also recorded in [technical-design.md](../technical-design.md) and [domain-model.md](../domain-model.md), which win if this log and they ever disagree. Split-off tasks are named by their issue numbers.

## Cross-cutting data model
- X1 Imported RSVPs: add `rsvp.source` (e.g. 'import' | 'member' | 'admin' | 'automation'). Import rows are exempt from `recordedAsOf()` hiding, so they're visible at every instant. Real `recorded_at` timestamps are kept for last-writer-wins. (#34 owns `recordedAsOf()`; #59 extends/uses it; #38b and #56 follow.)
- X2 Role scope: a RoleAssignment's scope is a reference to a Group (manual OR expression group); NULL = the whole org. Not an inline AST.
- X3 Seasons: inclusive local `date`s (start, end), converted to instants with the org time zone.
- X4 Production dates: the "span" (all events, including cancelled ones) is used for date-range matching. The "anchor" (last non-cancelled event) is used for Performed, at-the-time facts, and Current/Next.
- X5 Effective section "at the production": the assignment at the anchor, falling back to the latest-starting assignment that overlaps the span.
- X6 Relative refs: Current/Next production counts every non-cancelled production, so a polling gig can be Next. Current season = the latest season already started; it holds through gaps.
- X7 Split the permission service out of #35 into a new task "Permissions: capability catalog + checker" (blocked by #35, #32). #35 only stores roles and validates scopes.
- X8 #72 widens the API RequestContext with ctx.org / ctx.actor. #59 is blocked by #72 and the Permissions task.

## Entities
- #32: free-text event `location` now (Venue later). Defer section minimums to Phase 1. Backward production transitions: from any state back to proposed/polling/confirmed, with an explicit flag. `schedule_changed_at` is bumped by start, end, AND call time.
- #34: losing offline writes emit a `*.write_superseded` domain event (amend ADR-030). Marks on later-cancelled or non-tracking events are kept and ignored by scores. Data classes: values `directory`, RSVP note `personal`, `attendance_note` `sensitive` (so the debrief email can't show attendance notes).
- Leave (split from #34): marks only events where the person is effectively on roster. It's applied in the same command when an event is created or rescheduled inside an approved leave.
- #35P: add `auditions` to ADR-028's scope areas. Sensitive read is PER AREA, not org_admin-only: e.g., an auditions/membership role can read audition notes. The spec must propose a concrete role x area x {read, write, sensitive:read} matrix for operator review.
- #36: add `section_id` (voice part) and `inquired_at` to Audition. Stage and dates are class `directory`.

## Audience
- Split #38 into #38 (core), #38b (production/event operands), #38c (history operands).
- AsOf(date) = the start of that local day. During = overlaps the range.
- InGroup on an expression group at a non-now time: RE-EVALUATE the group's expression at that time (not rejected). The DAG check still applies. Materialized membership serves only "now".
- CustomField on `sensitive` fields: rejected.
- AttendanceScore has a `measure` field: absencePoints | credit | rate.
- Rsvp/NotResponded on a production: explicit `match: all|any` plus `upcoming`; skips cancelled and calendar_only events.
- Remove the unused `tactus/no-raw-sql` exemption for packages/audience (operator approved; the #38 spec includes that edit).
- Performed = a non-cancelled production whose anchor started in range and before now, with the person on roster at that event.
- Audit `audience_member` (diff-based refresh). Refresh on save, plus a debounced ~10 s per-org job, plus an hourly cron.

## Fixtures

> **Superseded in part on 2026-12-27 (#42, ADR-024).** Named fictional organizations replace the calibration sheet, manual measurements and proposed cloud measurement job. F6 below is historical. Command-layer seeding and synthetic connector fixtures still apply.

- #41 seeds THROUGH THE COMMAND LAYER (no direct-write exception). Domain events are emitted. Performance for the 1,000-org load set must be addressed (e.g., batching inside commands, or the load set built once and dumped).
- Generator lives in a new package `packages/synthetic`.
- Each connector task (#53, #54, #56) renders its own source format from the generated org (round-trip test); #41 blocks them.
- Calibration stats: by hand now; later, a cloud-only job runs measureShape() on the prod eval org after #83.
- #42 stays a Pair task (no operator split).
- The calibration sheet is committed under a NEUTRAL name, e.g. `calibration/reference-choir.json`, with no Cantori naming in the repo.
- Accept the split of #41: a new "Seed CLI + multi-org load set" task (it blocks #46, and #49 if Compose seeds).

## Evaluation / time travel
- Pretend instant: a `Tactus-As-Of` request header, kept per tab by the web app.
- Two clocks: ctx.clock = the pretend instant; ctx.wallClock = real (auth, role-assignment checks, rate limits, tokens, tactus.now).
- Allowlist: a tenant table `mail_allowlist_entry`, managed by org admins, capped at 50 (revisit before public signup).
- Replay runs in the request. Replay IS a command (the instant goes in the body; invariant 16 stays absolute).
- Split the web UI out: A "Time-travel picker + banner" (S; blocked by #59, #72; blocks #73). B "Outbox viewer, allowlist editor, replay dialog" (M; blocked by #60, #61, #72).

## Security (#19 #20 #22 #24 #25 #104)
- S1 Code scanning needs a public repo: #98 makes the repo public (drop its "or GitHub Pro" option); #19 is blocked by #98.
- S2 Dependency license allowlist: permissive + MPL + LGPL + GPL-3 + AGPL-3.
- S3 http-guard is built on `undici`.
- S4 The guard is required ONLY for URLs from tenants, third parties, or imports. Operator-configured infrastructure endpoints (SES, S3/R2, SMTP, Secret Manager SDKs) are exempt. Reword AGENTS.md + ADR-021 accordingly (#20 does the doc edit).
- S5 API org addressing: `/api/v1/orgs/{orgId}/...` (UUID). Slugs are for web URLs only.
- S6 Another org's ID in a request body returns 404.
- S7 Container gate: Grype fails on ALL High-or-above findings (not only fixable ones). The spec needs a documented, reviewed exceptions file for unfixable base-image CVEs.
- S8 CSP: enforce Trusted Types now; strict style-src 'self'; SPA headers go in a `_headers` file generated from one module. #71 sets the `__Host-` cookie; #25 only tests it.
- S9 Literal-only error rule: applies to everything except tests, fixtures, scripts/, tooling/, and test-db; all current violations are rewritten. AppError details are redacted by key, with a documented key convention.

## Data-model core (#28 #29 #30 #58)
- C1 Commands live in a new `packages/commands` (@tactus/commands).
- C2 Event and job payloads: IDs, enums, and instants, plus fields classed `directory`, checked when the event is defined.
- C3 Event sources = rsvp | form | admin | automation | self | import | system (amend ADR-022).
- C4 #28 enqueues jobs; a NEW task "Worker process" runs them (runner, handlers, crontab, worker DB role). #40, #51, and #68 are blocked by it.
- C5 A new `system` actor kind (change the #27 audit trigger), carrying a named job/purpose. `authorize` allows `system` only for commands that opt in. Imports (#51), seeding (#41), and jobs use it. The #27 trigger change lands in the Worker-process task, or in #28 if it's needed earlier (the #28 spec decides; it must be early enough for #41).
- C6 Time-range guard: an update can only close an open range; delete is allowed for corrections. Replacing a fact when later facts exist: the new fact overrides the future, and later facts are deleted. Always use btree_gist exclusion constraints (amend ADR-022's PG18 conditional).
- C7 Org = a global `org` row plus a tenant `org_settings` table (settings can FK tenant tables).
- C8 A global person->org mirror table maintained by a trigger (#30). It serves #72's listMyOrgs and account deletion.
- C9 The platform operator is a `platform_operator` table that only the migrator writes.
- C10 PolicyBinding moves to a new small task, blocked by #37 and #35.
- C11 Split #30: core + #115 (linking, profile sync, account deletion) + #116 (custom fields). On link, the person's values replace the org copy (except overridden fields). Sync runs in the same transaction, org by org. global_audit_log cleanup is deferred to the person-purge task. Custom-field visibility is members/admins (sensitive is forced to admins); values are keyed by the field's immutable key.
- C12 Go-live: the operator now; org admins once Permissions lands.

## Infra (#43-#50)
- I1 Accept the splits: #44 -> 44 (A: SAs, registry, secrets) + #123 (B: Cloud SQL + runtime); #48 -> backups + security alerts. Raise #49 to P0.
- I2 Accept: a one-time, documented manual apply of the bootstrap roots. State lives in a GCS bucket per project (#43 blocked by #76, #98). Lock down mail on jointactus.com now (null MX, SPF -all, DMARC reject). Region us-east1. Harden Cloud SQL logging. Promote the same OCI archive by digest to each project's registry. Provenance/SBOM attestations once #98 makes the repo public.
- I3 PR previews: the staging project, a separate service with a zero-permission SA, a Neon branch per PR, PUBLIC URLs capped at 3 instances, and the seed CLI shipped in the prod image behind its guard.
- I4 R2: the operator mints the app's R2 tokens by hand (runbook); a separate R2 admin token is held only by the apply environments.
- I5 Backups: Cloud SQL managed export gated by the drill's row counts (per-org dumps as the fallback), in a same-project bucket locked for 35 days.
- I6 Compose: Caddy serves a placeholder until #70. Traces: Sentry's built-in OTel, sample rate 0 by default.
- I7 New tasks: an edge Cloudflare Worker (SPA + /api routing), browser Sentry (after #70), and an S3 ObjectStore adapter. New operator issues: Cloudflare OpenTofu tokens, R2 tokens, a Neon account. GitHub Environments fold into #98. The graphile-worker entrypoint belongs to the "Worker process" task (C4).

## Web / mail (#66 #70-#73)
- W1 #66: aws4fetch + a raw MIME builder; a static IAM key limited to ses:SendEmail, from Secret Manager; SES tenants/config sets named by convention and created by OpenTofu (revisit before self-serve). Drop #77 and #47 as blockers of #66; add #20.
- W2 #70: FormatJS; Chromium only in Phase 0 (WebKit before member flows); light + dark from the OS setting. #70 enforces a provisional strict CSP in e2e; #25 owns the production policy.
- W3 #71: wrap Better Auth as our own /api/v1 operations. Audit the auth tables in public. Better Auth's internal system-clock reads are a documented library exception. Phase 0 accounts come from a TACTUS_BOOTSTRAP_EMAILS env allowlist. Codes are sent inline. Defer HumanCheck to Phase 1. Rate-limit buckets go in an audited global table.
- W4 **OQ-71-7 is PENDING (operator: "not sure, revisit before impl")**: whether Better Auth writes are exempt from the command layer. #71 must state this as an unresolved operator decision in its spec (with both options and their consequences), and #71 will NOT be marked Ready until it's answered.
- W5 Org access (OQ-72-2): REQUIRE the `login_access` PolicyBinding NOW, evaluated LIVE for the single person via the audience compiler. So #144 is blocked by the PolicyBinding task and #38. #41 must seed login_access bindings (so #41 is blocked by the PolicyBinding task), and #22's personas rely on them.
- W6 #73: ID-ordered cursors with client-side sort; personal fields only to admin:read holders until per-field visibility exists; a semantic HTML table for the attendance grid.
- W7 Accept the splits: #71 -> 71 + #143 + #141 + #142; #72 -> #144 + 72; #73 -> 73 + #146 + #145.

## Import (#51-#57)
- M1 Accept all splits (51/51b/51c, #128/52, 53/53b + the operator CG-capture task, 56/56b/56c/56d, 57/57b, #149).
- M2 Fetched source data lives in object storage (R2). Commits only while the org is in evaluation. Parse in the worker (pure TS, size caps, Zod).
- M3 Wipe: keep import settings + org admins linked to accounts (role, refs); other tables opt in to "keep" via WIPE_POLICY. Audit rows are deleted by the migrator holding DELETE on audit_log, allowed by the guard only with a per-org marker set by one evaluation-only SECURITY DEFINER function.
- M4 CG URL restricted to https://<site>.choirgenius.com. Fetch every account the admin can see.
- M5 Monday flag: the deployment setting TACTUS_MONDAY_IMPORT_ORGS. Boards are discovered by name pattern, then reviewed.
- M6 Email matches are auto-accepted (shown, reversible); name-only matches need the admin. CG wins for names/profile; emails are combined, Monday's latest first. Seasons default to 1 September, editable. Events without times are imported as all-day.

## Reports / notify (#62-#69)
- R1 Accept the splits: #138 (S), #139 (M), #140 (M), #137 (M).
- R2 The Cantori preset "Late" = category partial, credit 0.5, flag_in_debrief on. All drafts (#34, #38c, #41, #56c, #62) must agree.
- R3 An expected person with no mark at a past event counts as absent, flagged "unmarked". #38c's AttendanceScore must agree with #62.
- R4 The at-risk threshold and "count projected" live on the ladder; schedules may override. RSVP partial projects credit 0.5. Marked vs. AWOL: an RSVP "no" recorded before the event started counts as marked (imported RSVPs always count).
- R5 Report emails contain no member email addresses (names link to the app).
- R6 Pipeline: Python's definitions (returners = sitting out the current production, back for the next; auditionees = accepted for the current season). A `pipeline_section` table. No Phase 0 group-editing API: presets are installed by command and edited in Phase 1.
- R7 Templates: Liquid -> Markdown via markdown-it with raw HTML off. Code-owned strings are ICU messages (intl-messageformat) behind a `t` filter.
- R8 Preferences, one-click unsubscribe, and open tracking are deferred to #88, GATED: they must ship before any org goes live (state that in #58's go-live criteria or a check).
- R9 Reply-To = the position holders' addresses, capped at 5. Extend #37's grammar with `subject` / `subject_previous` production refs and a `subject` season (welcome emails). Drop the staff CC copies (recipients recorded in-app). Leave suppression checks the day the rule fires, and leave-marked events are removed from the person's list.

## Follow-ups (round 2)
- F1 Role matrix APPROVED as drafted in #118 (attendance:S covers attendance notes AND leave reasons; only org_admin has people:S).
- F2 `person_group.expression` is class `directory` (operator's choice).
- F3 Reject InGroup(expression group) with During(range), and reject relative refs inside a group re-evaluated per production in Performed.
- F4 Permission scopes on expression groups are checked LIVE (fail closed), never from materialized membership.
- F5 Deterministic seeding: create operations return their ids; `org.create` takes an optional id (so ORG_A/ORG_B still work); consumers (#22, #39) use the returned SeededOrg.
- F6 #42 also neutralizes the ADR-024/ADR-020/current-stack wording so the repo doesn't name Cantori as the calibration source.
- F7 The outbox viewer shows the text part plus the escaped HTML source (no sandboxed endpoint). #136 is blocked by #135.

## Consistency calls 
- K1 #28 owns the problem types `forbidden`, `command-rejected`, and `time-travel-read-only`; others reuse them.
- K2 The test sign-in helper is #71's `sessionCookieFor()`; #22 and the others use that name.
- K3 Permission checks and role-assignment activity always use the wall clock (ctx.wallClock), never the pretend instant.
- K4 Domain event names are dotted lower case (`roster_entry.state_changed`) everywhere, including #60/#61.
- K5 `MailOrigin` is defined ONCE, in #66 (@tactus/mail); #60 extends it as `CapturedMailOrigin` if needed.
- K6 `recordedAsOf()` is defined ONCE, in #34 (with the X1 import exemption); #59's `timeTravelFilter()` wraps it. One signature.
- K7 `planReportRun()` comes from #139; #61 depends on it. `planReminderRun()` returns `{ planned, suppressed }`.
- K8 `onApprovedLeave()` (leave task) must respect when the leave was approved (approval recorded at or before the as-of instant), so replays are faithful.
- K9 #32 provides `productionFirstEvents()` alongside the span/anchor builders.
- K10 ADR-031 metering and the one-year notification purge are out of Phase 0 scope; note them in the relevant Out-of-scope sections.
- K11 New invariant numbers: don't pick final numbers. Specs write `invariant NEW-<issue>-<n>`; the implementing PR assigns the next free number in domain-model.md and updates the spec's references.

## Round 3 (final consistency)
- K12 `rsvp.source` uses the SAME vocabulary as domain-event sources: self | admin | import | automation (not 'member').
- K13 AST JSON keys are camelCase: `subject`, `subjectPrevious`. `upcoming` = events whose start is after the evaluation instant.
- K14 S4's lint side: the `tactus/no-raw-http` rule gets an allowlist of operator-configured infrastructure SDK modules. #20 makes that eslint.config.js + rule-doc change, flagged in the PR for operator review (CODEOWNERS).
- K15 New infra task #155 ("SES via OpenTofu: domain identity, DKIM/SPF/DMARC on the mail subdomain, per-org tenants and configuration sets, event destinations"), blocked by #77, #43. #66's real-sending CLI and staging/prod mail depend on it (but #66's code does not).
- K16 Preview sign-in: a preview-only "dev mail" transport stores platform mail in a preview-only table shown at /dev/mail. It's enabled only when TACTUS_ENV=preview, and the app refuses to start in that mode if the DB holds any non-synthetic or live org. Owned by #46 (or a split of it if #46 would exceed M).
- K17 #62's HTTP routes move out of #62 into #137 (or another API-bearing task), so the #62 engine (and #38c, which composes `policyFacts()`) isn't blocked by #144 / #118 / #71.
- K18 Import capabilities: add explicit `import` rows to #118' command→capability table, mapped to admin:read / admin:write.
- K19 The worker DB role is `tactus_worker` (#156 confirms it).
