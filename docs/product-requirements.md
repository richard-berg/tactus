# FOSS ensemble-management app — product requirements (v0, from interview 2026-10-10)

## Positioning
- "lichess to ChoirGenius's chess.com": one flagship hosted multi-tenant instance, free/donation-funded; self-host possible but secondary.
- License: AGPL-3.0 core; MIT/Apache SDKs, API clients, embeddable widgets.
- Operator: Richard, side project; formalize governance (nonprofit / fiscal sponsor) after adoption.
- Economics: free core with all features; fair-use quotas on storage/email; paid "patron" tiers only lift quotas (cost recovery).
- Beachhead: auditioned/semi-pro community choirs (20–150, concert-cycle based). The model should fit any performing-arts group of 15+ organized around performances and rehearsals (dance, band, theater). Avoid minors/guardians early.
- Timeline: evaluation imports of Cantori's data during 2026–27, with no live sync with CG, Monday, or Gaggle; big-bang cutover in Sept 2027 (see [technical-design.md](technical-design.md) ADR-024).

## Up-front architecture decisions
1. Production-centric spine: Org → Season → Production (states incl. *proposed*) → Events. Membership is mostly derived from per-production commitment.
2. Gig workflow is first-class: proposed Production + tentative events → availability poll → go/no-go → roster selection → per-date assignment → normal attendance.
3. Events and Tasks are separate entities; tasks/deadlines render on calendars.
4. Global person identity across orgs; org-scoped data with person-controlled sharing; unified in-app calendar. Multiple ICS feeds per org (e.g. events vs admin deadlines).
5. Audience expressions are a core primitive. They are boolean set algebra (AND / OR / NOT) over roles, sections, roster states, groups, positions, and hand-picked sets of people, and each term can be time-qualified. They drive mailing lists, permissions, surveys, reminders, visibility, and policy bindings.
   - **There is no built-in "active" concept.** Orgs define their own vocabulary and criteria, starting from sane presets, for example:
     - "anyone on any event roster in the 26-27 season"
     - "anyone on the confirmed roster for the November cycle"
     - "any soprano who has performed with us in the last 5 years"
     - "current board members"
   - **Manual includes and excludes need no special feature:** they're just OR / AND NOT with a hand-picked set.
   - **Every sent message archives a snapshot of its resolved audience.**
   - **A "why is X in or out?" explanation is nice-to-have.**
6. Permissions: built-in roles in v1; the model is ready for custom capability roles scoped by audience expressions.
7. The app is the mail system: native list addresses, inbound replies, threading, archives (replaces Gaggle). Deliverability is critical.
8. Audit trail on all data changes.
9. Sensitive PII (medical, emergency contact) is native, with per-field visibility. Passport and ID numbers are collected per tour and automatically purged. *Revised 2026-10-10: no field-level encryption, only what GDPR requires; security effort goes to protecting the app server. See [technical-design.md](technical-design.md) ADR-017 and ADR-021.*
10. Per-tenant metering/quotas from day 1.
11. Full export at any time; first-class importers (ChoirGenius, Monday, CSV/Sheets, competitors where feasible).
12. Native iOS/Android apps from day 1, alongside web.
13. **Roster State is first-class**, separate from three other kinds of state:
    - **RSVP:** a member's intent.
    - **Attendance:** what actually happened.
    - **Form responses:** member intent that isn't tied to an event.

    Roster State records a person's standing on a production. **Admins control it.**
    - Other workflows can feed it, through one-click accept or tenant-configured automation: RSVPs, attendance, forms, auditions and feedback, dues and payment. None of them owns it.
    - Per-event overrides allow per-date casting.
    - Orgs name their own states, and each maps to a fixed system category: candidate / on roster / off roster.

## Domain model decisions (interview, 2026-10-10)
- **Ensembles:** an org can have several (main choir, chamber group, quartets), each with its own sections and productions. The data model supports this now; v1's UI assumes one ensemble.
- **Seasons** are first-class: named date ranges whose boundaries the org sets. Productions belong to a season.
- **Events** belong to a production or stand alone (socials, board meetings). Standalone events invite people by audience expression; they have no Roster State.
- **Roster State** is kept per person per production, with per-event overrides (per-date casting).
- **Sections:** each person has an org-wide default section, time-ranged and per ensemble, which can be overridden per production.
- **Taxonomy:** three concepts replace ChoirGenius's overlapping Role / Subgroup / Label:
  - **Permission roles:** capabilities.
  - **Groups:** org-defined, with time-ranged membership and an optional list address.
  - **Positions:** offices held over time by one or more people, with an email alias that follows whoever holds the office.
