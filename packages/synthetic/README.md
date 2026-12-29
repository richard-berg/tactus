# @tactus/synthetic

The synthetic org generator ([ADR-024](../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11)). One function turns a seed and an aggregate shape into a _plan_ for an org: its skeleton (people, structure, roles, `login_access`, and the schedule) and what the people do on it (rosters, RSVPs, attendance, leave, groups, positions, and auditions). A second plays the plan through the command layer into a migrated database. **Nothing is derived from real data**, and no real member data is ever an input.

It's private and server-only. `apps/api` and the worker don't import it.

```ts
import { generateOrg, seedSyntheticOrgs } from '@tactus/synthetic';

const plan = generateOrg({ seed: 'demo' }); // pure and synchronous
const [org] = await seedSyntheticOrgs(pool, [plan]); // a tactus_app pool
org.handles.member; // an OrgPerson ID in the database
```

**Use `tiny` for snapshot tests.** Use `reference` for the existing generic benchmark and named profiles for specific scenarios.

To seed the two orgs tests usually use, pass their IDs from `@tactus/test-db/fixtures`:

```ts
await seedSyntheticOrgs(freshDb.appPool(), [
  generateOrg({ seed: 'a', orgId: ORG_A }),
  generateOrg({ seed: 'b', orgId: ORG_B }),
]);
```

## Options

