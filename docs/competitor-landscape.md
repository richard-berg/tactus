# Competitive landscape (researched 2026-10-10)

Sources: public marketing pages, help centers, WordPress REST APIs, app-store metadata, GitHub API, and a read-only crawl of the Cantori ChoirGenius instance and Monday workspace. Review-site and Reddit pages blocked the agents; the user saved some manually (see "Voice of the customer").

## Snapshot

| | ChoirGenius (G4) | Chorus Connection | HarmonySite | Choir Concierge | Choirmate |
|---|---|---|---|---|---|
| Scale claim | "500+ choirs" | none found | no count; 38% of sites are white-labeled "Making Music Platform" (UK, ~4,000 member groups) | small (solo founder) | "100k+ singers", 4.8★ (584 ratings) |
| Pricing | Flat tiers $264 / $528 / $1,056 per yr (nonprofit); +50% for-profit; $500 onboarding | Per-user tiers (seen in-app): $30/mo for 25 users up to $240/mo for 300 users (+$50–$400 setup); ~$1,150/yr at 100 users | **Flat $250/yr** ($160 quartet); add-ons bring it to ≈$470–500/yr fully loaded; free setup | Free ≤5 users; $119 / $199 / $289 per yr; all features | Freemium (≤50 members free); $320 / $640 per yr group tiers; $4.99/mo per singer |
| Heritage | Barbershop (BHS world champ CEO) | Generalist; youth-choir strong | Barbershop (Brisbane, 2001); Barbershop Harmony Australia's platform; also clubs, orchestras, bands | Barbershop (Australia) | Consumer/community; practice-first |
| Stack | Drupal 7 (!), per-tenant subdomain + DB, AWS | Server-rendered app, Stripe, Filestack | Custom PHP/MySQL, self-run dedicated servers | Laravel 9 + Inertia/React, stancl/tenancy, Mailgun + IMAP | Native mobile + web |
| Mobile | Native (2023), 4.2★ with n=15 | Native "Prelude" (2025/26), member-side only; admin web-only | Native (2023, third-party built), 4.5★ (32 ratings); member-side only; $40/yr add-on | PWA | Native-first |
| Owner | Groupanizer (commercial) | Commercial | **Nonprofit "Virtuous Community" since Aug 2025** | Solo dev | Commercial |
| Open source | No | No | No | Public repo, **no license** (all rights reserved) | No |

## Feature matrix (Y = yes, P = partial, N = no/not found, ? = unknown)

| Feature | CG | CC | HS | CCon | CM |
|---|---|---|---|---|---|
| Roster, custom fields, roles/labels | Y | Y | Y (photo, partner, birthday, clothing sizes, member map) | Y | P |
| Delegated "positions" with auto email aliases | P (roles) | P (permission levels) | **Y (President@, Librarian@, … auto-maintained)** | P | N |
| Audition pipeline | P (registration tracks) | N | ? | Y (audition songs + onboarding checklists) | N |
| Riser / seating charts | Y ("Places") | P ("coming soon") | Y (drag-drop, multiple saved "stacks", face/section views) | Y | N |
| Concert-cycle / production spine | N (flat events) | **Y ("Concerts" tie roster, set lists, attendance, payments)** | N (events + "ensembles") | N | P (set lists) |
| RSVP Yes/No/Maybe(+Virtual) | Y | Y (lockable, follow-up by bucket) | Y (availability) | Y | Y |
| Attendance weights / partial credit | P (partial w/ grace minutes) | **Y (points, fractional)** | ? | P | P |
| Leave requests / excused absences | Y (Team+) | Y | ? | ? | Y (leave status) |
| QR / camera check-in | Y | Y (beta) | Y (app-only) | N | N |
| Availability polling / gig workflow | P (per-event "May apply" → application accepted/declined; time slots) | N (live orgs use external absence forms) | P (availability + "waitlisted / not accepted") | N | P (section polls) |
| Music library + learning tracks | Y | Y | Y (+ choreography video, copyright metadata, download tracking, BarbershopTags.com) | Y | Y |
| Physical inventory (library copies, uniforms, equipment) | P (music stock) | N | **Y (custom "Libraries": music, uniforms, equipment)** | N | N |
| In-app player (loop / speed / offline) | P (offline) | Y | Y (speed, pan, loop, multi-track, shareable playlists) | Y (mini-player, pitch pipe) | **Y (piano, annotations, smartwatch recording)** |
| Learning-status assessment | Y | N | Y (with phone voice-memo submission) | Y | N |
| Native email lists w/ addresses | Y | **Y (per status/section/group/concert, archives, approved senders)** | Y (auto-maintained, e.g. tenors@) | **Y (broadcast, discussion "chat lists", forwarders; IMAP inbound)** | N (in-app chat) |
| Boolean audience composition | P (custom sets: ALL/ANY, one level; email to RSVP-state slices) | N (statuses/sections/groups/concerts, no composition) | P (criteria groupings + "why not?" checker) | ? | N |
| Push notifications | Y | ? | Y (app) | P (PWA) | Y |
| SMS | N | N | **Y (group SMS)** | N | N |
| Chat | N | N | N (bulletin board, comments) | P (email threads) | Y |
| Bulletin / feed | Y | Y | Y (+ suggestion box) | N | N |
| Polls / surveys | ? | N | Y | N | Y |
| Forms / e-sign | Y | N | ? | P (checklists) | N |
| Dues invoicing | Y | Y (store, payment plans) | **Y (one-click, auto-calculated periods; card/PayPal/bank/cheque)** | P (fee tracking) | N |
| Store / ticketing | Y (own Stripe, QR tickets) | Y (Stripe; ticketing 2.5% + $1) | Y (cart; own ticketing or trybooking.com) | N | N |
| Donations | Y (tax receipts) | N | N | N | N |
| Accounting integration | N (CSV) | N (CSV) | **Y (Xero, $50/yr)** | N | N |
| Volunteers | Y (points) | P (Groups) | P (positions/committees only) | N | N |
| Public website CMS | Y | N | **Y (inline editing; public + members on one domain)** | N | N |
| Embeddable widgets | ? | N | P (RSS feeds) | N | N |
| ICS calendar feed | Y | Y | ? | Y | Y (Premium) |
| Multi-org single identity | P (per-tenant accounts; app links them) | P (global login + chooser; per-org profiles) | **Y (app multi-site login + shared parent-body DB)** | **Y (one login, unified dashboard)** | ? |
| Umbrella / parent-body org | ? | N | **Y (e.g. Barbershop Harmony Australia + all member choruses share one DB, since 2014)** | N | N |
| Youth / guardian model | Y (Executive) | Y | ? | N | N |
| Public API / webhooks / Zapier | N | N | N | N | N |
| Data export | P (imex, CSV) | P (CSV; 15-day post-termination window) | ? (import free; export undocumented) | P (Excel lib, unmarketed) | ? |
| GDPR / DPA / accessibility statement | N / N | N / N | P (privacy + data-protection policy pages; SSL is a $30 add-on) / P (dark mode, font sizes, "visually impaired" settings) | ? | ? |
| Rehearsal program / run-sheet w/ templates | Y (activities, durations, song links) | N | Y (program items + templates) | N | N |
| Public docs / KB / forum | In-tenant only | Y (HubSpot help center) | Y (Freshdesk KB at support.harmonysite.com) + 24×7 phone/email | N | ? |