- **What audience expressions can filter on (v1):**
  - sections, groups, positions, permission roles, hand-picked sets
  - Roster State
  - RSVP state (per event or production)
  - attendance (per event, counts, thresholds)
  - forms (assigned / responded)
  - audition stage
  - custom field values
  - history counts (e.g., "performed in ≥ N productions")
  - dues/ledger status, once the ledger ships (v1.x)
- **Time qualifiers:**
  - Absolute dates and ranges.
  - **Relative references that roll forward** (current season, next production, last N years).
  - **Default:** an attribute is evaluated at the time of the fact being referenced ("sopranos who performed in the last 5 years" means a soprano *at that performance*). An expression can override this to "now".
- **Org membership is minimal.** Being in an org's people database is the only built-in link. Login access, directory listing, dues, attendance tracking, and other policies are each tied to an org-defined audience (as HarmonySite's "used for" flags do). There is no built-in member / alum / guest status.
- **Production lifecycle is fixed:** proposed → polling → confirmed → completed, or cancelled. Workflows depend on these states.
  - A production can **skip states** or **start at confirmed** (e.g., a self-produced concert never goes through a poll).
- **Roster State categories:** each org-named state maps to one of three fixed system categories: **candidate / on roster / off roster**.
- **RSVP values are fixed:** Yes / No / Maybe, plus Partial and Virtual, which the org can turn on.
- **Attendance values are org-defined.** Each value carries a credit fraction (e.g., Present 1, Partial 0.5, Absent 0, Excused excluded from the count), and each event has a weight on top of that.
- **Event types are org-defined** (Rehearsal, Concert, Gig, Board, Social…). Each type sets whether attendance is tracked, a default weight, and a default invitation mode.
- **Groups and saved audiences are one concept.** A Group is either hand-picked (time-ranged membership) or defined by an expression, and either kind can have a list address.
  - Groups defined by expressions may reference other groups, but references must not form a cycle.
