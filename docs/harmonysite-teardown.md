# HarmonySite teardown (demo.harmonysite.com, browsed 2026-10-10)

Source: the public demo (login `demo`/`demo`, webmaster access). We crawled ~300 pages read-only (GET only, no actions) and covered the admin dashboard, every record type's add/edit form, the reports, and member-side pages. See [competitor-landscape.md](competitor-landscape.md) for pricing and history.

**Verdict:** breathtaking breadth (~45 database tables, ~150 admin links) built over 20+ years by one barbershop singer. It's sprawling and ugly: generic table-admin screens for everything, and menus that mix the public site with the members' area. **Copy the ideas, not the UX.**

Scope tags: **[v1]** fits current in-scope items · **[later]** · **[bbs]** barbershop pack · **[out]** out of scope (noted for completeness) · **[new]** not yet in our requirements; decide.

---

## 1. People, membership, and audiences

- **Person vs. Membership vs. Participation (three layers).** [v1] This maps cleanly onto our global identity.
  - *Member* = the person: title, names, pronouns, gender, occupation, DOB, partner + partner DOB + anniversary, partner photo, children, emergency contact, **height** (for risers), contact info, address, social links. A "searchable in the wider HarmonySite database" opt-in is the cross-org discovery consent.
  - *Membership* = person × association, with:
    - **type/role:** member, auxiliary, sponsor, donor, visitor, supporter
    - **level:** full, provisional, prospective, honorary, life, associate
    - **status:** active, **leave of absence**, former, **deceased**
    - registration date, date left, date re-joined, effective registration date
    - founding/charter member flags
    - mailing-list preference
    - **"Buddies"** (assigned mentors for new members) [decided 2026-10-10: a preset built on person-reference custom fields + lifecycle templates, not a dedicated feature]
  - *Participation* = member × **ensemble** × **section**. One person can sing different parts in different ensembles (main chorus, quartet, junior choir). [v1 data model; multi-ensemble UI later]
