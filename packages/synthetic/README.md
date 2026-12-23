# @tactus/synthetic

The synthetic org generator ([ADR-024](../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11)). One function turns a seed and an aggregate shape into a _plan_ for an org's skeleton; a second plays the plan through the command layer into a migrated database. **Nothing is derived from real data**, and no real member data is ever an input.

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
| `rehearsal` | ISO weekday, start, and minutes, in wall-clock time | Monday, 19:00, 180 | same |
| `retreatsPerSeason` | A Saturday 10:00–17:00 rehearsal of weight 2; at most one per cycle | 1 | 1 |
| `standaloneEventsPerSeason` | Untracked events with no production | 4 | 1 |
| `cancelledEventRate` | Of past rehearsals; at least one is always cancelled | .02 | 0 |
| `admins` | Open, org-wide `org_admin` grants, held by non-singers | 2 | 1 |

`concertCycles × (most rehearsals + 1)` must be at most 52.

## Handles

Every plan and seeded org has these IDs; the `handles` validation rule checks each definition.

| Handle | Table | Definition |
| --- | --- | --- |
| `admin` | `orgPerson` | Linked, a non-singer, with an open org-wide `org_admin` grant. |
| `member` | `orgPerson` | Linked, a current singer, with only the `member` role. |
| `alum` | `orgPerson` | A singer in a past season, with no current section or role. |
| `unlinked` | `orgPerson` | No account and no current role. |
| `currentSeason`, `nextSeason` | `season` | The latest season already started, and the one after. |
| `pastProduction` | `production` | `completed`. |
| `currentProduction` | `production` | `confirmed`, with tracked events before and after the anchor. |
| `nextProduction` | `production` | The non-cancelled production with the earliest anchor (last non-cancelled event) after `currentProduction`'s. It may be a gig. |
| `nextSeasonProduction` | `production` | `polling` or `proposed`, in the next season. |
| `pastRehearsal` | `event` | A past rehearsal of `currentProduction`, not cancelled. |
| `nextRehearsal` | `event` | The first tracked event after the anchor. |
| `retreat` | `event` | The current season's weight-2 rehearsal. |
| `cancelledEvent` | `event` | A past rehearsal, cancelled. |

`admin` and `member` match the seeded `login_access` audience at the anchor; `alum` and `unlinked` don't.

## Plan IDs and `SeededOrg`

- In a `SyntheticOrg`, each `id` is a **plan ID**: a seeded UUIDv7 at the anchor's millisecond, which only links rows within the plan. `orgId` is real.
- A `SeededOrg` holds **the rows read back from the database**, with the IDs the commands assigned, in the plan's order. Its `handles` are remapped, and `planToActual` maps one to the other.
- Rows that commands derive (`orgSettings`, and the `directory_listing` and `attendance_tracked` bindings) are only in the `SeededOrg`.

Use the `SeededOrg` against the database. Render import sources from the plan.

## Seeding

`seedOrgCommand` (`synthetic.seed_org`) is a platform command outside the product registry, so no route or job can reach it. Only the `system` actor with purpose `seed.synthetic` may run it. It refuses an existing org ID or slug (`org_exists`), so it can't overwrite an org, and a plan that fails validation (`invalid_plan`, with rule names and IDs only). Each org is one transaction. The operations emit their own events; the command adds none.

`org.create` and the other operations run exactly as in production, so events and audit rows match. All of them carry the anchor. An operation that stamps "now" for a fact in the past (production transitions here) gets `deriveContext(ctx, instant)`: a handler context whose `now` and `clock` are that notional instant, never after the anchor.

## Extending the pipelines

Both are ordered lists (`src/pipeline.ts`).

- **A generation stage** is `{ name, after, generate(ctx) }`. Stages run in topological order of `after`, ties by name. It draws only from `ctx.rng` (its own stream, `fork(name)`) and `ctx.newId()`, so adding it changes no other stage's rows. Don't draw from another stage's stream, and don't modify its rows.
- **A seed step** is `{ name, order, run(tx, ctx, plan, ids) }`. Steps up to order 20 run outside the tenant; later ones inside `tx.forOrg()`. Record every row you create with `ids.set(planId, actualId)`. The orders leave gaps: `10 persons`, `20 org`, `30 settings`, `40 structure`, `50 eventTypes`, `60 orgPeople`, `70 sectionHistory`, `80 roles`, `90 access`, `100 schedule` (all events `scheduled`), `130 cancellations` (every other status), `170 transitions`, `190 goLive`.
- **A validation rule** is `{ name, check(org) }`, added to `VALIDATION_RULES` in `src/validate.ts`. `check` takes a plan or a seeded org, and its problems are `<rule>: <table> <id>`, never a value.
- **A new table** also goes in `SYNTHETIC_TABLE_KEYS`, `generateOrg()`'s empty rows, and `readRows()` in `src/seed/seed.ts`. Keep the existing golden hash over the tables it covers now, and add a second one.

## Determinism

The plan is a pure function of the options. Randomness comes from the package's `sfc32` PRNG, seeded by `cyrb128`. A test scans the source for `Math.random`, `crypto`, `Date`, `Intl`, `toLocale*`, platform-dependent `Math` functions, `SystemClock`, `Temporal.Now`, and `sort()` with no comparator.

**The golden hash** in `src/generate.test.ts` pins `generateOrg({ seed: 'golden' })`. If a change is meant to alter the rows, replace the hash with the one the failing test reports, and give the reason in the PR.

**Sensitive values:** every `sensitive` value a stage generates starts with `SYNTHETIC_SENSITIVE_PREFIX`. Contacts are undeliverable: emails under `example.test`, phones `555-01NN`.
