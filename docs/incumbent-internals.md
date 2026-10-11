# Incumbent internals: ChoirGenius & Chorus Connection (hands-on, 2026-10-10)

Method:
- **ChoirGenius:** read-only GETs as Cantori's admin (live, paying tenant).
- **Chorus Connection:** read-only browsing in four orgs the user belongs to: Cantori (admin; a dormant ~2018–22 trial), plus member access to Choral Chameleon, Young New Yorkers' Chorus, and NY Choral Consortium.
- No member data is recorded here, only structure and UX observations.

---

## 1. Multi-tenancy designs (instructive for our global-identity decision)

| | ChoirGenius | Chorus Connection | (HarmonySite, for reference) |
|---|---|---|---|
| Tenant addressing | **Subdomain per org** (`cantori.choirgenius.com`) | **Path slug** (`app.chorusconnection.com/cantori/...`) | Own domain per org |
| Data isolation | Separate Drupal site/DB per org ("private database" is a marketing point) | Shared app; per-org records | Separate site; optional shared parent-body DB |
| Login | **Per-tenant accounts**; the mobile app can link several accounts | **Global login** → "Choruses" chooser page → per-org app | Per-site; app supports multi-site login |
| Profile | Per tenant | **Per org**: one org shows the user's photo while another's dashboard asks "Upload profile pic". Duplicated profile data across orgs | Per site; opt-in "searchable in wider HarmonySite DB" |
| Email domains | Org's own / CG sending | **Per-org mail subdomain** (`list@cantori.chorusconnection.com`) | Org's own domain or HS lists domain |
| Churned tenant | n/a | **Dormant trial still holds hundreds of archived member records and list archives years later**; nothing appears to be purged | n/a |

**Lessons for us:**
1. Global identity + org-scoped membership is the right call. Chorus Connection's chooser proves people really do belong to 3–4 choirs. Its *per-org* profiles cause duplicate photo/contact entry, so we should share the profile core and let orgs add org-scoped fields.
2. **Per-org mail subdomains** (`*.ourapp.org`) are a clean pattern for list addresses, with bring-your-own-domain later.
3. **Define tenant offboarding and retention**: export, then a scheduled purge, with a reactivation grace window. Chorus Connection's indefinite retention of churned data is a privacy liability we shouldn't copy.
4. Path slug vs. subdomain: a path slug is simpler (one origin, one cookie, one app build). It works with a native app and cross-org calendar views; subdomains complicate both.

## 2. Chorus Connection internals

### Information architecture
- **Member nav:** Home · Members · Calendar · Music · Files · Bulletin Board · My Account.
- **Admin ("Manage") menu:** Members, Calendar, Music, Files, Bulletin Board, Groups, Attendance, Riser Charts, Payments, Tickets, Dashboard, **Concerts**, Sections, **Statuses**, Custom Fields, Permissions, Billing. The navigation is task-light: a flat list of modules.

### Data model, as seen from admin
- **Three audience taxonomies, each auto-backed by a mailing list:**
  - **Statuses**, each flagged active or **archival**. Archival members keep their history but presumably don't count toward per-user billing. Examples: Active, Alum, Alum-moved, Guest, Ringer, Waitlist.
  - **Sections** (one per member).
  - **Groups** (many per member).
  - **Concerts** (rosters).

  Every one gets an address like `sopranos@org.chorusconnection.com` plus per-list **Approved Senders**. "Communications" shows *Lists I Can Email* vs *My Lists*, with an **archive per list**.
  - Weakness: there's no way to compose taxonomies (no "sopranos AND active"); you create a Group instead. This is the same gap that drove the Gaggle sync.
- **Concerts are the spine:** Details / Roster / Approved Senders. Events link to a Concert; attendance is tracked *per Concert* (active/inactive); riser charts are built from a Concert roster; music is grouped by Concert, with playlists.
  - Long-lived seasons are modeled as pseudo-concerts ("2018-19"), and so are one-offs ("Recording Sessions"). That shows the need for both *season-scale* and *production-scale* commitments, which we've already decided on.