- **Ensembles inside one org:** choir, quartet, quintet/octet, other, plus "website profile only". Each has a rehearsal day/time/venue/map, music director, membership manager, logo, sample recording, and blurb. [later; quartets are core for bbs]
- **Member groupings = saved audiences.** [v1] This is our audience-expression primitive, prior art included.
  - Criteria: association, type/role, level, status, section, ensemble, fees payable, payment frequency, membership expired?, date range, mailing-list preference, geography, gender, and custom fields, with an **"SQL override" / "PHP super-override"** escape hatch (don't copy that).
  - **"Used for" flags on the default grouping** decide who is assessed, who is tracked for attendance, who pays dues, who appears on the birthday calendar, who can hold positions, who gets a login, and who receives SMS. → Our org settings should bind policy scopes to audience expressions the same way.
  - Any grouping can be turned into a mailing list with one click.
  - **"Check a member": is X in grouping Y, and if not, *why not*?** → **Explainable audiences** is a must-copy for debugging lists and permissions (and it would have killed our consistency report).
- **Positions** (President, Treasurer, Librarian, Section Leader, "Singing Valentines Coordinator", …), each with a category, an **email alias that follows the current holder**, an access level, and its members. [v1] **Committees/teams** have private documents. [v1]
  - **The forwarders diagnostics page** shows each alias, where it should forward, the mismatches ("needs to forward to"), and errors ("two positions share the same email"). [v1: copy as a health check]
  - **Access Summary report** compares the admin areas each login *holds* against what its positions *require*, with "possibly not needed → remove" and "add missing" buttons. → **Least-privilege hygiene on leadership turnover.** [later; fits custom roles]
- **Privacy profiles:** reusable named profiles, e.g. the default "Reasonably open, birth years hidden". Every profile field gets a visibility level: everyone / members / self + admins / admins only. Members can have individual overrides. [v1] This is exactly our per-field visibility, and the named-preset idea is worth copying.
- **Member awards, honour roll, long service** (membership duration that accounts for leave and rejoin), **birthday & anniversary calendar**. [later; recognition fits the social layer. Longevity is cheap to derive from membership history.]
- **Members bulk update:** a grid to set membership status/level for many members at once. [v1; our Monday-style grids subsume this]
- **Print name badges** (member, **visitor**, and custom badges; designable). [v1, already in scope] **Members map** (geographic distribution). [later]
- **Guest book** (public visitors, with a "how did you hear about us" source). **Visit a rehearsal / Become a member** pages. [v1 as widgets + the auditions pipeline]
- Dated item to skip: COVID vaccine status fields. Lesson: the custom-field system must make it easy to *retire* fields.

## 2. Events, productions, availability, and attendance

- **Attendance record = member × event, with these columns:**
  - section sung at that event
  - **intended availability** (6 configurable options)
  - **response to availability request: waitlisted / not accepted**
  - **actual attendance** (3 configurable options)
  - visitor comments
  - timestamp

  → **This is a primitive version of our gig workflow:** poll availability → select / waitlist / reject → track attendance. Their scheduled task "*change event from availability-tracking to attendance-tracking*" is the phase switch. Our version should make the phases explicit on the Production. [v1]
- **Built-in scheduled tasks** (a paid add-on there; free for us):
  - Event availability reminders
  - Event availability summary email
  - **Members at Risk summary email** (our attendance-risk report)
  - Song reminders
  - Assessments-outstanding summary
  - Birthday reminders
  - Create invoices, invoice reminders

  [v1: these validate our reminder rules + digests]
- **Planned absences:** date range + reason; notifies a *position* (not a person). Shown on a calendar. [v1, matches leave-of-absence]
- **Events:**
  - production link, ensembles, type/category, access level, "also show on website", venue register, map, ticketing, committees involved
  - **"Roster / members on duty"**
  - **uniform items to wear/bring**, from the uniform register [later]
  - **program items + reusable program templates** (a run-sheet with durations; "save this program as a template") [new: rehearsal agendas / run-sheets fit our rehearsal-debrief and agenda ideas]
  - **event files/resources** (also surfaced on past-performances or minutes pages)
  - a **"notify via app/email" composer on every record**, with templated text, %R first-name merge, a choice of sending identity (person or position alias), and a "test to myself" option [v1 pattern]
- **Productions:** title, venue, ticketing, description, home-page promo, past-performances page, photo gallery, with events grouped under them. **Production roles** (cast roles). Thin compared to our production spine, but it confirms the concept. [v1]
- **Venues register.** [v1; already in production-ops scope]
- **Event bulk update/delete; upcoming events summary sheet** (printable). [v1 via grids]

## 3. Music

- **Song record (rich, barbershop-tuned):**
  - title + alternate title, ensembles
  - **collection/book + page number**, category, style (ballad, up-tempo, swing, novelty, gospel, patriotic)
  - **voicing** (SATB, Barbershop, Female Barbershop, SSAA, men's chorus, 7-part…)
  - **contestable barbershop?** flag
  - **key written in / key sung in / pitch blown**
  - **sheet-music revision**
  - arranger / composer / lyricist / copyright
  - **tune-up process**, **first words**, tempo, duration, introduction, **soloists**
  - **riser stack(s) used for this song**
  - status (learning now / active / retired), date made available

  [v1 core metadata; bbs-specific fields as a pack] Matches the Reddit ask for a repertoire database (key, voicing, reuse years later).
- **Learning page** (songs currently "learning now", with downloads) and a printable **music-folder cover page**. [v1]
- **Song file download tracking vs. "copies purchased"**, per file: "% of members downloaded". This is **copyright-compliance evidence** (40 copies purchased, 3 downloads). [v1: directly supports our DMCA/licensing stance]
- **Tags taught** (barbershop "tags", with date taught), integrated with **BarbershopTags.com**. [bbs]
- **Assessments** (music learning):
  - A member submits a recording (shareable straight from a phone voice-memo app) plus a self-assessment.
  - It's assessed on **singing** and/or **presentation/choreo**, for a given section.
  - Result types: passed / provisional / completed / assessed; score/mark; scoresheet upload; assessor.
  - **Per-assessor review queues**; an email to the member.

  [later, already listed]
- **Riser stacks:** multiple per ensemble, status (in progress/active), duplicate, **"retain all / remove inactive members"**, per-section colours, linked to songs; member **height** is captured for placement. [later, already listed]

## 4. Libraries (physical inventory), uniforms, and assets

- **Generic "Libraries" (registers):** Music Library, Uniforms Register, Equipment Register, Asset Register, or user-defined.
  - Each item: number/serial, photo, attachment, **related song**, source (purchased / hired from publisher / hired from library / hired from group), sourced from, date sourced, **date due back** (for rentals), **original / current / replacement value** (insurance), **bond/deposit**, usual loan period.
  - **Loans** (item → member, date loaned, due back) with a **loans report**.

  [v1 for music copies (already in scope as "physical-copy tracking"); generalizing to uniforms/equipment is nearly free once the register is generic → move uniforms from later to v1?] The hired-from-publisher due dates matter for rental scores.
- **Uniform items** are linked to events ("what to wear"). [later]

## 5. Communications

- **Mailing lists generated from groupings**, with the list address shown to members and a note that non-members' posts may be rejected. [v1]
- **Announcements/reminders** with an expiry date; notify via app and/or email. [v1 bulletins]
- **App push notifications; "message all members via SMS".** [push v1; SMS later]
- **Sent / draft emails archive.** [v1]
- **Newsletters** made of items, with an optional table of contents; current/archived. [new: probably out, since lists + bulletins cover it]
- **Bulletin board** posts with comments; **comments on any record**. [v1 bulletins; comments → decide]
- **Suggestion box**, with categories and a designated "suggestions processor" position. [new: cheap; good for board/member engagement]
- **Member polls/surveys ("Member Audits"):**
  - Question groups with question types (choices, numeric, **file upload**), required-ASAP flag, deadline, attachments/videos.
  - **Visibility of responses:** everyone sees all, or own only.
  - **Collated summary;** restricted to a grouping.

  [v1: our survey feature; copy the visibility and collation options]

## 6. Finance (mostly out of scope for us; noted as prior art)

- **Fee schedules per member** (amount, frequency: monthly / quarterly / biannual / per term / annual; expiry date; send invoices to). A **financial members report** with **"mark as paid via cheque / bank transfer / cash / Stripe"** + receipt email. **Days of grace before membership expiry.** → **This manual-reconciliation flow is exactly how Venmo/Zelle dues could work for us without a processor cut.** [new: strong candidate for a v1.x "dues ledger, no processor" feature]
- Invoices / ad-hoc invoices, donations with **targets**, **Gift Aid** (UK), checkout questions, discount codes, payment surcharge calculator, merchandise, ticket types/pricing, Stripe Connect, Xero. [out / later]
- Sponsors and sponsorship levels (public page). [out]

## 7. Platform, admin, and accessibility patterns

- **CSV export/import on every table**, in either a "re-importable" or "user-friendly" format; import does **upsert by `id`** (add or mass-update). [v1: strong data-portability story, and admin bulk edits without a UI]
- **Every dropdown is an admin-editable vocabulary** (~35 lists: sections, song styles, voicings, award types, ticket price levels…). [v1: configurable vocabularies per org]
- **"View as" access-level switcher:** an admin can preview the site as Public / Limited member / Regular member / Webmaster. [v1: copy; essential with per-field privacy]
- **Accessibility:** dark/light/system mode, **3-step font-size switcher**, "visually impaired settings". [v1: we committed to an accessibility statement; this is the floor]
- **Change logs / update logs / hit logs / member-login reports.** [v1: our audit trail]
- **Missing-files and large-files reports** (storage hygiene). [v1 ops; ties to quotas]
- **Scheduled-tasks catalog** with enable/schedule/test-run. [v1: our automation rules UI should allow test-runs/previews, like our preview_report.py]
- **Public website CMS** (pages, nav, banners, testimonials, photos, links, past programs, shortcodes, sitemap). [out; widgets only]

---

## Barbershop pack (if we want to support barbershop)
Barbershop is the heritage of HarmonySite, ChoirGenius, and Choir Concierge, which makes it the most contested segment. Minimum credible set:
1. **Quartets as first-class ensembles** inside a chorus org (members in multiple ensembles, different parts).
2. **TTBB/SSAA barbershop sections** (Tenor, Lead, Baritone, Bass) as a section preset.
3. **Song fields:** contestable flag, pitch blown, key sung in, tune-up process, first words, soloists.
4. **Tags taught** log (+ BarbershopTags.com link-out).
5. **Assessments** on singing *and* presentation/choreo, with recorded submissions and assessor queues.
6. **Riser stacks** per song, using member height; front-row flags.
7. **Uniforms/costumes register** + "what to wear" per event.
8. **Contests/conventions** (they keep a "Convention scope" vocabulary; details not visible in the demo).
9. **Parent-body / district / chapter** relationships (Barbershop Harmony Australia shares one DB): our umbrella-org item.
10. **Singing Valentines** (a February fundraising gig-booking workflow): fits our gig workflow plus a customer-request intake.

## UX anti-patterns to avoid
- Generic CRUD grids for every table ("Loading data from server… won't work in IE7"); admins think in tables, not tasks.
- ~150 admin links on one dashboard; no task-oriented navigation.
- Forms that render **every member as a checkbox** (positions, awards, events, "buddies").
- Public website and members' area tangled in one navigation.
- Configuration errors leaking into member-facing pages ("Planned Absences system is not yet set up correctly").
- Premium features shown as enabled-but-not-running.
- Raw SQL/PHP override fields in the admin UI.
