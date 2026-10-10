# Competitive landscape (researched 2026-10-10)

Sources: public marketing pages, help centers, app-store metadata, GitHub API, plus a read-only crawl of the Cantori ChoirGenius instance and Monday workspace. Review sites (G2, Capterra, Reddit) returned 403 errors, so **no independent complaint data was collected**.

## Snapshot

| | ChoirGenius (G4) | Chorus Connection | Choir Concierge | Choirmate |
|---|---|---|---|---|
| Scale claim | "500+ choirs" | none found | small (solo founder) | "100k+ singers", 4.8★ (584 ratings) |
| Pricing | Flat tiers $264 / $528 / $1,056 per yr (nonprofit); +50% for-profit; $500 onboarding | Per-user, from $300/yr; ~$1,800/yr at 300 users; setup fee | Free ≤5 users; $119 / $199 / $289 per yr; all features | Freemium (≤50 members free); $320 / $640 per yr group tiers; $4.99/mo per singer |
| Heritage | Barbershop (BHS world champ CEO) | Generalist; youth-choir strong | Barbershop (Australia) | Consumer/community; practice-first |
| Stack | Drupal 7 (!), per-tenant subdomain + DB, AWS | Server-rendered app, Stripe, Filestack | Laravel 9 + Inertia/React, stancl/tenancy, Mailgun + IMAP | Native mobile + web |
| Mobile | Native (2023), 4.2★ with n=15 | Native "Prelude" (2025/26), member-side only; admin web-only | PWA | Native-first |
| Open source | No | No | Public repo, **no license** (all rights reserved) | No |

## Feature matrix (Y = yes, P = partial, N = no/not found, ? = unknown)

| Feature | CG | CC | CCon | CM |
|---|---|---|---|---|
| Roster, custom fields, roles/labels | Y | Y | Y | P |
| Audition pipeline | P (registration tracks) | N | Y (audition songs + onboarding checklists) | N |
| Riser / seating charts | Y ("Places") | P ("coming soon") | Y | N |
| Concert-cycle / production spine | N (flat events) | **Y ("Concerts" tie roster, set lists, attendance, payments)** | N | P (set lists) |
| RSVP Yes/No/Maybe(+Virtual) | Y | Y (lockable, follow-up by bucket) | Y | Y |
| Attendance weights / partial credit | P (partial w/ grace minutes) | **Y (points, fractional)** | P | P |
| Leave requests / excused absences | Y (Team+) | Y | ? | Y (leave status) |
| QR / camera check-in | Y | Y (beta) | N | N |
| Availability polling / gig workflow | P (time-slot sign-ups) | N | N | P (section polls) |
| Music library + learning tracks | Y | Y | Y | Y |
| In-app player (loop / speed / offline) | P (offline) | Y | Y (mini-player, pitch pipe) | **Y (piano, annotations, smartwatch recording)** |
| Learning-status assessment | Y | N | Y | N |
| Native email lists w/ addresses | Y | **Y (per status/section/group/concert, archives, approved senders)** | **Y (broadcast, discussion "chat lists", forwarders; IMAP inbound)** | N (in-app chat) |
| Boolean audience composition | P (AND added recently) | P (overlapping taxonomies) | ? | N |
| Push notifications | Y | ? | P (PWA) | Y |
| SMS | N | N | N | N |
| Chat | N | N | P (email threads) | Y |
| Bulletin / feed | Y | Y | N | N |
| Forms / e-sign | Y | N | P (checklists) | N |
| Store / dues / donations / ticketing | Y (own Stripe, no platform fee) | Y (Stripe; ticketing 2.5% + $1) | P (fee tracking only) | N |
| Volunteers | Y (points) | P (Groups) | N | N |
| Public website CMS | Y | N | N | N |
| Embeddable widgets | ? | N | N | N |
| ICS calendar feed | Y | Y | Y | Y (Premium) |
| Multi-org single identity | P (linked accounts in app) | P (account chooser) | **Y (one login, unified dashboard)** | ? |
| Youth / guardian model | Y (Executive) | Y | N | N |
| Public API / webhooks / Zapier | N | N | N | N |
| Data export | P (imex, CSV) | P (CSV; 15-day post-termination window) | P (Excel lib, unmarketed) | ? |
| GDPR / DPA / accessibility statement | N / N | N / N | ? | ? |

## Adjacent products (orchestra / theater) — and the "ensemble" name