- **Event form:** name, location, info, all-day, start/end, time zone, repeat, **"Add a call time?"** (call time renders as its own calendar line), **Concert link**, **Track attendance?**, **Restrict access?** Short and approachable.
- **Custom fields:** label, internal name, category (e.g. "Office Use", "Membership Info"), type (immutable after creation), help text, and **per-field permissions** (whether members can view or edit their own value). Limited to 100 fields.
- **Permissions matrix:** permission levels × 10 modules × {–, View, Manage}. Simple and legible. Sample levels: Admin, Chorus Member, Librarian, Section Leader, "Member Photos". Our built-in roles v1 should render as the same kind of matrix.
- **Files:** folders; columns for size, **views**, upload date, and **Permitted Lists** (visibility by list). The member view shows a **"Viewed?"** column.
- **Billing (exact, as of 2026-10):**

  | Price/mo | Users | Storage | Setup fee |
  |---|---|---|---|
  | $30 | 25 | 20 GB | $50 |
  | $48 | 50 | 50 GB | $75 |
  | $72 | 75 | 100 GB | $100 |
  | $96 | 100 | 200 GB | $150 |
  | $120 | 125 | 300 GB | $200 |
  | $150 | 150 | 400 GB | $250 |
  | $180 | 200 | 600 GB | $300 |
  | $210 | 250 | 750 GB | $350 |
  | $240 | 300 | 1 TB | $400 |

  Larger plans are available; annual billing saves 17%. A 100-singer choir pays ~$1,150/yr plus $150 setup.

### UX observations
- **Good:**
  - Clean, modern-ish Bootstrap look.
  - Approachable short forms.
  - The home dashboard has an admin-authored rich-text "Information & Resources" block, upcoming events, recent emails, and a **To-Do list** (e.g. "Upload profile pic").
  - Calendar "Subscribe" (ICS); each event shows "visible on your subscribed calendars (change)".
  - Bulletin board with per-member email frequency ("every post (change)").
- **Riser chart editor (best-in-class):**
  - Staggered rows, section color legend, member **heights** shown, conductor marker, add/remove row, rotate, **picture mode**, export/print.
  - A completeness check: "All singers on the concert roster have been placed".
- **Gaps seen in a live org (Choral Chameleon):**
  - Events have **no RSVP**; the home page tells members to report absences through an external "Rehearsal Call" form.
  - The org's own handbook, calendar and "one sheet" are external links.
  - → Even paying customers bolt on Google Forms/Sheets for attendance intent. That validates our RSVP and leave-request UX as a differentiator.
- **Rough edges:** an "Unexpected error" on Members → New in the trial tenant; an invalid-link dialog on attendance settings; trial upsell banners on every page; music admin hidden behind the paywall.

## 3. ChoirGenius internals (beyond the earlier nav crawl)

### Powerful primitives hidden behind dated UX
- **Per-event invitations with typed invitation modes:** each invited set gets one of **Add to calendar / Invited to RSVP / Must attend / May apply**.
  - Response states: Will / Won't / Might / Virtual attend · **Leave requested/accepted/denied** · **Applied / application accepted/declined**. Attendance: Unknown / Present / Partial / Absent.
  - → **"May apply" + accept/decline is a proto gig-roster-selection workflow.** Our gig workflow generalizes this (poll → go/no-go → select → assign dates).
  - The RSVP summary by voice part shows Invited / Will / Won't / Might / Virtual / No response / **Response %**.
- **Email "send to" can target an *event attendance slice*:** everyone invited, invited to RSVP, must attend, will attend, **not responded yet**, no status, **marked present**, **marked absent**. It can also target a *form-assignee slice* ("assigned but not responded").
  - → **Dynamic audiences over RSVP and form state.** This is exactly what Cantori's nags do in Python. Copy it into our audience expressions: `invited(event) AND NOT responded(event)`.
- **Mailing lists have two types:**
  - **One-way** (replies go to the sender; tracking kept indefinitely).
  - **Chat list** (replies go to the list; tracking kept one month).

  Options: **"simple reply → sender, reply-all → list"**, subject prefix, "via [List]" sender name, mail template, bounce/suppression management. → Good reference semantics for our inbound mail system.
- **Custom account sets:** combine sets with **ALL (AND) / ANY (OR)**, one level only (this is the "AND added recently" that made Gaggle unnecessary).
- **Webforms:**
  - **Assigned to account sets**, with "when should they fill it out?" (optional / ASAP / by due date) and once or many times.
  - Can be **public** and **embeddable on other sites**; custom thank-you; submission notifications.
  - Tags: Intake / Permission / Poll / Waiver.
  - → Matches our forms + surveys + widgets scope.
