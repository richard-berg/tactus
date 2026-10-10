# Cantori's current stack (inventory, 2026-10-10)

Credentials for ChoirGenius, Monday, and Gaggle live in Azure Key Vault `cantorivault` (secrets `choirgenius-user`, `choirgenius-password`, `monday-api-key`, `gaggle-api-key`). Both automation repos read them via `DefaultAzureCredential`.

## ChoirGenius (cantori.choirgenius.com, Drupal 7 "G4")
Modules in use or visible to admins:
- **People:** members, leadership, manage/organize people, registration tracks and email templates, add membership, custom account sets.
  - Roles: Member, Community, Assistant, Manager, Applicant, Admin, Coordinator.
  - Subgroups: Board, Committee 1, Executives, Marketing, Staff.
  - Labels: Active, Alum, Guest, Moved, Pro Singer, Section Leader, Instrumentalist, Retired, Donor, Patron, Holiday Guest, Likely return.
- **Calendar:**
  - Event types: Board Dates, Concert, Gig, Meeting, Public Workshop, Rehearsal, Social Event.
  - Attendance settings: RSVP "Might"/"Virtual" options, partial attendance with a grace period, RSVP window, season start date.
  - Also: check-in, manage attendance (by event, by person), leaves of absence, program templates.
- **Comms:** email (inbox, all mail), mailing lists with bounce/suppression handling, bulletins, app (push) messages, email templates, email optimizer, notifications (login reminder, incomplete profile, attendance reminders, leave requests, forms to fill, pending assessments, registration purchases; digest vs. own email).
- **Music:** library with tags (Carol Book, CNY Composer, Commission, Gig, Holiday, Outdoor, Quasi, Recording, Religious, Secular, Zoom), classification, stock, set lists (one per concert, plus a "Rehearsal Recordings" set list), music learning (status vocabulary and assessment queues), places (riser charts).
- **Forms and documents.**
- **Store:** products, orders, invoices, coupons, credits; non-profit settings.
- **Public site:** pages, blocks, menu, theme, Google Tag integration.
- **Reports:** account contact, birthday, travel, attendance grid, attendance forecast grid, attendance, account balances, donations, orders/line items, revenue by product, transactions, badge report.
- **Import/export:** Account, Event, Membership, and Music importers; account export.
- **Integrations:** ChorusClass, SingUnited.

Scraping notes (from `../cantori-attendance/choirgenius.py`):
- Login is a form POST to `/user/login`.
- The member list comes from `/g4datatables_ajax_data_router` (`AccountAccessTable`).
- Attendance comes from CSV exports of `/report/attendance_grid_report` and `/report/attendance_grid_forecast_report`. Values are 1, 0.5 (partial), 0, or blank. Event-type IDs: rehearsal = 49, concert = 50. CG has flip-flopped between closed and half-open date ranges.

## Monday.com (workspace "Cantori")
- **Roster YYYY-YY** (one board per season), the system of record for membership:
  - Columns: Email, Voice Part (ordered, colored statuses Soprano 1 through Bass 2), one status column per concert cycle or one-off (Yes / Partial / Maybe / No), and flags for Chorus Emails, Social Emails, Section Leader, Section Coordinator.
  - Groups: current season, "did not rejoin", "possible extended roster".
- **Auditions:** voice part, email, bio, website, how they heard about us, inquiry date, audition date, result (Accepted / Waitlist / Rejected / Cancelled / Membership Offered…), notes. Grouped by season.
- **YYYY-YY Players** (hired instrumentalists): grouped per concert. Columns: contacted, instrument, availability status, fee, contract status, W9 status, music delivered, recommended by. Links to **Rolodex** (280 contacts by instrument category, with tier and last hired).
- **Venues Rolodex:** capacity, good for, weeknight rehearsal and weekend concert rates, contact info, last use.
- **Artistic Planning:** pieces per season with composer, concert, premiere, length, guests; linked to Commissions and Grants.
- **Out of ensemble scope** (stay in Monday): Grants (3-stage pipeline + legacy), Donations, Action Items, Fundraising Platforms, Ticketing vendors, Website/Marketing, Record Labels, Agencies & Staff, Concert Programs, Score Competition, Music Orders, Events (per-concert production tasks).

## Automation repos
- **`../cantori-attendance`** (Azure Functions, Python). Scheduled emails:
  - Nightly attendance report, with absence ordinals, AWOL vs. marked absences, and an escalation checklist from the Singer's Handbook. Retreats count 2x; a partial is free except at a retreat.
  - Same-day projected attendance.
  - Nightly ChoirGenius-vs-Monday consistency report.
  - Tuesday nags to members with unmarked rehearsals.
  - Twice-per-cycle "looking ahead" report, plus welcome emails for returners and joining auditionees.
- **`../MondaySync`** (Azure Durable Functions). On a Monday webhook or a 6-hourly timer, syncs the roster to Gaggle mailing lists (active, social, sectionleaders, sectioncoordinators, sopranos, altos, tenors, basses; staff addresses are always included). Formerly synced to AAD guest users and groups, which was abandoned because O365 delivered poorly to guest/Gmail addresses.

See product-requirements.md, section "Current-stack disposition", for what each becomes.