### Ensemble Manager (ensemblemanager.com)
- **What:** SaaS for **orchestras** that hire per-service musicians. It was founded by Tony Edwards, an Austin Symphony musician. Their main page shows "Austin Symphony"; no other client names are visible (testimonials load from their API).
- **Pricing (à la carte, per month):** Basic $150; Payroll add-on $50; Stage Plots add-on $35; Audition add-on $50. Data import is "basic" self-serve, with paid custom import.
- **Features:**
  - **Basic:** seasons → concerts (with schedules, repertoire, and per-concert rosters with templates); musician portal; contact management; practice-part downloads; calendar sync; online contracts; custom email notifications (email + text, "hashtag" group targeting); export of all data.
  - **"Auto Hire":** automatically emails offers down a ranked list of musicians until someone accepts the gig. This is a gig-staffing workflow similar to our gig workflow, but it is hire-down-a-list rather than poll-the-membership.
  - **Payroll:** default pay rates per member; payroll auto-generated from the concert roster; extras (cartage, doubling, mileage, dues); attendance adjustments; Excel export. Partnership with ART Payroll (employer-of-record, union benefits).
  - **Stage plots:** scaled ensemble/stage plot designer, auto-generated from the concert roster, exported to PDF and visible to musicians and crew.
  - **Auditions:** listings, applications, audio/video submissions, live/virtual scheduling, panel evaluation.
  - **Also:** season budgets, todos, venues, a "Guru" support-login feature.