| Option   | Default                       | Meaning                                                                |
| -------- | ----------------------------- | ---------------------------------------------------------------------- |
| `seed`   | required                      | Any string.                                                            |
| `shape`  | `'tiny'`                      | A preset's name, or an `OrgShape` (checked by `orgShapeSchema`).       |
| `anchor` | `SYNTHETIC_ANCHOR`            | "Now" in the generated world (2027-01-20T00:00:00Z).                   |
| `orgId`  | a seeded UUIDv7               | Must be a UUIDv7. The plan and seeded org use its lowercase form.      |
| `slug`   | `synthetic-<8 hex>`           | Must be a valid org slug. Emails use it.                               |
| `name`   | `Synthetic Chorale <4 hex>`   | Trimmed and validated as in `org.create`.                              |
| `status` | `'evaluation'`                | `'live'` is for tests only: seeding it goes live with no gates (#58). |

## Fictional organizations

Use the same named scenarios for integration tests, local development and previews, load exercises, read-only demos and synthetic connector round trips. These are invented organizations. Their numbers are design choices. No source choir, calibration sheet or report is required.

| Key | Organization | Singers per season | Scenario to exercise |
| --- | --- | ---: | --- |
| `chamber` | Copper Rail Chamber Singers | 68 | Four cycles, divided SATB sections, retreats and partial commitments |
| `children` | Papaya Tree Children's Chorus | 160 | Afternoon rehearsals, two overlapping treble ensembles, family contacts and admin-recorded RSVPs |
| `quartet` | Exit 47 Quartet | 4 | One each on tenor, lead, baritone and bass, with fixed cycle rosters |
| `oratorio` | Lake Marisol Oratorio Society | 320 | Large attendance grids, two long cycles and multiple performances |
| `professional` | Twelve in Transit | 12 | A separate pool of 24 substitutes. One covers the next rehearsal in a principal's section |
| `community` | Monday Potluck Choir | 45 | High turnover, low response rates and unmarked attendance |
| `union` | Canal District Choral Union | 110 | A chamber ensemble drawn from the main chorus, with its own productions |
| `chapel` | Santa Luz Chapel Choir | 24 | Thursday rehearsals followed by Sunday services |
| `festival` | Painted Mesa Festival Chorus | 180 | A single short cycle, three performances and many new singers each year |
| `partners` | Songbook Neighbors | 40 | Daytime sessions, a volunteer group and assisted RSVPs |

The profiles use existing Tactus records. Family contacts and volunteers are manual groups. They grant no guardian rights and encode no family or medical information. The substitute call uses event roster overrides and a production section override. Services are concert events. Every profile retains the generator's standard handles, including an alum and a cancelled rehearsal.

```ts
import { generateOrg, generateOrgs } from '@tactus/synthetic';

const plan = generateOrg({ seed: 'roundtrip', shape: 'chamber' });
const stream = generateOrgs({ seed: 'tour', count: 10, shape: 'catalog' });
```

```sh
pnpm --filter @tactus/synthetic seed -- --seed tour --orgs 10 --preset catalog
pnpm --filter @tactus/synthetic seed -- --seed covers --orgs 1 --preset professional
```

Choose the key to reproduce a scenario. Use different seeds when combining individual plans in one database because the seed determines IDs. Passing only its numeric shape drops the special behavior. `catalog` repeats the table in order, generating one plan at a time. The seed suffix changes the identities and the default slug on each pass. Named profiles keep separate identities and fixed sizes and histories, so size, sharing and history overrides are rejected. Use the existing `load-set` for comparable capacity measurements and a separate `catalog` run for mixed workloads. The rotation gives every scenario equal coverage.

For new profiles, check the full name and variants against public directories and web search. Verify the distinguishing rows, replay the seed and run the standard plan validator. No customer records or measured population targets belong in fixtures.

## Shape knobs

The two baseline shapes below supply defaults for tests and larger runs.

| Knob | Meaning | `reference` | `tiny` |
| --- | --- | --- | --- |
| `timeZone`, `locale` | The org row | `America/New_York`, `en-US` | same |
| `seasonStartMonth` | A season runs from the 1st of this month through the day before it a year later | 9 | 9 |
| `pastSeasons` | Complete seasons before the current one (at least 1). The next is always planned | 3 | 1 |
| `sections` | Parents, each with leaf sections `{ name, abbreviation, share }`; shares sum to 1 | S/A/T/B × 2 | same |
| `activeMembers` | Singers per season, exactly | 60 | 12 |
| `returnRate`, `sectionChangeRate` | Singers kept from the season before (rounded to a whole person) and returners who move section | .75, .05 | .75, 0 |
| `nonSingers`, `linkedRate` | Staff and board; the share of OrgPersons with an account | 6, .85 | 2, .75 |
| `concertCycles`, `gigs` | Per season | 4, 2 | 1, 1 |
| `rehearsalsPerCycle`, `concertsPerCycle` | `[min, max]`; at least 3 rehearsals, at most 3 concerts | [6, 10], [1, 2] | [3, 3], [1, 1] |
| `rehearsal` | ISO weekday, start, and minutes, in wall-clock time | Monday, 19:00, 180 | same |
| `retreatsPerSeason` | A Saturday 10:00–17:00 rehearsal of weight 2; at most one per cycle | 1 | 1 |
| `standaloneEventsPerSeason` | Untracked events with no production | 4 | 1 |
| `cancelledEventRate` | Of past rehearsals; at least one is always cancelled | .02 | 0 |
| `admins` | Open, org-wide `org_admin` grants, held by non-singers | 2 | 1 |
| `auditions` | `acceptRate` (accepted out of all of a season's auditions, at least .01); `outcomeMix` over the rest (waitlisted / declined / withdrawn) | .4; .25/.5/.25 | same |
| `rosterMix`, `rosterChangeRate` | A singer's first state in a cycle (yes / partial / maybe / no); the share that changes once | .80/.07/.05/.08, .10 | same, .25 |
| `partialOffEvents` | Mean off-roster event overrides per Partial singer and cycle | 2 | 1 |
| `rsvp` | `responseRate` (future events get half); `valueMix` (yes / partial / no); `noteRate`; `adminShare` (probability of an admin reply among people with a linked account, always admin for unlinked people) | .70; .86/.04/.10; .05; .1 | same; .25; .25 |
| `reliabilityTiers` | `{ share, presentRate }`; each singer is in one | .6@.95, .3@.85, .1@.60 | same |
| `notPresentMix`, `absentGivenNoRsvp`, `unmarkedRate` | Late / absent / excused; after an RSVP `no`, Absent (else Excused); expected cells left unmarked (R3) | .35/.45/.20, .9, .02 | same, .9, .05 |
| `attendanceNoteRate` | Share of non-present marks with an `attendance_note` | .1 | .5 |
| `leavesPerSeason`, `leaveWeeks` | Approved leaves per season with singers; `[min, max]` weeks | 3, [2, 6] | 1, [2, 2] |
| `groups` | `chorusEmails` and `socialEmails` (shares of each season's singers); `boardSize` | .95 / .60, 7 | .9 / .5, 3 |

The shares of each mix, and of the tiers, sum to 1.

If every singer returns, the alum's section assignment and member role end at the start of the first generated season. This keeps the alum handle available without changing any season's singer count.

## Stages

`org`, `structure`, `people`, `history`, `schedule`, and `access` make the skeleton. The rest add participation, and change none of the skeleton's rows:

| Stage | Generates |
| --- | --- |
| `definitions` | Roster states Yes, Partial (`on_roster`), Maybe (`candidate`), and No (`off_roster`); attendance values Present (1), Late (`partial`, 0.5, flagged in the debrief, R2), Partial (0.5, at retreats only), Absent (0), Excused, and Leave (the org's leave value); one audition stage per category |
| `auditions` | In the season before they join, an **accepted** audition for every new singer; and for every season (the current one included) applicants who never join, who are new OrgPersons with no role |
| `groupsPositions` | Manual groups Chorus Emails and Social Emails (ranged by season) and Board (open); Section Leader and Section Coordinator (one per parent section per season), Artistic Director, and Executive Director |
| `rosters` | Entries for the production ensemble's singers, ranged changes, partial absences and scenario-specific overrides. Gigs have no entries |
| `rsvps` | Expected singers' answers, recorded before the event starts |
| `leaves` | Approved leaves over events their singers are expected at, approved before they start; and one per season still requested (current season), denied, or withdrawn |
| `attendance` | Marks at ended, tracked, non-cancelled events, except where an approved leave covers (approval marks those). Late becomes Partial at a retreat |

The next season has no singers, so its productions have no rosters.

`concertCycles × (most rehearsals + 1)` must be at most 52.

The schedule keeps the season dates fixed. A production belongs to the season containing all its performances. If performances span seasons, the production has no season. Rehearsals, retreats and other events in that production inherit its season, if any, regardless of their own dates.

The current database schema requires a season for each production, so the generator only creates productions whose performances fit in one season. It treats concerts (including chapel services) and gigs as performances.

Concerts normally follow the last rehearsal. The generator skips nonexistent local dates and reduces the drawn concert count to the available evenings, down to the configured minimum. To fit that minimum, it can use earlier evenings and keep a post-concert rehearsal, including one after the season ends. The current production retains a past and a future rehearsal at every anchor. The chapel profile uses in-season Sundays following Thursday rehearsals and keeps the next rehearsal first among upcoming tracked events.

## Handles

Every plan and seeded org has these IDs; the `handles` validation rule checks each definition.

| Handle | Table | Definition |
| --- | --- | --- |
| `admin` | `orgPerson` | Linked, a non-singer, with an open org-wide `org_admin` grant. |
| `member` | `orgPerson` | Linked, a current singer, with only the `member` role, on `currentProduction`'s roster. |
| `alum` | `orgPerson` | A singer in a past season, with no current section or role. |
| `unlinked` | `orgPerson` | No account and no current role. |
| `currentSeason`, `nextSeason` | `season` | The latest season already started, and the one after. |
| `pastProduction` | `production` | `completed`. |
| `currentProduction` | `production` | `confirmed`, with tracked events before and after the anchor. |
| `nextProduction` | `production` | The non-cancelled production with the earliest anchor (last non-cancelled event) after `currentProduction`'s. It may be a gig. |
| `nextSeasonProduction` | `production` | `polling` or `proposed`, in the next season. |
| `pastRehearsal` | `event` | A past rehearsal of `currentProduction`, not cancelled, with attendance. |
| `nextRehearsal` | `event` | The first tracked event after the anchor, with RSVPs. |
| `retreat` | `event` | The current season's weight-2 rehearsal. |
| `cancelledEvent` | `event` | A past rehearsal, cancelled, with RSVPs and no attendance. |
| `sectionLeader` | `orgPerson` | Linked, a `member`, and holds Section Leader now. |
| `applicant` | `orgPerson` | Has an audition in the current or next season, and has never had a section or role. |

`admin`, `member`, and `sectionLeader` match the seeded `login_access` audience at the anchor; `alum`, `unlinked`, and `applicant` don't.

## Validation rules

`validateSyntheticOrg()` runs, on a plan or a seeded org: `orgId`, `uniqueIds`, `references`, `noOverlap` (section, role, roster, group, and position facts), `productionState`, `seasons`, `notAfterAnchor`, `syntheticContact`, `sensitivePrefix`, `loginAccess`, `handles`, and:

| Rule | Reports |
| --- | --- |
| `eventSeason` | A concert or gig starts before its production's season or ends after it in the org's time zone |
| `productionCollision` | Events from different productions start at the same instant |
| `oneRsvpOneMark` | A second RSVP or mark for a person and event (invariant 4) |
| `attendanceEligible` | A mark at an untracked or cancelled event, or a non-leave mark at one not yet ended (invariants 5 and 19) |
| `leaveCovered` | A non-leave mark where an approved leave covers an on-roster person (invariant 6) |
| `sectionOverride` | A section override outside the production's ensemble (invariant 11) |
| `rsvpSelfLinked` | A self reply by someone without a linked account |
| `rsvpBeforeStart` | An RSVP recorded after its event starts |
| `rsvpValueEnabled` | A `partial` or `virtual` RSVP while the org has it disabled |

The plan has no database, so `src/rosters.ts` says who is expected and who is on leave for these rules and the stages. The canonical definitions are in `@tactus/db`; the seeding test checks that the database's leave marks are the ones the plan predicts.

## Plan IDs and `SeededOrg`

- In a `SyntheticOrg`, each `id` is a **plan ID**: a seeded UUIDv7 at the anchor's millisecond, which only links rows within the plan. `orgId` is real.
- A `SeededOrg` holds **the rows read back from the database**, with the IDs the commands assigned, in the plan's order. Its `handles` are remapped, and `planToActual` maps one to the other.
- Rows that commands derive (`orgSettings`, the `directory_listing` and `attendance_tracked` bindings, and leave marks, which are `attendance` rows with `source = 'leave'`) are only in the `SeededOrg`.

Use the `SeededOrg` against the database. Render import sources from the plan.

## Seeding

For a disposable database that has the current migrations, set `DATABASE_URL` to the PostgreSQL URL for `tactus_app`.
Use a dedicated database for synthetic records. Never use a production connection.
The CLI rejects a different login, a database with a non-`synthetic-` org slug, or any live org.
Exit code 2 means the guard refused the operation. Exit code 1 means an argument or operation failed.

```sh
pnpm --filter @tactus/synthetic seed -- --seed rehearsal --orgs 3 --preset tiny --concurrency 2
```

The image entry point is `node packages/synthetic/dist/bin/seed.js` with the same options.
The default preset is `tiny`. The CLI also accepts each [fictional organization](#fictional-organizations), `catalog`, `reference` and `load-set`.
The default anchor is 2027-01-20 at midnight UTC. Pass an ISO instant with `--anchor` or use `--anchor now` for the start of the current UTC day.
Reserve the disposable database exclusively for this invocation. Do not run other writers or seed processes alongside it.
The baseline CLI presets plan shared people across orgs. Named profiles and `catalog` keep people separate. The library's `generateOrgs` defaults to no sharing.
Concurrent commands wait for earlier orgs that supply shared people.
Each org commits separately. A failure can leave completed orgs. A repeat with the same seed refuses duplicates.
Start with a fresh database for a repeatable run.

### Preview administrator logins

Ordinary seeding leaves login addresses unset. Only on an isolated, disposable PR preview, run the [preview mail setup](../../apps/api/README.md#preview-mail-inactive) after migration, then seed and finish this separate step before starting the API. Use `--anchor now` when seeding so the administrators are active. No workflow runs this step.

From a built workspace run `node packages/synthetic/dist/bin/preview-logins.js` with `TACTUS_ENV=preview`, `TACTUS_MAIL_PROVIDER=dev` and an explicit `DATABASE_URL` for `tactus_app`. Supply credentials through the environment. The step accepts no address input. It assigns an unverified `preview-admin-<person UUID>@example.test` login to each eligible administrator. Anyone who can reach the preview can use that identity through `/dev/mail`.

The private command `synthetic.provision_preview_admins` runs as `system` with purpose `seed.preview_admins`. Before assigning a new login, it matches each synthetic evaluation org, administrator, link and active, open org-wide grant to the original seed transaction and its audit trail. Each administrator must belong to just one org. Edits to those rows before provisioning, data-only restores, conflicting logins, operators, existing authentication records and missing preview setup cause refusal. All login changes commit together and appear in the global audit log.

If all expected login addresses already match before first use, a successful repeat with `provisioned` equal to zero means only that the command wrote no logins. The command cannot establish whether someone edited a person's profile after provisioning.

### Reusable load set

`LOAD_SET` uses the reference shape and two past seasons. The active member counts are 30, 60, 100, 200, and 400.
Their respective shares are 30%, 30%, 20%, 15%, and 5%. The sharing rate is 5%.
Complete [the homelab measurements](https://github.com/tactus-project/tactus/issues/272) before running k6.

Only the optional dump and restore flow needs PostgreSQL 17 client tools and a superuser.
Use it only on the homelab or in Testcontainers. For a dump, start with an empty migrated database reserved for this run. Set `ADMIN_DATABASE_URL` to the same database as `DATABASE_URL`.
Use direct connection URLs with no query parameters. Keep credentials out of the command line.

```sh
pnpm --filter @tactus/synthetic seed -- --orgs 1000 --seed load --preset load-set --dump load.dump
```

The guard runs again on the snapshot before export. The archive includes data in the public schema.
Keep `load.dump.json` with the archive. It records the plan version, seed, preset, count, anchor and migration head.
To restore, migrate a fresh disposable database to that head. Set the PostgreSQL client environment to that database and its superuser.
Restore only a trusted synthetic archive. The restore disables triggers while it loads the data, including the existing audit records.

```sh
pg_restore --exit-on-error --single-transaction --data-only --disable-triggers --dbname="$PGDATABASE" load.dump
```

`seedOrgCommand` (`synthetic.seed_org`) is a platform command outside the product registry, so no route or job can reach it. Only the `system` actor with purpose `seed.synthetic` may run it. It refuses an existing org ID or slug (`org_exists`), so it can't overwrite an org, and a plan that fails validation (`invalid_plan`, with rule names and IDs only). Each org is one transaction. The operations emit their own events; the command adds none.

`org.create` and the other operations run exactly as in production, so events and audit rows match. All of them carry the anchor. An operation that stamps "now" for a fact in the past (production transitions, leave requests and decisions, and audition stage changes) gets `deriveContext(ctx, instant)`: a handler context whose `now` and `clock` are that notional instant, never after the anchor.

## Extending the pipelines

Both are ordered lists (`src/pipeline.ts`).

- **A generation stage** is `{ name, after, generate(ctx) }`. Stages run in topological order of `after`, ties by name. It draws only from `ctx.rng` (its own stream, `fork(name)`) and `ctx.newId()`, so adding it changes no other stage's rows. Don't draw from another stage's stream, and don't modify its rows.
- **A seed step** is `{ name, order, run(tx, ctx, plan, ids) }`. Steps up to order 20 run outside the tenant; later ones inside `tx.forOrg()`. Record every row you create with `ids.set(planId, actualId)`. The orders leave gaps: `10 persons`, `20 org`, `30 settings`, `40 structure`, `45 definitions` (and the leave value), `50 eventTypes`, `60 orgPeople`, `70 sectionHistory`, `80 roles`, `85 groupsPositions`, `90 access`, `100 schedule` (all events `scheduled`), `105 rosters`, `110 rsvps` (before cancellations, so cancelled events keep them), `130 cancellations` (every other status), `140 leaves` (approval writes the marks), `150 attendance`, `170 transitions`, `180 auditions`, `185 evaluationMail`, `190 goLive`. Each seeded org gets one allowlist entry, one captured report and an event-relative rehearsal reminder template before any synthetic go-live. The report uses an org-specific origin ID until report schedules exist. Its provider refuses all sends.
- **A validation rule** is `{ name, check(org) }`, added to `VALIDATION_RULES` in `src/validate.ts`. `check` takes a plan or a seeded org, and its problems are `<rule>: <table> <id>`, never a value.
- **A new table** also goes in `SYNTHETIC_TABLE_KEYS`, `generateOrg()`'s empty rows, and `readRows()` in `src/seed/seed.ts`. Keep the golden hashes over the tables they cover.

## Determinism

The plan is a pure function of the options. Randomness comes from the package's `sfc32` PRNG, seeded by `cyrb128`. A test scans the source for `Math.random`, `crypto`, `Date`, `Intl`, `toLocale*`, platform-dependent `Math` functions, `SystemClock` (except at the two CLI entry points), `Temporal.Now`, and `sort()` with no comparator.

**Two golden hashes** pin `generateOrg({ seed: 'golden' })`: one in `src/generate.test.ts` over the skeleton's rows (without the applicants), and one in `src/participation.test.ts` over the whole plan. If a change is meant to alter the rows, replace the hash with the one the failing test reports, and give the reason in the PR.

The #138 template fixture gives the cross-tenant API suite a saved template in each org for reads, updates, deletes, previews and test sends. The whole-plan hash and dump generator version include this new `messageTemplate` row. Removing that table from the golden plan reproduces the previous digest (`53ee5b34…`). Removing only `production.cancelledAt`, `rsvp.answerChangedAt` and `rsvp.answerImported` reproduces the original #138 digest (`8a76a260…`). The skeleton hash is unchanged by the template fixture.

**Sensitive values:** every `sensitive` value a stage generates starts with `SYNTHETIC_SENSITIVE_PREFIX`. Contacts are undeliverable: emails under `example.test`, phones `555-01NN`.

## Scale tests

Seeding a `reference` org takes over a minute, so the tests that do it are named `*.scale.test.ts`, and `test` leaves them out. `pnpm --filter @tactus/synthetic test:scale` runs them. Run it after changing seeding or a command that seeding calls. CI runs them nightly. When [#45](https://github.com/tactus-project/tactus/issues/45) adds a release or deployment workflow, it must call [scale.yml](../../.github/workflows/scale.yml) and wait for the tests to pass.