- **Built-in permission roles (v1):** org admin, member, section leader (attendance and contact for their section), production manager (one production's roster, events, and comms), librarian, membership/auditions coordinator. A treasurer role arrives with the ledger (v1.x). Each role assignment is scoped by an audience: a reference to a Group, hand-picked or expression-defined, or the whole org (interview, 2026-11-01; see [domain-model.md](domain-model.md) §5 for the role matrix).
- **Invitation modes** are calendar-only, invited to RSVP, must attend, and may apply. The event type sets the default, a production can override it, and an individual event can override that.
- **How RSVPs, applications, and form answers affect Roster State:**
  - **By default they produce suggestions,** which an admin accepts in one click, individually or in bulk.
  - **Orgs can opt in to automation rules** (e.g., "Yes on the whole cycle → on roster").
- **Gig availability poll:** there is no separate poll object. A poll is just RSVPs on the tentative events of a production in polling state, using the same RSVP UI and people × dates matrix.
- **Go/no-go is a manual decision,** supported by a coverage dashboard: yes/maybe counts per section against minimums the org sets.
- **Shared profile:**
  - **Shared core fields:** name, pronouns, photo, email, phone, address, birthday, bio. The person chooses per org which of them to share. Orgs add their own fields.
  - **Each org keeps its own copy** of the shared fields it was given.
    - The person's edits sync to that copy while the account is linked.
    - **Deleting the account does not remove that copy** from the org's records (see open gap 5).
  - *Proposed detail:* an admin's edit to a shared field changes only the org's copy.
- **Leaves of absence:**
  - Approval is required by default; the org can turn that off.
  - An approved leave automatically marks covered events with an excused attendance value.
  - It suppresses reminders and nags for the covered dates.
  - It lets an admin move the person's Roster State to off roster for covered productions.
- **Tasks are one concept:** "someone must do X by a date", optionally linked to a form, document, or payment. This covers form assignments, onboarding to-dos, and admin deadlines. A task can be assigned to:
  - a person
  - an audience, where each member must complete it
  - an audience, where any one member can complete it
  - a position (follows whoever holds the office)
- **Music library:** Work → Edition (arrangement, publisher, voicing) → physical copies, which are kept in the asset register. Files attach to the Edition. Production set lists are built from planned pieces, which reference a Work and, once one is chosen, an Edition (ADR-027).
- **Learning tracks and part files** are tagged by part or section. Members see their own part first but can open all of them.

## Differentiators
- **Purpose-built views per task, not one generic list view.** The incumbents' core UX failure is forcing every feature through the same table/listview (ChoirGenius's Drupal DataTables, HarmonySite's generic admin tables). Each core job gets a view shaped for it:
  - directory → a large face-card grid (also powers face-name games)
  - RSVP → calendar/cycle view with clear yes/no/partial toggles and whole-cycle actions
  - check-in → a big tappable roster/kiosk
  - attendance recording → section-grouped roster, "all present except…"
  - availability poll → people × dates matrix
  - risers → spatial editor
  - music → per-song page with player
  - reports → narrative dashboards with policy context

  Spreadsheet-style grids (Monday-like) are reserved for admin bulk editing, where tables *are* the right tool.
- Modern, fast, Monday-grade admin UX (inline-editable grids, bulk ops).
- App-native rich reporting with embedded policy context (rehearsal debrief, pre-rehearsal dashboard, next-production pipeline) plus digests.
- **Attendance policy.** Offer simple weighted thresholds and advanced composable conditions. Support effective dates, historical reports, read-only simulations, impact previews and optional adoption by existing productions. Provide assigned tasks, drafts and opt-in automation. Default to one action per person, step and period. Put recurrence deep in advanced settings. See the [approved rules and Cantori guidance](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities).
- **Human decisions.** An attendance warning can require one additional confirmation click. Permit authorized overrides, audit them and notify configured leaders. Never automatically change a roster or require justification for proceeding.
- RSVP UX: multi-select "yes" across a whole cycle, one-click withdraw from a cycle, season-scale commitment asks (e.g. "audition accepted — commit to the season?").
- Workflows and automation: configurable reminder rules, templated lifecycle emails (welcome, returner, onboarding).
- Member UX: photo-rich directory, bios and fun facts, face-name games, seating-neighbor intros, subtle opt-in birthdays. No chat; link out to WhatsApp/Slack.
- Direct capture/upload of rehearsal recordings.
- Native rendering of policy docs and handbooks (no PDF download); rich embeds for YouTube and Google Docs.

## Scope

Start approved work as soon as its technical dependencies allow, including across milestones. See [delivery sequence](delivery-sequence.md). Early completion leaves all release, security and operator gates intact.

**In:** roster/profiles; custom fields, including fields that point to another person ("Buddies", mentors for new members, ships as a preset on these rather than as a dedicated feature); configurable ordered, colored sections; auditions pipeline + onboarding (external scheduling); productions/events/RSVP/attendance; kiosk/QR self check-in; leave-of-absence requests with approval; tasks/deadlines; mail system; bulletins/announcements; surveys (native, plus external form-builder integration); forms and document signing (waivers, handbook ack, photo release); full music library (PDFs, learning tracks, recordings, setlists, physical copies, in-app viewer/player); production ops (contractors: fees/contracts/W9; venues; repertoire/artistic planning); badge/name-tag printing; rehearsal programs/run-sheets with templates and song links; generic physical-asset registers (music copies, uniforms/costumes, equipment) with loans; comments on any record with @mentions and a central notification inbox; suggestion box; embeddable website widgets; public API, webhooks, Zapier.

**Later:** riser/seating charts; dues ledger without a payment processor (manual mark-paid for Venmo/Zelle/cheque), v1.x; music-learning assessments; SMS; umbrella orgs; ChorusClass/SingUnited-style integrations; payments (prefer free rails such as Venmo/Zelle; fee-taking processors maybe v2/v3); production ops v2 (commissions, production checklists, cost roll-up, call sheets, stage plots, tours, union rules, accompanist bookings, auto-hire, contractor logins and in-browser contract signing; see [technical-design.md](technical-design.md) ADR-027).

**Out:** public website CMS; member volunteer sign-ups; grants/donors/board action items/marketing; canned birthday/travel reports (replaced by surveys + profile features); chat; newsletters (lists + bulletins cover it); barbershop pack (for now).

## Current-stack disposition
- Attendance report → live rehearsal debrief + digest.
- Projected report → pre-rehearsal dashboard.
- Consistency report → cut (single system of record); commitment-vs-RSVP checks become in-app validation.
- Nags → reminder rules.
- Looking-ahead report → next-production pipeline view.
- Welcome emails → lifecycle templates.
- Retreat 2x weighting → per-event weights.
- Section colors/sort → configurable sections.
- Always-CC addresses → standing list subscribers.
- List flags → audience expressions + opt-in lists.

## Risk policies
- Copyrighted scores/tracks are visible to org members only, with no public links; DMCA process + registered agent; ToS puts licensing responsibility on the org.

## Design gaps (all resolved in the technical design)
1. **Ops burden vs. ambitions.** A solo-run free host + inbound mail system + native apps on day 1 + field-level-encrypted sensitive PII are each heavy commitments. Deliverability, app-store review, and key management are the riskiest. Something must be cut or staged against the Sept 2027 deadline.
   *Resolved:* delivery is staged ("Delivery staging" in [technical-design.md](technical-design.md), and ADR-024). Field-level encryption was dropped (ADR-017).
2. **Email deliverability is existential.** The AAD/O365 approach already failed on deliverability to guest/Gmail addresses. Multi-tenant sending needs SPF/DKIM/DMARC per tenant or a shared domain, bounce/complaint handling, suppression lists, and isolation so one bad tenant can't hurt the others.
   *Resolved:* ADR-012, ADR-023, ADR-029.
3. **Abuse on a free multi-tenant host.** Spammers can abuse lists; pirates can abuse file storage. This needs an org signup gate/verification, rate limits, and quotas.
   *Resolved:* ADR-028 (rate limits), ADR-029 (gate and enforcement), ADR-031 (quotas).
4. **Audience-expression semantics.** *Resolved:*
   - There is no built-in "active" concept.
   - Roster State is first-class.
   - Overrides are just OR / AND NOT with hand-picked sets.
   - Sent messages snapshot their audience.
   - Explanations are nice-to-have.
   - The time model is ADR-022. The operand catalog is in [domain-model.md](domain-model.md) §5. Performance comes from materialized audiences (ADR-007).
5. **Retention vs. deletion.** *Resolved 2026-10-10:*
   - **Within a tenant, keep everything** (alumni, waitlists, returners).
   - **Tenant-level purge** is the standard deletion path.
   - **Purging one person** inside an org is an admin action taken on a side-channel request. It is not a member-facing feature.
   - **Caveat:** the App Store requires in-app account deletion. So "delete my Tactus account" removes the global login and shared profile, while each org's own records about that person (including the org's copy of the shared profile fields) stay under the org's control (like an alumnus with no login) until the org purges them.
