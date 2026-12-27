# @tactus/synthetic

The synthetic org generator ([ADR-024](../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11)). One function turns a seed and an aggregate shape into a _plan_ for an org: its skeleton (people, structure, roles, `login_access`, and the schedule) and what the people do on it (rosters, RSVPs, attendance, leave, groups, positions, and auditions). A second plays the plan through the command layer into a migrated database. **Nothing is derived from real data**, and no real member data is ever an input.

It's private and server-only. `apps/api` and the worker don't import it.

```ts
import { generateOrg, seedSyntheticOrgs } from '@tactus/synthetic';

const plan = generateOrg({ seed: 'demo' }); // pure and synchronous
const [org] = await seedSyntheticOrgs(pool, [plan]); // a tactus_app pool
org.handles.member; // an OrgPerson ID in the database
```

**Use `tiny` for snapshot tests.** #42 retunes `reference`, so its rows will change.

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
| `orgId`  | a seeded UUIDv7               | Passed to `org.create`, so it's the seeded org's ID.                   |
| `slug`   | `synthetic-<8 hex>`           | Must be a valid org slug. Emails use it.                               |
| `name`   | `Synthetic Chorale <4 hex>`   |                                                                        |
| `status` | `'evaluation'`                | `'live'` is for tests only: seeding it goes live with no gates (#58). |

## Shape knobs

Aggregate numbers only. The preset values are generic placeholders, not taken from any real choir.

| Knob | Meaning | `reference` | `tiny` |
| --- | --- | --- | --- |
| `timeZone`, `locale` | The org row | `America/New_York`, `en-US` | same |
| `seasonStartMonth` | A season runs from the 1st of this month through the day before it a year later | 9 | 9 |
| `pastSeasons` | Complete seasons before the current one (at least 1). The next is always planned | 3 | 1 |
| `sections` | Parents, each with leaf sections `{ name, abbreviation, share }`; shares sum to 1 | S/A/T/B × 2 | same |
| `activeMembers` | Singers per season, exactly | 60 | 12 |
| `returnRate`, `sectionChangeRate` | Singers kept from the season before (at least one always leaves); returners who move section | .75, .05 | .75, 0 |
| `nonSingers`, `linkedRate` | Staff and board; the share of OrgPersons with an account | 6, .85 | 2, .75 |
| `concertCycles`, `gigs` | Per season | 4, 2 | 1, 1 |
| `rehearsalsPerCycle`, `concertsPerCycle` | `[min, max]`; at least 3 rehearsals, at most 3 concerts | [6, 10], [1, 2] | [3, 3], [1, 1] |
| `rehearsal` | ISO weekday, start, and minutes, in wall-clock time | ISO weekday 1, 19:00, 180 | same |
| `retreatsPerSeason` | A Saturday 10:00–17:00 rehearsal of weight 2; at most one per cycle | 1 | 1 |
| `standaloneEventsPerSeason` | Untracked events with no production | 4 | 1 |
| `cancelledEventRate` | Of past rehearsals; at least one is always cancelled | .02 | 0 |
| `admins` | Open, org-wide `org_admin` grants, held by non-singers | 2 | 1 |
| `auditions` | `acceptRate` (accepted out of all of a season's auditions, at least .01); `outcomeMix` over the rest (waitlisted / declined / withdrawn) | .4; .25/.5/.25 | same |
| `rosterMix`, `rosterChangeRate` | A singer's first state in a cycle (yes / partial / maybe / no); the share that changes once | .80/.07/.05/.08, .10 | same, .25 |
| `partialOffEvents` | Mean off-roster event overrides per Partial singer and cycle | 2 | 1 |
| `rsvp` | `responseRate` (future events get half); `valueMix` (yes / partial / no); `noteRate`; `adminShare` (`source` `admin`) | .70; .86/.04/.10; .05; .1 | same; .25; .25 |
| `reliabilityTiers` | `{ share, presentRate }`; each singer is in one | .6@.95, .3@.85, .1@.60 | same |
| `notPresentMix`, `absentGivenNoRsvp`, `unmarkedRate` | Late / absent / excused; after an RSVP `no`, Absent (else Excused); expected cells left unmarked (R3) | .35/.45/.20, .9, .02 | same, .9, .05 |
| `attendanceNoteRate` | Share of non-present marks with an `attendance_note` | .1 | .5 |
| `leavesPerSeason`, `leaveWeeks` | Approved leaves per season with singers; `[min, max]` weeks | 3, [2, 6] | 1, [2, 2] |
| `groups` | `chorusEmails` and `socialEmails` (shares of each season's singers); `boardSize` | .95 / .60, 7 | .9 / .5, 3 |

The shares of each mix, and of the tiers, sum to 1.

## Stages

`org`, `structure`, `people`, `history`, `schedule`, and `access` make the skeleton. The rest add participation, and change none of the skeleton's rows:

| Stage | Generates |
| --- | --- |
| `definitions` | Roster states Yes, Partial (`on_roster`), Maybe (`candidate`), and No (`off_roster`); attendance values Present (1), Late (`partial`, 0.5, flagged in the debrief, R2), Partial (0.5, at retreats only), Absent (0), Excused, and Leave (the org's leave value); one audition stage per category |
| `auditions` | In the season before they join, an **accepted** audition for every new singer; and for every season (the current one included) applicants who never join, who are new OrgPersons with no role |
| `groupsPositions` | Manual groups Chorus Emails and Social Emails (ranged by season) and Board (open); Section Leader and Section Coordinator (one per parent section per season), Artistic Director, and Executive Director |
| `rosters` | An entry per singer per concert cycle (a production with rehearsals; gigs have none), a change closing one range and opening the next; Partial singers' off-roster overrides; one section override per cycle |
| `rsvps` | Expected singers' answers, recorded before the event starts |
| `leaves` | Approved leaves over events their singers are expected at, approved before they start; and one per season still requested (current season), denied, or withdrawn |
| `attendance` | Marks at ended, tracked, non-cancelled events, except where an approved leave covers (approval marks those). Late becomes Partial at a retreat |

The next season has no singers, so its productions have no rosters.

`concertCycles × (most rehearsals + 1)` must be at most 52.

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
| `oneRsvpOneMark` | A second RSVP or mark for a person and event (invariant 4) |
| `attendanceEligible` | A mark at an untracked or cancelled event, or a non-leave mark at one not yet ended (invariants 5 and 19) |
| `leaveCovered` | A non-leave mark where an approved leave covers an on-roster person (invariant 6) |
| `sectionOverride` | A section override outside the production's ensemble (invariant 11) |
| `rsvpBeforeStart` | An RSVP recorded after its event starts |
| `rsvpValueEnabled` | A `partial` or `virtual` RSVP while the org has it disabled |

The plan has no database, so `src/rosters.ts` says who is expected and who is on leave for these rules and the stages. The canonical definitions are in `@tactus/db`; the seeding test checks that the database's leave marks are the ones the plan predicts.

## Plan IDs and `SeededOrg`

- In a `SyntheticOrg`, each `id` is a **plan ID**: a seeded UUIDv7 at the anchor's millisecond, which only links rows within the plan. `orgId` is real.
- A `SeededOrg` holds **the rows read back from the database**, with the IDs the commands assigned, in the plan's order. Its `handles` are remapped, and `planToActual` maps one to the other.
- Rows that commands derive (`orgSettings`, the `directory_listing` and `attendance_tracked` bindings, and leave marks, which are `attendance` rows with `source = 'leave'`) are only in the `SeededOrg`.

Use the `SeededOrg` against the database. Render import sources from the plan.

## Seeding

`seedOrgCommand` (`synthetic.seed_org`) is a platform command outside the product registry, so no route or job can reach it. Only the `system` actor with purpose `seed.synthetic` may run it. It refuses an existing org ID or slug (`org_exists`), so it can't overwrite an org, and a plan that fails validation (`invalid_plan`, with rule names and IDs only). Each org is one transaction. The operations emit their own events; the command adds none.

`org.create` and the other operations run exactly as in production, so events and audit rows match. All of them carry the anchor. An operation that stamps "now" for a fact in the past (production transitions, leave requests and decisions, and audition stage changes) gets `deriveContext(ctx, instant)`: a handler context whose `now` and `clock` are that notional instant, never after the anchor.

## Extending the pipelines

Both are ordered lists (`src/pipeline.ts`).

- **A generation stage** is `{ name, after, generate(ctx) }`. Stages run in topological order of `after`, ties by name. It draws only from `ctx.rng` (its own stream, `fork(name)`) and `ctx.newId()`, so adding it changes no other stage's rows. Don't draw from another stage's stream, and don't modify its rows.
- **A seed step** is `{ name, order, run(tx, ctx, plan, ids) }`. Steps up to order 20 run outside the tenant; later ones inside `tx.forOrg()`. Record every row you create with `ids.set(planId, actualId)`. The orders leave gaps: `10 persons`, `20 org`, `30 settings`, `40 structure`, `45 definitions` (and the leave value), `50 eventTypes`, `60 orgPeople`, `70 sectionHistory`, `80 roles`, `85 groupsPositions`, `90 access`, `100 schedule` (all events `scheduled`), `105 rosters`, `110 rsvps` (before cancellations, so cancelled events keep them), `130 cancellations` (every other status), `140 leaves` (approval writes the marks), `150 attendance`, `170 transitions`, `180 auditions`, `190 goLive`.
- **A validation rule** is `{ name, check(org) }`, added to `VALIDATION_RULES` in `src/validate.ts`. `check` takes a plan or a seeded org, and its problems are `<rule>: <table> <id>`, never a value.
- **A new table** also goes in `SYNTHETIC_TABLE_KEYS`, `generateOrg()`'s empty rows, and `readRows()` in `src/seed/seed.ts`. Keep the golden hashes over the tables they cover.

## Determinism

The plan is a pure function of the options. Randomness comes from the package's `sfc32` PRNG, seeded by `cyrb128`. A test scans the source for `Math.random`, `crypto`, `Date`, `Intl`, `toLocale*`, platform-dependent `Math` functions, `SystemClock`, `Temporal.Now`, and `sort()` with no comparator.

**Two golden hashes** pin `generateOrg({ seed: 'golden' })`: one in `src/generate.test.ts` over the skeleton's rows (without the applicants), and one in `src/participation.test.ts` over the whole plan. If a change is meant to alter the rows, replace the hash with the one the failing test reports, and give the reason in the PR.

**Sensitive values:** every `sensitive` value a stage generates starts with `SYNTHETIC_SENSITIVE_PREFIX`. Contacts are undeliverable: emails under `example.test`, phones `555-01NN`.

## Scale tests

Seeding a `reference` org takes over a minute, so the tests that do it are named `*.scale.test.ts`, and `test` leaves them out. `pnpm --filter @tactus/synthetic test:scale` runs them. Run it after changing seeding or a command that seeding calls. CI runs them nightly. When [#45](https://github.com/richard-berg/tactus/issues/45) adds a release or deployment workflow, it must call [scale.yml](../../.github/workflows/scale.yml) and wait for the tests to pass.

## Calibration

The reference preset is calibrated against an **aggregate sheet**, never against
member records. Use [the example](calibration/example.json) for the closed keys
and units. Its numbers illustrate a two-season extension of `tiny`. The normal
`tiny` preset has one complete season and cannot measure returns on its own.

### Preparing a sheet

Only the operator prepares `calibration/reference-choir.json`. Use two to five
complete seasons. Read totals by hand in the existing cloud systems. Compute any
per-person arithmetic in the cloud where those records already live. Never export
individual records to a workstation, test fixture, or agent. Set `method` to
`by-hand` and record the preparation month only. Keep the notes to at most 280
characters, free of names, places, dates of events, and links.

Use integers for counts, one decimal at most for means and two for fractions.
Mix components must add to one within 0.02. Set a statistic to `null` if fewer
than five people contribute. If a required statistic is too small, stop and
choose a wider window. Never guess a value. Attest to suppression using
`smallCellsSuppressed` and explain any absolute tolerance overrides in the notes.

### Measurement

Each complete season contributes equally. A singer has a voice part in that season.
Use final non-blank cycle roster statuses for the mix. Use the expected roster at
event start for rehearsal grids, including retreats and excluding dress rehearsals,
cancellations, untracked events and future events. Full, half and zero correspond
to Present, Late or Partial, and Absent. Leave, Excused and missing marks are blank.
Unmarked expected cells count as absences for points and unannounced absences.
Only a decline recorded before the start announces an absence. Apply floor rounding
per event, including double-weight retreats. Compute points per singer per cycle.
Count every leave by its start date, including denied and withdrawn requests. Only
approved leave changes attendance. Omit a rate or mix with a zero
denominator from the average. A season with eligible cells and no replies
contributes a zero response rate and no reply mix. Combined organizations
must use the same leaf abbreviations.

### Recalibrating

1. Have the operator commit the aggregate sheet on the calibration branch.
2. Run `pnpm --filter @tactus/synthetic calibration:report`. It compares seeds
   0 through 19 with the sheet and writes `calibration/reference-choir-report.md`.
   A failing comparison returns a nonzero exit code. A suppressed stat is omitted
   from pass/fail decisions.
3. Tune `PRESETS.reference` and rerun until the means meet their tolerances
   and every seed stays within three times each tolerance. Add a knob only when
   existing knobs cannot express the target. Explain it in the PR and retain
   the existing `tiny` output byte for byte.
4. Commit the report and ask the operator to review it before merge.