## HarmonySite (harmonysite.com) — deep dive
- **History:**
  - Mark Virtue, a Brisbane programmer and barbershop singer, built a site for his chorus in 2001 and productized it as "HarmonySite" in 2012 at a $250/yr flat price.
  - 2014: a shared-database architecture let **Barbershop Harmony Australia** and all its choruses share one member DB, and BHA "switched en masse".
  - 2018–19: UK charity **Making Music** (~4,000 member groups) white-labels it as "Making Music Platform"; these are 38% of all HarmonySites by 2024.
  - 2023: native app built by a contractor; adopted by 50% of groups within a year.
  - **Aug 2025: ownership moved to the nonprofit "Virtuous Community".** That is the closest thing in the market to our lichess model, though it's closed source. (harmonysite.com/history/)
- **Segments:** choirs of all kinds, barbershop, orchestras and marching bands, and also non-music clubs (Rotary, Lions, Toastmasters), art societies, and chambers of commerce: "any group that has members and events".
- **Pricing (harmonysite.com/pricing/, USD, no tax):**
  - Base: $250/yr, including 1 GB hosting, 24×7 phone/email support, training, and a 1-month trial.
  - Add-ons: app $40, unlimited storage $50, nightly offsite backup $40, Scheduled Tasks automation $40, Xero $50, domain $30/yr, SSL $30 one-time.
  - Fully loaded ≈ $470–500/yr, which matches the Reddit "≤$480" claim.
  - Content-entry service AUD $80/hr; CSV import free.
- **Why fans call it a superset:** one flat fee bundles a public website CMS, member DB, positions with auto aliases, email lists + SMS + push, dues invoicing + store + ticketing + Xero, music library with copyright tracking, physical inventory, riser stacks, assessments, polls, a suggestion box, and a native app.
  - The claim is **mostly true for breadth**. Exceptions: no donations (ChoirGenius has them), no points-based volunteers, no API, no production/cycle spine, and no evidence of inbound-reply email handling.
- **Weaknesses:**
  - Heavy, dated WordPress/Avada marketing site.
  - Knowledge base exists (Freshdesk) but the marketing site has no changelog.
  - Privacy + data-protection policies exist; HTTPS is a paid add-on.
  - Support historically meant the founder personally (bus factor, partly mitigated by the nonprofit transfer).
  - Admin tools are not in the app, and the web UI is **not responsive** on phones.