- **Privacy claims:** collects name, cell, email, and optional address; "encrypted, no plaintext"; no analytics or cookie tracking; not for under-13s.
- **Stack:** Angular SPA (marketing + app in one bundle), PHP endpoints (`/api/admin/*.php`), Firebase. Web only; no native app found. Not open source.
- **Relevance:** Its per-concert roster + contracts + payroll model is a good reference for our "production ops / contractors" scope (Cantori's Players boards). "Auto Hire" and roster-derived stage plots are ideas worth stealing.

### Ensemble: Performing Arts OS (ensembleos.com, Ensemble Incorporated)
- **What:** A native iOS/Android app for **theater productions**, especially youth and regional musical theater. It serves directors, cast, crew, **parents**, and the audience. Use-case pages list theatres, orchestras, dance studios, and performing-arts orgs. iOS: 4.6★ (89 ratings), launched Nov 2023, v2.0.8 released Oct 2026 (active).
- **Features:**
  - Production-centric show pages (current, past, and upcoming).
  - Push-notification announcements.
  - Moderated cast posts (admin-approved).
  - **"RoleCall"** rehearsal-call scheduling (who is called when).
  - Calendar.
  - Audience "Bravos" (fan encouragement).
  - Ticketing / ancillary revenue.
  - Roadmap: volunteers, donations.
- **Pricing:** free for members; org pricing via "Book a Demo" (undisclosed). Marketing site on Wix. Not open source.
- **Relevance:**
  - Validates the cross-discipline, production-centric thesis and a parent/family-heavy theater market (which we deferred).
  - Per-scene/role rehearsal calls ("RoleCall") are a theater-specific twist on per-date casting.

### Naming implication
"Ensemble" is crowded in this exact niche:
- **Ensemble Inc / ensembleos.com** has the app-store name "Ensemble" in performing arts.
- **ensemblemanager.com** is an orchestra SaaS.

Treat `ensemble` as a **working codename only**. Choose a distinct public name, and check USPTO plus app stores, before any launch branding.

## Voice of the customer (Capterra/GetApp + Reddit, read 2026-10-10)
Sources the user saved manually:
- Capterra page 2 of Chorus Connection reviews: 4.8★ (42); **most reviews are "vendor referred – incentive offered"**.
- GetApp Chorus Connection listing: value 4.6, features 4.4, ease of use 4.5.
- Three r/Choir threads: "Choir management platforms" (~5 months old), "A cappella admin overload!" (~1 year), "What's the most important features of choir management software?" (~1 year).

Most other products had **zero** reviews on review sites, so this market is too small for review sites to be a meaningful channel.

### What people actually use (the real competition is DIY)
- **Patchwork stacks:** WhatsApp/Slack/Discord + Google Drive/Dropbox + Google Sheets (names × dates with yes/no/late dropdowns) + Google Groups/groups.io + SignUpGenius (per-concert participation) + Google Forms (registration, polls) + a private Facebook group.
- **A solo admin "drowning in Google Sheets".** Every join/leave forces manual updates to the email list, music-loan returns, and the attendance list. → This is exactly our audience-expression + lifecycle-automation pitch.
- **Commercial names that came up:**
  - Chorus Connection (most mentions; choirs of 50–300).
  - ChoirGenius (praised for library + part-predominant tracks).
  - **HarmonySite** (≤$480/yr with all add-ons; fans call it the best value; includes website hosting; 4-month to 1-year rollouts).
  - **Planning Center** (church; praised for its playlist player with per-part tracks and **A-B section looping**).
  - **choirhub.app** (repeatedly plugged, possibly by its own staff).
  - Band (found clunky), TeamApp, ChurchTools, Presli (attendance; "support not answering").
  - Several **solo hobbyist builders**: a German PWA at <€1/user/yr, plus syncope. The space attracts hobbyists; quality and longevity are the differentiators.
- **Budgets are tiny:** a student choir had €0 software spend and could stretch to €100–150/yr "only if it significantly reduces workload". A church choir director found Excel adequate for the library.

### Validations of our decisions
- **Separate announcements from chatter.** People hate important info getting buried in WhatsApp. "WhatsApp communities" with announcement-only groups are a common workaround. → Supports native lists/bulletins + linking out for chat.
- **A web version is mandatory.** "99.99% chance at least one member can't use the app." Native apps alone would exclude people.
- **Adoption reality:** "at least one-third of members use it consistently." Our reminder rules + digests need to work for the other two-thirds.
- **Taking attendance is painful.** Late arrivals get missed; "a new alto in a blue sweater but I can't read their name tag"; name tags are written by hand each rehearsal. → Validates kiosk/QR check-in, badge printing, and the face-name directory.
- **Alumni reach.** Alumni span generations and platforms (older ones on Facebook, younger ones not), so email plus a persistent alumni database is wanted. → Global identity + retained alumni.
- **Library as a repertoire database.** Church choirs cycle through ~40 pieces/yr out of a 200+ library, need metadata (composer, key, voicing, theme by week), and reuse pieces years later. Chorus Connection reviewers ask for "choral library inventory and management". → Our full library + physical-copy tracking; add rich, sortable metadata.
- **Practice player expectations:** per-part tracks, part-predominant mixes, A-B looping, playlists per cycle.

### Complaints about Chorus Connection (the market leader)
- "You **can't email a group you don't belong to**." When a member quits or dies, they're still expected to pay dues and attend; "these modules are **not fully integrated**." → Direct support for derived membership and lifecycle cascades.
- Learning curve; the admin UI is confusing at first; "not all very self-explanatory"; "more entries could be linked". → Our UX differentiator.
- Support gets swamped at season start; issues take a long time to resolve.
- Specific missing features: donor/patron database (×3), volunteer sign-ups, newcomer registration form, video uploads, library inventory, sort attendance by first name, clunky parent/child accounts, weak ticketing, virtual-choir assembly.

### Hard truth: support is the incumbent's moat
On GetApp, **100%** of reviewers who mention Chorus Connection's support are positive: proactive check-ins, phone walkthroughs, building requested features. A solo FOSS operator can't match that by hand. We need:
- Self-serve onboarding (importers, guided setup, sample data).
- In-app docs.
- A community forum.
- A product so self-explanatory that support is rarely needed.

### Demand signals for things we scoped OUT or LATER
Donor/patron management (multiple requests), volunteer sign-ups, dues payment, mass texts, and ticket sales ("something my choir was really wanting"). European users need real association accounting (fiscal years, reimbursements). Keep these out, but **make the API/webhooks good enough that integrations can fill the gap** (e.g. Arts People, donor CRMs, SignUpGenius-style tools).

## Takeaways for us
1. **No credible FOSS incumbent.** The closest projects are ChurchCRM (MIT, mature, church-focused) and syncope (Apache-2.0, Django, created 2025, 0★). The lichess slot is open.
2. **Nobody has an API, webhooks, or Zapier.** This is a cheap, durable differentiator and fits FOSS ethos.
3. **Nobody has a gig/availability → roster workflow.** Your #1 differentiator is genuinely unclaimed.
4. **Chorus Connection already uses a production spine** ("Concerts"). That validates the model; we should do it better and more generally (proposed states, per-date casting).
5. **Choir Concierge already has inbound email lists and single-identity multi-tenancy.** Both are proven feasible by a solo dev, and its code is readable for reference (not reusable: no license).
6. **Practice tooling is where Choirmate wins consumers:** loop, speed, piano, annotations. That's table stakes for member love even if admins buy for other reasons.
7. **Nobody publishes GDPR, DPA, or accessibility commitments.** That's a cheap credibility win.
8. **Pricing ceiling is low:** $120–$1,100/yr. The FOSS "free" pitch saves orgs only modestly, so switching must also be *easier* (importers) and *better* (UX).
9. **Choirmate frames attendance as grant-reporting evidence.** That's worth a canned export.