6. **Escalation cases.** *Resolved 2026-10-10:* tenant-controlled and customizable. The org defines:
   - the ladder steps
   - who can see cases (via audience expressions)
   - whether and how the singer is notified (tenant-authored templates)
   - how long cases are kept
7. **Bus factor and trust.** Orgs may hesitate to depend on one volunteer's host. A credible exit (full export + documented self-host) is part of the pitch, not optional.
   *Resolved:* ADR-016 (self-host artifact), ADR-031 (public cost transparency), ADR-034 (a legal home before signup opens).
8. **Support burden.** Chorus Connection's moat is hand-holding support (100% positive in reviews). A solo operator can't replicate that. Self-serve onboarding, importers, in-app docs, and a community forum are required, and so is a UX self-explanatory enough that low-tech members and first-time admins rarely need help.
   *Resolved:* ADR-024 (importers), ADR-032 (usability for low-tech members), ADR-033 (self-serve support).
9. **Web parity.** Native apps are decided, but every member flow must also work on the web, because some members can't or won't install apps.
   *Resolved:* ADR-011. The web app is online-only (ADR-030).

## Competitive notes (detail in [competitor-landscape.md](research/competitor-landscape.md))
- HarmonySite is the breadth benchmark: flat $250/yr, nonprofit-owned since 2025, and it bundles a CMS, dues, SMS, store, and Xero. It grew via umbrella-association distribution (Barbershop Harmony Australia, Making Music UK), which is a go-to-market lesson for us.
- No credible FOSS incumbent (Choir Concierge has a public repo but no license; ChurchCRM is church-focused; syncope is brand new).
- No competitor has a public API, webhooks, or Zapier support, or publishes GDPR/accessibility commitments.
- The gig/availability → roster workflow is unclaimed.
- Chorus Connection validates the production ("Concerts") spine. Choir Concierge (solo dev, Laravel) proves inbound email lists and single-identity multi-tenancy are feasible.
- Choirmate sets the member bar for practice tools (loop, speed, piano, annotations).
- Price ceiling is low ($120–$1,100/yr). Easy migration + clearly better UX must carry the switch, not "free" alone.