- **Design ideas worth taking:** see **[harmonysite-teardown.md](harmonysite-teardown.md)** for the full demo-site teardown (ideas tagged by scope, barbershop pack, UX anti-patterns). Highlights:
  - Inline "edit where you see it" admin. There is no separate backend; the same page shows more to members and admins.
  - **Positions with auto-maintained role aliases** (treasurer@ follows whoever holds the office). This is a natural fit for our audience expressions + mail system.
  - Generic custom "Libraries" for physical assets (uniforms, equipment, music copies).
  - Copyright-oriented download tracking on scores.
  - Shareable learning-track playlists.
  - Parent-body shared DB, which is relevant to our "umbrella orgs: later" item and to global identity.
  - Distribution via an umbrella association reseller (Making Music, BHA). **That channel is likely the most effective way to win many groups at once**, and it matters for go-to-market, since these products are sticky.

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

`ensemble` was a working codename only. The product name is now **Tactus** (2026-10-10).
- Check USPTO before any launch branding.

#### Name shortlist (checked 2026-10-10 via App Store search, GitHub, web)
| Name | Meaning / appeal | Collisions found | Verdict |
|---|---|---|---|
| **Tactus** | Latin for the conductor's beat, the pulse that keeps an ensemble together. Cross-discipline. | Tactus Therapy (large speech/aphasia app brand); "Tactus" vocal clarity and breath app; "Tactus" rhythm-mapping app (tactusrhythm.com); "Tactus: Feel Music" (haptic). None do ensemble management. | **Chosen.** Store listings will likely need a qualifier. |
| **Khoregos** / Choregos | Greek *choregos*, the citizen who funded and organized the chorus. Unique, very on-brand. | Too close to **Khorikos** (khorikos.org), an NYC new-music vocal ensemble in Cantori's own scene. "Choregos" also reads as "choir"/"chore" and has no obvious abbreviation. | Loved, but rejected for the local confusion risk. |
| **Callboard** | The backstage board where calls and notices are posted. Functionally perfect. | **Callboard (callboard.nz)** is a direct competitor (see below). Also VirtualCallboard (theatre PM since 2019) and "CallBoard: Crew Scheduling" (callboard.app). | Dead, even with a second word. |
| **Stagedoor** | The performers' entrance; implies "insiders only." | Stagedoor Rewards (London Theatre Direct ticketing); "Stage Door" by Check In Pointe (dance-recital backstage check-in); "Stage Door" by James Everington ("venue management app for theatres," io.stagedoor.app, dormant since 2022); Stage Door Arts Academy; callboard.nz's "Stage Door" feature. | Crowded in the exact domain. |
| **Rafters** | "Sing to the rafters"; also the beams that hold the roof up, like volunteers. | No "Rafters" app (only "Rafter" roofing calculators, Rafter Home, Rafter Access storage). github.com/Rafters is a dormant account. | Clearest in the niche. Rejected by the user because it sounds like people who go rafting. |

Other names ruled out earlier: Ensemble, Harmony\*, Chorus\*, Choir\*, Concierge, Prelude, RoleCall, Places, Tessitura, Ghostlight (Ghostlight Chorus), and stage-hardware words like Riser, Loft, Rostrum and Podium (Riser is a friend's now-commercial app).

### Callboard (callboard.nz)
This is a direct theater competitor found during naming.
- Built in New Zealand; iOS app launched July 2026, v1.11.1 as of 2026-10-08.
- Features:
  - Company feed with @role mentions.
  - Callsheets that set each person's call time from the scene breakdown.
  - Rehearsal notes compiled into reports.
  - Learning tracks by voice part.
  - Choreography video.
  - Costume plot.
  - Auditions pipeline.
  - Availability and attendance matrix.
  - Budget.
  - Offline "music stand mode."
  - "Stage Door" late or absent messages.
  - An auto-generated public website.
- A society/committee layer above the shows, with closed seasons kept as a read-only record.
- Pricing: Free (1 show, 30 members), $99 Show Pass per show, $390/yr Company.
- Worth borrowing: per-person call times built from the scene breakdown, and the way its public site updates itself from show data.
- Also seen: **VirtualCallboard**, theatre production management since 2019.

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
10. **HarmonySite is the breadth benchmark and the closest analog to our model.**
    - It's nonprofit-owned since 2025, flat $250/yr, and its fans call it a superset.
    - Our scope deliberately omits several things it bundles: website CMS, dues invoicing, SMS, store/ticketing, and Xero. We need a clear answer to "why switch from HarmonySite?" Ours is: FOSS + API + gig/production workflow + modern UX + inbound mail + importers.
    - **Its growth came through umbrella associations** (Barbershop Harmony Australia, Making Music UK). For a sticky market, partnering with an umbrella body such as Chorus America, NY Choral Consortium, or a national association may beat choir-by-choir conversion. That argues for revisiting "umbrella orgs: later" during go-to-market planning.
    - Steal: positions with auto-maintained role email aliases; custom physical-asset libraries; inline "edit where you see it" admin.