- **Registration tracks** (onboarding funnel): leading form → membership products (with payment) → product groups → follow-up forms → completion emails. Membership approval policy.
- **Event program** (run-sheet): activities with category (Administrative / Break / Performance / Rehearsal / Warmup), duration, assignee, **linked song**, running total and estimated end time, reusable **program templates**. → This and HarmonySite's program templates make rehearsal agendas table stakes: **[v1 candidate]**.
- **Notifications center:** per topic, choose active, audience, check frequency, and delivery mode (**next digest** vs own email). Topics: login reminder, incomplete profile, attendance reminders, leave requests, forms to fill, pending assessments, registration purchases.
- **Account model:**
  - person *or company* accounts; family/child relationships
  - honorific, pronouns, nickname, formal name, **height**
  - medical (doctor, emergency contacts, notes) and private admin notes
  - **source** (how heard)
  - **contact preference** (any/email/phone/SMS/**do not contact**)
  - leadership title
  - per-role **required fields**
  - "prevent subgroups from seeing each other"
  - "OK to share address with members"
- **Music record:** unique ID, voicing, tags, solos, accompaniment, **range**, language, **starting key, mode**, duration, related people, **stock: copies, price/copy, purchase date, publisher, stock ID**, copyright holder/year, performances.
- **Set lists:** assigned to account sets, pinned, "enable music learning".
- **Places (risers):** people being placed, who may view; display as names or pictures; show a custom field (height); part colors and abbreviations.
- **In-app AI support agent** ("Miles Support Superstar (Trainee)"). Notable as a way to cut support load, which is our biggest solo-operator risk.

### UX anti-patterns (Drupal 7)
- **The root cause: every feature is shoehorned into the same generic Drupal list view.** The same DataTable chrome (search/filter funnel, Columns, Print, Export, Edit, Delete, checkbox column) wraps attendance, music, people, events, and orders, regardless of the task.
  - Member face cards become postage-stamp thumbnails in a list row.
  - The RSVP workflow becomes confusingly named and styled "Will/Won't/Change/RSVP" buttons inside list cells.
  - Recording attendance means inline-editing cells row by row.

  HarmonySite has the same disease (generic red-header admin tables for every one of its ~45 database tables). This is the single biggest UX lesson from both incumbents.
- Raw Drupal forms: "Text format: Unfiltered HTML / HTML / Email / Plain text" exposed to admins; a 250-country `<select>`; RRULE checkbox soup (days 1..31 and -1..-31).
- Audience pickers are flat dropdowns listing every Role/Subgroup/Label with counts. The event invitation picker offers only "All accounts" and voice parts.
- Inline **license upsells** inside forms ("Upgrade your license to create volunteer jobs").
- CSV exports formatted for Excel (title rows, CR line endings), and **date-range semantics that changed between closed and half-open intervals**. Unstable, undocumented, no API: our scraper had to work around both.
- Status vocabulary split across Role, Subgroup, and Label (three overlapping taxonomies, same problem as Chorus Connection).

## 3b. Visual pass (screenshots, desktop 1400px + phone 390px)
Screenshots are kept out of the repo because they contain member names; they live in the session workspace.

**ChoirGenius (Cantori, live):**
- **The theme is a decent responsive Bootstrap reskin of Drupal 7.** It looks cleaner than the form internals suggest and works on a phone (single column, readable). Clunkiness shows in the *workflows*, not the paint.
- **Leadership dashboard:** "Attendance approvals (20)" and "**Events ready for attendance taking (279)**". Attendance-taking backlog is the norm, which is evidence that recording attendance is too heavy. Cantori's nightly reports and nags exist to compensate.
- **Member "Events and attendance" page:** a table of future events with "Will attend · RSVP · Change" per row, plus a **multi-select "Mark selected as…" bulk RSVP**.
  - So bulk RSVP exists but is buried; changing intent per event opens a modal.
  - The member home shows the same "My Upcoming Events" widget twice, a sign of a fiddly dashboard builder.
- **Event view:** "Invited: Label: Active, Invited to RSVP · Subgroup: Staff, Invited to RSVP", with Your status and "Manage your status". It exposes internal set names to members.
- **Per-event attendance management:** a DataTable with columns Person · Attendance intent · **Invite Actions (Will/Won't override buttons)** · Actual (inline edit, "Unknown") · User note · Admin note, plus "Send group email", a column chooser, print, and export. Functional and dense; recording 60 people means 60 inline edits.
- **Music library:** a DataTable with ID, title/composer, tags, set lists, files/links counts (pdf/audio/video icons), **"Last performed: 7 years ago"** (a nice derived field), and **average learning % (red 0% badges)**.
- **Mail compose:** "**Unfortunately you don't have permission to send to any mailing lists!**" is shown to the admin account, so the permission model is confusing. A CKEditor with Font/Size/Styles encourages non-semantic, off-brand email.
- **A floating "Ask me" AI chat bubble overlaps table content on every page.**
- **Event edit:** a giant single page: Save/Cancel/Delete/Copy at the top, an "update or delete whole series" checkbox, a full CKEditor for internal notes, and the invitation section far below the fold.

**HarmonySite (demo):**
- **Branding first, task second.** Every page starts with a ~350px black/red public-site header and nav before any content; admins and members navigate through the public site's menus.
- **Members home:** a grid of large skeuomorphic tile buttons ("For New Members", "Ensembles", "Member Database", "Song Library", "Tags and Things"), each with a red **inline edit badge**. That's the "edit where you see it" model, visible everywhere. Next to it is a "My attendance/availability" mini-table.
- **Admin dashboard:** a 4-column table (Area · Public/Member pages · Admin pages · **Database tables**) that openly tells admins to edit raw tables when no page fits.
- **Attendance entry:**
  - A wizard: "Step 1: select event" (a dropdown of every past/future event) → "Before attendances can be entered, this event must be switched from availability-tracking to attendance-tracking [Enable Attendance Tracking]" → "Step 2: record attendance".
  - Step 2 is one dropdown per member, with an on-page tip: "type **TAB-p-TAB-p-TAB-a-TAB-p** … you should not have to use the mouse at all".
  - → The availability→attendance phase switch is explicit (good concept), but data entry is painful (bad UX).
- **Riser stack editor:** **true curved riser arcs** with slot dots; members are dragged from **per-section bins** (Lead / Alto 1 / Tenor 1 / Baritone / Bass 1, color-coded) onto the arc.
  - More physically realistic than Chorus Connection's straight staggered grid; the two together set the bar.
- **Song page:** a details card (ensembles, made available, status, category, public repertoire?, singing/presentation assessment required + status, arranger, composer, key written/sung, tune-up, first words) next to an embedded **jPlayer** with per-part tracks (Baritone, Bass, Lead, Tenor, "Tenor dominant", "Current interpretation"), loop and shuffle.
  - Notify-via-App and "Email song to members now" actions sit on the record.
- **Event form:** tabbed (General / Public / Members / Attendance-Availability / Admin / Past), a Production picker, and yellow inline help boxes ("Leave blank if event is all day").
- **Generic admin tables:** a red-header DataTable with first/last name + edit icon, and little else.
- **Phone (390px):** **not responsive**. The page renders wider than the viewport and is cropped; mobile users are pushed to the native app.
- **Correction to earlier research:** the footer links a **privacy policy**, a **data-protection policy**, and a **Freshdesk support knowledge base** (support.harmonysite.com). The earlier "no privacy page / no KB" finding was wrong.

## 4. Implications for our design (summary)
1. **Audience expressions must cover state, not just attributes:** RSVP/attendance/form-response state per event or production, composable with AND/OR/NOT, explainable ("why is X in/out?"), and usable for email, reminders, permissions, and visibility.
2. **Invitation modes per event × audience:** calendar-only / RSVP / must-attend / may-apply (→ select). A production-level default, overridable per event.
3. **List semantics:** one-way vs discussion, reply routing, approved senders, per-list archive, per-member digest frequency.
4. **Rehearsal program/run-sheet with templates and song links** → promote to v1.
5. **Riser charts:** Chorus Connection's editor is the bar (heights, picture mode, completeness check).
6. **Permissions UI as a module × capability matrix**, even for built-in roles.
7. **Short, task-oriented forms** (Chorus Connection) over exhaustive ones (ChoirGenius, HarmonySite). Hide advanced options progressively.
8. **Onboarding to-dos** on the member home (upload photo, complete profile, mark availability).
9. **Shared global profile across orgs** (avoid Chorus Connection's per-org duplication) + explicit tenant retention/purge policy.
10. **Assisted support** (docs + an AI help agent) to offset solo-operator support load. Don't let it obscure content, as ChoirGenius's bubble does.
11. **Make taking attendance nearly free**: self check-in (QR/kiosk), a one-tap roster with "everyone present except…", and defaults from RSVP intent. Both incumbents' screens (279-event backlog; TAB-p-TAB-p dropdowns) show this is where admin effort leaks.
12. **Phase switch per event/production** (availability → selection → attendance) as an explicit, visible state, as HarmonySite does, but automatic by date and reversible.
13. **Riser editor reference:** HarmonySite's curved arcs + section bins, plus Chorus Connection's heights, picture mode, and completeness check.
14. **Bulk RSVP front and center** (ChoirGenius hides it behind checkboxes + "Mark selected as…"); one-tap "whole cycle" actions.
