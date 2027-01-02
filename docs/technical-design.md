# Tactus — technical design (v1, 2026-10-11)

Decisions below are **settled unless reopened**, the same convention as the "Up-front architecture decisions" in [product-requirements.md](product-requirements.md). New questions are filed as GitHub issues in the Tactus project (ADR-020), and the settled answers are added here as ADRs. Prices and limits are order-of-magnitude estimates from 2026-10. Verify them before relying on them.

## ADR index

| ADR | Decision |
|---|---|
| 001 | TypeScript (strict) everywhere |
| 002 | Monorepo: pnpm + Turborepo |
| 003 | API: Hono + zod-openapi, API-first |
| 004 | Postgres, shared-schema multi-tenancy, RLS |
| 005 | Jobs: graphile-worker, enqueued in the same transaction |
| 006 | No message bus or cache tier in v1 |
| 007 | Capacity model and tactics |
| 008 | Postgres scale and HA path |
| 009 | Auth: Better Auth |
| 010 | Web: React + Vite SPA |
| 011 | Native: Expo |
| 012 | Email: SES with per-tenant isolation; platform domain `jointactus.com` |
| 013 | Cloudflare: R2, CDN, DNS; account and token scoping |
| 014 | Hosting: Cloud Run + Neon Postgres |
| 015 | Environments |
| 016 | Self-host artifact |
| 017 | Data classes and GDPR baseline |
| 018 | Observability |
| 019 | Infrastructure as code and CI/CD |
| 020 | Testing, the agent workflow, and project tracking |
| 021 | Security: prevent app-server compromise |
| 022 | Time axis and change history |
| 023 | Mail system semantics |
| 024 | Phase 0: import-first evaluation, time travel |
| 025 | Time zones, recurring events, calendar feeds |
| 026 | Notification model |
| 027 | Production ops |
| 028 | Public API auth and webhooks |
| 029 | Org signup gate and abuse controls |
| 030 | Mobile offline |
| 031 | Metering and quotas |
| 032 | Accessibility and i18n |
| 033 | Self-serve support |
| 034 | Legal entity, GDPR roles, analytics |
| 035 | Ledger (ships v1.x) |

## Guiding constraints
- **One operator, ~5 hr/week.** About 90% of the code is written by AI agents working from specs without supervision. The operator brings platform/systems engineering, domain knowledge, and taste. He is not a front-end developer. Choose for **AI fluency, strict types, schema-first contracts, testability, and few moving parts**, not for the operator's personal comfort.
- **AGPL self-hosting is part of the pitch** (open gap 7). The core must not depend on any proprietary service. Every vendor sits behind an adapter that has an open default.
- **A free host needs a low cost per tenant.** Media egress and email volume are the costs that grow with use.
- **Cantori cuts over in Sept 2027, with store-listed native apps at cutover.**

---

## ADR-001 Language: TypeScript (strict) everywhere
- **Why:** models are strongest in TS/React. The API, web, and native apps share one language and one set of types, and the type checker catches agent mistakes without a human reviewer.
- **Rejected:**
  - **Python/Django:** it would mean two languages, since native needs TS anyway. Django admin is also the generic-list-view anti-pattern we're avoiding.
  - **Svelte:** models still write pre-runes (Svelte 4) syntax, and the ecosystem (grids, calendars, audio) is thinner. Its only route to native is a webview, and there React + Capacitor beats Svelte + Capacitor anyway.
  - **Flutter:** weaker model fluency in Dart.

## ADR-002 Monorepo
- pnpm workspaces + Turborepo, hosted on GitHub.
- **Toolchain (2026-10-11, #11):**
  - Node 26 (Active LTS from late Oct 2026), pinned in `.nvmrc` and `engines`. `packageManager` pins pnpm.
  - TypeScript 6.0, not 7: typescript-eslint's type-checked rules need TypeScript < 6.1. Revisit when typescript-eslint supports 7 (upstream targets 7.1). Until then a `renovate.json` rule holds `typescript` below 7.
  - Package names are `@tactus/*`.
  - Packages build to `dist/` with `tsc`. Their `exports` also have a `@tactus/source` condition that points at `src/`. tsc, ESLint, and Vitest resolve through it, so typecheck, lint, and test never wait for a build. Node uses `dist/` at runtime.
- Layout:
  - `apps/api`: HTTP API. The worker uses the same image with a different entrypoint.
    - **Built (2026-11, #24):** there is one image, `app`. Its entrypoint is Node, and the container's args choose the program ([`apps/api/README.md`](../apps/api/README.md#container-image)).
  - `apps/web`: React SPA.
  - `apps/edge`: Cloudflare Worker and static asset routing for offline review (#148).
  - `apps/mobile`: Expo app.
  - `packages/domain`: Zod schemas and domain types, including the versioned audience AST contract (`src/audience/`, 2026-11, #37). The pure resolver lives in `packages/audience`; neither the schema nor the resolver depends on the database.
  - `packages/commands`: the command layer (ADR-022), server-only (interview, 2026-11-01).
  - `packages/db`: Drizzle schema and migrations.
  - `packages/test-db`: the Postgres test harness (ADR-020). Packages use it only as a devDependency.
  - `packages/audience`: the audience-expression engine.
  - `packages/import`: the worker import engine, snapshots, mapping stages and commit orchestration (ADR-024).
  - `packages/synthetic`: the synthetic data generator (ADR-024) (interview, 2026-11-01).
  - `packages/http-guard`: the guarded outbound HTTP client (ADR-021), server-only.
  - `packages/mail`: the `MailProvider` transports, SES and SMTP (ADR-012), server-only.
  - `packages/api-client`: generated from OpenAPI.
  - `packages/ui-tokens`: shared design tokens.
  - `infra/`: OpenTofu.
  - `deploy/compose/`: the self-host and local-dev stack.
  - `tooling/eslint-plugin-tactus`: lint rules that enforce the hard rules (#13). It is not built; ESLint loads its TypeScript source directly.
- **Rejected:** pnpm 12's built-in `pnpm pipeline` instead of Turborepo (2026-10-11). It is experimental, and its cache key only covers files inside each package, so editing a root config such as `tsconfig.base.json` gives a stale cache hit.

## ADR-003 API: Hono + zod-openapi on Node LTS, API-first
- Each Zod schema drives runtime validation, the OpenAPI spec, and a generated typed client.
- **The web and native apps use the same public API** that third parties, Zapier, and webhooks use. Versioned under `/v1`.
- **Skeleton (2026-10, #16):** see [`apps/api/README.md`](../apps/api/README.md).
  1. **Paths:** the app serves `/api/v1/…` itself, and the edge passes the path through unchanged. Spec paths are full paths with no `servers` entry, so a client's `baseUrl` is the origin.
  2. **Health:** `GET /api/v1/health` (`getHealth`) checks liveness only, with no database check, and returns `{ "status": "ok" }`.
  3. **Errors:** RFC 9457 problems with `type` `https://jointactus.com/problems/<slug>`. The `problemTypes` catalog holds each slug, status, and title.
     - 400 `malformed-request` for an unparseable body; 422 `validation-failed` for a schema failure in the body, query, path, or headers.
     - Validation problems carry `errors: [{ pointer, code, message }]`. `pointer` is a JSON Pointer under `/body`, `/query`, `/path`, or `/headers`, and `code` is the Zod 4 issue code. `message` is built from the schema side of the issue and never echoes input.
  4. **Request IDs:** a UUIDv7 from the app's clock for each request. Any inbound `X-Request-Id` is ignored. Every response has `X-Request-Id`, and every problem's `instance` is `urn:uuid:<requestId>`.
  5. **Request context:** a plain `RequestContext { clock, requestId, actor: { kind: 'anonymous' }, log }`, read as `c.var.ctx`. `log` is the app's logger bound to `requestId`. Session middleware sets the signed-in actor. Org routes also receive `ctx.org`, `ctx.orgPersonId` and `ctx.permissions` (#144).
     - **2026-11, #59.** `RequestContext` extends `TimeContext`. Its `clock` governs domain reads, `wallClock` governs access and auditing, and `timeTravel` is null or the authorized instant (ADR-024).
  6. **Error logging:** through the injected `@tactus/observability` logger (ADR-018), since #23 landed first. Each 5xx logs one record with `requestId`, `method`, `route`, `status`, and `errorName`, never the error's message or stack. 4xx responses omit error logs. An attempted database write in a time-travel read logs a warning (#59).
  7. **Generated client:** `openapi-typescript` (types only) plus `openapi-fetch`, in `packages/api-client`. Its `openapi.json` and generated types are committed, and a drift test fails if they're stale. The package is MIT, "Copyright (c) 2026 Richard Berg", and stays private (not published to npm).
     - openapi-typescript 7 declares a `typescript ^5` peer but generates correctly under TypeScript 6, so `pnpm-workspace.yaml` allows that one peer.
  8. **Docs UI:** Swagger UI from `swagger-ui-dist` at `/api/docs` in every environment, with the spec inlined.
     - The page is sandboxed to an opaque origin (`sandbox allow-scripts`), with `connect-src 'none'`.
     - Nothing loads from another origin, and the validator and "Try it out" are off.
     - `@scarf/scarf`, which `swagger-ui-dist` depends on, keeps its analytics install script blocked.
     - Scalar was rejected: about 280 transitive packages, with telemetry on by default.
  9. **Request hygiene:** a 1 MiB body limit (413), applied before parsing. A JSON operation rejects a missing or non-`application/json` `Content-Type` with 415. The API sends no CORS headers.
  10. **Spec conventions:** a test requires every operation to have a `/api/v1/` path, a unique camelCase `operationId`, a tag, a summary, a required request body if it has one, and 4XX and 5XX `application/problem+json` responses referencing `Problem`. The cross-tenant test generator (#22) relies on them.

## ADR-004 Database: Postgres 17+, shared-schema multi-tenancy
- **ORM:** Drizzle, plus raw SQL for the audience-expression compiler.
- **Driver (2026-10-12, #15):** `pg` (node-postgres). graphile-worker uses it, and so do Neon and our local Postgres setup.
- **Org addressing (2026-12-28, #144).** The API addresses orgs by UUID under `/api/v1/orgs/{orgId}/`. Web URLs use the org slug. A person's orgs come from the global `person_org_link` mirror. The API checks each link and the live `login_access` policy inside the corresponding tenant before returning an org.
- **Tenancy:** every tenant table has an `org_id` column.
  - **Row-level security** is a second line of defense behind app-level checks.
  - The tenant and actor are set with `SET LOCAL` inside each transaction. That still works through a pooler in transaction mode.
    - **Settings (2026-10-12, #15):** `tactus.org_id`, `tactus.actor_kind` (`person` / `service_account` / `credential`), `tactus.actor_id`, `tactus.request_id`. They're set by `setSessionContext()` in `@tactus/db` using `set_config(…, true)` with bound parameters.
      - **2026-11, #27:** `setSessionContext()` also sets `tactus.now` from a required `Temporal.Instant`, from the injected `Clock` and truncated to microseconds. The audit trigger takes its time from it, never from the database clock. `tactus.actor_kind` may also be `anonymous`, for public, unauthenticated requests (ADR-028); it has no actor ID and needs a request ID. `tactus.request_id` is a UUID (the API's request IDs are UUIDv7s). Writes without these fail; see the audit trail note below.
      - **2026-11, #28:** `orgId` may be `null`, for platform commands that write only global rows. It sets `''`, so tenant reads return nothing and tenant writes fail, exactly as with no tenant.
      - **Interview (2026-11-01):** a `system` actor kind joins them, for imports, seeding, and jobs. It names the job or purpose it runs for, and a command's `authorize` admits it only if that command opts in. The #27 audit trigger changes to accept it.
        - **Built (2026-11, #114):** `tactus.actor_kind` may be `system`, with the new setting `tactus.actor_purpose` naming its purpose (dot-separated lower snake case, at most 64 characters, such as `seed.synthetic`, `import.commit`, or `job.<task>`). A `system` actor has no actor ID and needs a request ID; every other kind must leave `tactus.actor_purpose` empty. `setSessionContext()` writes all six settings in one bound `set_config` call. See "System purposes" in [`packages/commands/README.md`](../packages/commands/README.md#system-purposes).
    - Role names are `tactus_app` and `tactus_migrator`. #21 defines them.
      - **2026-11, #156:** and `tactus_worker`, the queue's role (ADR-005).
  - **Row-level security (2026-10, #21):** see "Row-level security" in [`packages/db/README.md`](../packages/db/README.md) and the matching note in ADR-021.
    - databases are created by `bootstrapDatabase()` (#49).
    - `bootstrapRoles()` in `@tactus/db` creates these roles as `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`, or corrects them, idempotently. It runs as an admin before `migrate()`; the migrator owns the database and so `public`.
    - `tenantTable()` attaches the `tenant_isolation` policy, `USING` and `WITH CHECK` `org_id = tactus_org_id()`, so Drizzle Kit enables RLS and creates it. Every tenant table also gets a one-line custom migration, `ALTER TABLE <table> FORCE ROW LEVEL SECURITY`.
    - **Strict FORCE:** the policy applies to every role, including the migrator that owns the tables, and to `SECURITY DEFINER` functions. Backfills set the tenant per org. A migration that truly needs every org may lift FORCE and must restore it within the same migration.
      - **2026-11, #27:** the audit trigger's inserts into `audit_log` are forced too, so that escape hatch lifts and restores FORCE on `audit_log` as well as the source table. `migrate()` supplies `tactus.now`, so a migration never sets it; one that sets the tenant still clears it before it ends.
    - **Fail closed:** `tactus_org_id()` is `nullif(current_setting('tactus.org_id', true), '')::uuid`. With no tenant set, reads return no rows and writes fail the policy check. Nothing else raises, including on a pooled connection after the tenant's transaction ends.
    - **Default privileges:** tables the migrator creates in `public` grant `tactus_app` only `SELECT, INSERT, UPDATE, DELETE`.
    - `checkRolePosture()` and `checkRlsCoverage()` are the catalog checks. The harness runs the coverage check on the migrated template, so a tenant table without FORCE fails CI.
    - **Operator decision (2026-11-01, #116): JSONB filters scan within one org.** Under strict FORCE, Postgres applies a non-leakproof operator in a query only after the tenant policy, so it can never be an index condition. That covers jsonb `@>`, `->`, `->>`, and their kin, and only a superuser can mark a function `LEAKPROOF`. So a filter on a `custom` column reaches the org's rows through the `(org_id, id)` primary key and applies the operator as a filter: its cost scales with the org's size, never with the number of orgs. There's no `BYPASSRLS` role or `SECURITY DEFINER` search path to get around it. `customIndex()`'s GIN index on `(org_id, custom jsonb_path_ops)` is kept for later use. #38's `CustomField` audience operand and #32's custom-field filters inherit this.
  - The `person` table is global (cross-org identity) and sits outside tenant scope.
- **Hard rules, from day 1:**
  - Every tenant table has **`org_id` leading its primary key and indexes**.
  - IDs are **UUIDv7**; there are no sequences.
  - There are no cross-org joins on hot paths.

  These rules keep tenant sharding (Citus) and per-region deployment possible later.
- **Table conventions in code (2026-10-14, #26):** see [`packages/db/README.md`](../packages/db/README.md).
  - Tables are declared with `tenantTable()` or `globalTable()`.
    - `tenantTable()` adds `org_id` and `id`, keyed `(org_id, id)`.
    - `globalTable()` adds `id`.
  - Every column is wrapped in `dataClass()` (ADR-017). There's no default class.
  - `tenantForeignKey()` creates the composite `(org_id, x_id)` reference.
  - `globalForeignKey()` references global tables such as `person`.
  - `tenantIndex()` and `tenantUniqueIndex()` lead with `org_id`.
  - A schema test runs `checkSchema()` on every exported table. It also fails if the committed migrations are behind the schema.
- **IDs and Temporal mappings (2026-10, #100):** see [`packages/db/README.md`](../packages/db/README.md).
  - `uuidv7(clock)` makes IDs from the injected `Clock` (ADR-024) and 74 bits of `crypto.getRandomValues`. It has no monotonic counter, and there's no SQL or Drizzle default; the server assigns IDs explicitly.
  - Temporal columns are declared with `instant()` (`timestamptz`), `plainDateTime()` (`timestamp`), `plainDate()` (`date`), `plainTime()` (`time`), and `instantRange()` (`tstzrange`, as `{ from, to | null }`). `checkSchema()` rejects Drizzle's built-in `timestamp`, `date`, `time`, and `interval` columns.
  - Values finer than a microsecond are truncated toward the past on write, so round trips are deterministic and range bounds never move later.
  - Ranges are strict: only `[from,to)` and `[from,)` are written or read, and `empty`, other bound types, `±infinity`, and `to <= from` throw. Decoders reject anything non-canonical rather than coercing it.
- **Migrations (2026-10-14, #26):** Drizzle Kit generates SQL into `packages/db/migrations/`, and the generated files are committed.
  - `migrate(client, clock)` applies them with Drizzle's migrator, all pending migrations in one transaction. It records them in `drizzle.__drizzle_migrations`. Since #27 (2026-11) it also sets the session's `tactus.now` to `clock.now()` for the run, so rows a migration writes are audited at that instant. Since #114 (2026-11) it first brings graphile-worker's schema up to date, as the same login (ADR-005).
  - SQL that Drizzle can't express goes in custom migrations (`db:generate --custom`).
- **Audit trail:** Postgres triggers write to an append-only audit table, so every write is caught. The actor and request ID come from `SET LOCAL`.
  - **Built (2026-11, #27):** see "Audit trail" in [`packages/db/README.md`](../packages/db/README.md#audit-trail) and the matching note in ADR-022. The settings are above, including `tactus.now`. `checkAuditCoverage()` runs in CI against the migrated template, alongside `checkRlsCoverage()`.
- **Tenant addressing:** web URLs use a path slug (`/o/<slug>/…`), not a subdomain per org. One origin and one cookie, and it suits the native apps and cross-org calendar views.
  - **2026-11, #72 (S5).** The web resolves slugs against the signed-in person’s organization list. API requests use the organization ID (UUID).
  - **API (interview, 2026-11-01):** the API addresses an org by its UUID, `/api/v1/orgs/{orgId}/…`. Slugs are for web URLs only.

## ADR-005 Jobs: graphile-worker (Postgres-backed)

**2027-01-02.** [D20–21](decisions/2027-01-02-operator-decisions.md#operations-and-environments) require on-demand, fair batching for queued and scheduled work. Plan wakeups around bounded deadlines and urgent bypass. Measure worker and database wakeups separately. Keep idempotency and delivery-time checks through retries.

- **Built (2026-12-29, #139).** One notification cron fans out one tenant job per org per minute. The job runs the registered due-finders.
- **Jobs are enqueued in the same transaction as the data change** that triggers them. "Update RSVP + enqueue reminder + write audit row + queue webhook" commits or rolls back as one unit. No outbox relay is needed.
- Built-in cron runs reminder rules, digests, and reports.
- **Production:** a dedicated, always-on worker process.
  - **Interview (2026-11-01):** commands enqueue jobs in their own transaction (#28). The worker runs them with its own database role, `tactus_worker`, and jobs write as the `system` actor (ADR-004).
  - **Built (2026-11, #114):** enqueueing. Running jobs came with #156, below. See "Jobs" in [`packages/commands/README.md`](../packages/commands/README.md#jobs) and [`packages/db/README.md`](../packages/db/README.md#jobs).
    - **Schema:** `migrate()` brings graphile-worker's schema, `graphile_worker`, up to date as the migrator, before the Drizzle migrations, so a migration can refer to it. It then revokes the `EXECUTE` Postgres gives `PUBLIC` on its functions. `tactus_app` holds nothing in it: no `USAGE` on the schema, and nothing on its tables, sequences, or functions.
    - **`tactus_enqueue_job()`** is the app's one door into the queue. graphile-worker's `add_job()` needs its owner's privileges, so the wrapper is `SECURITY DEFINER`, owned by the migrator, with `search_path = ''` and every name schema-qualified; only `tactus_app` may execute it. It requires `tactus.now`, so only a command can enqueue, and it checks the task name, that the payload is a JSON object, and the job-key mode, with error messages that never include values.
    - **`run_at`** defaults to the command's instant (`tactus_now()`), never the database clock. The worker still compares `run_at` with the database clock when it picks jobs; that's graphile-worker's business (#156).
    - **Tasks and the envelope:** `defineTask()` checks a task's payload against the event payload rule (C2) when it's defined. `tx.enqueue()` stores a `JobEnvelope` (the tenant, the actor, the request ID, the source, and the payload), which records who caused the job, and a job never has more authority than its command's purpose.
    - `checkCommandLayer()` reports any drift in the wrapper's privileges or settings, and any privilege `tactus_app` gains in `graphile_worker`.
  - **Built (2026-11, #156):** running jobs. See "Jobs" in [`packages/commands/README.md`](../packages/commands/README.md#jobs) and "The worker" in [`apps/api/README.md`](../apps/api/README.md#the-worker).
    - **Entrypoint:** `apps/api/src/worker.ts`, from the API's image (ADR-002): `node dist/worker.js` runs until `SIGTERM` or `SIGINT`, then lets running jobs finish; `--once` processes the due jobs and exits.
    - **`tactus_worker`** has `USAGE` on `graphile_worker`; `SELECT, INSERT, UPDATE, DELETE` on its tables (only `SELECT` on `migrations`, so only `migrate()` changes the schema); `USAGE, SELECT` on its sequences; `EXECUTE` on its functions; default privileges for what graphile-worker adds later; and a policy on each table graphile-worker turns row level security on for, which would otherwise hide every row from it. It has nothing in `public`, and `CREATE` nowhere.
    - **Two pools:** graphile-worker's as `tactus_worker`, and commands' as `tactus_app`, so job writes get RLS, the audit trail, and the command layer.
    - **Jobs write as `system`,** with the purpose `job.<task>`, and only through commands that list it. The enqueuer is recorded, never used for authorization.
    - **Errors:** a failed job's `last_error` is the literal `job failed`, never the thrown message, which can quote `sensitive` values.
    - **Log adapter:** graphile-worker's messages and metadata quote errors and payloads, so only the level and scope label reach the log.
    - **Library clock:** graphile-worker times cron and backoff with its own timer and compares `run_at` with the database clock. Those reads are the library's; our code reads only the injected clock.
    - **A payload that fails to parse** is logged and completes without a retry, which couldn't fix it.
  - **Failed job retention (#180).** The daily `worker.dead_jobs` cron uses the existing `tactus_worker` pool for queue maintenance. It reports only the task and ID of each unlocked job with no attempts left. Graphile 0.18 advances `run_at` on failure (including the retry delay) and when it clears a stale lock after an interrupted attempt, which can leave `last_error` null. Reusing a job key can repeatedly advance `updated_at` on a dead job. When `last_error` is null or holds the worker’s fixed `job failed` marker, the cron therefore deletes reported jobs once `run_at` is over 30 days old. Other failures also require `updated_at` to be over 30 days old because manually failing a job can leave `run_at` unchanged. The marker comparison stays in SQL. Each batch reads `graphile_worker.jobs` and calls `complete_jobs` in a repeatable-read transaction so a concurrent retry survives.
- **Testbed:** run-once mode as a scheduled container job. It schedules no cron items: graphile-worker does that only in a long-running worker.

## ADR-006 No message bus or cache tier in v1
- **Reasons:**
  1. Enqueueing jobs inside the same transaction (ADR-005).
  2. **Cross-tenant leak risk.** Access depends on audience expressions and per-field visibility. A shared cache key that leaves out the viewer or org can leak data across tenants, and RLS can't catch it. AI-written code is prone to this class of bug.
  3. Load is small (ADR-007).
  4. Self-hosting stays simple: Postgres, object storage, and one app image.
- **Rules:**
  - Memoize per request only.
  - Never use a cross-request cache unless both the org and the viewer are part of its key.
- **Interfaces kept separate from their users from day 1:** `JobQueue`, `PubSub`, `RateLimiter`, `Cache`.
- **Built (2026-12-28, #142).** The API uses [`RateLimiter.consume(policy, subject, cost)`](../apps/api/src/rate-limit/index.ts). Each decision runs a short anonymous platform command against the audited global `rate_limit_bucket` table. The key combines the policy name and a hex HMAC-SHA256 of the subject. HKDF-SHA256 derives the HMAC key from `TACTUS_AUTH_SECRET` using the info string `tactus rate limit`. The limiter keeps no cross-request state in memory.
- **Add Valkey or NATS, behind those interfaces, when:**
  1. Rate limiting under abuse would add write load to Postgres. Cloudflare's edge rules come first.
  2. Live-update fan-out spans many pods or regions, or NOTIFY's commit lock shows up as contention.
  3. Profiling shows hot aggregates that are worth caching.

## ADR-007 Capacity model and tactics

**2026-12.** Build the synthetic `LOAD_SET` once and restore its data-only dump for each k6 run. See [Seeding](../packages/synthetic/README.md#seeding). Keep the fixed size distribution as the baseline. Record mixed `catalog` workloads separately so changes in membership and rehearsal density do not distort baseline comparisons (#42).

- **Load estimate:**

  | Assumption | Value |
  |---|---|
  | Orgs × members | 1,000 × 100 = 100k users |
  | Daily active | ~20% |
  | Requests per session | ~50 |
  | Evening window | ~4 hours |
  | **Average peak** | **~70 QPS** |
  | Bursts | ~500 QPS |
  | At 10k orgs | low thousands of QPS |

  Check-in is under 1 QPS per org.
- **Capacity:**
  - Excluding media, the working set (tens of GB at 1,000 orgs) fits in RAM, so **Postgres is effectively the cache**.
  - A 4-vCPU Postgres handles roughly 10k+ indexed reads/sec.
  - The API is stateless and scales horizontally.
- **Tactics:**
  - The SPA's static files are served from the CDN.
  - Media goes directly to and from R2 via presigned URLs and never passes through the API.
  - ICS feeds use per-user tokenized URLs with ETag/Cache-Control and are cached at the edge.
  - Public widgets are cached at the edge.
  - Use transaction pooling only for compatible queries. Keep direct connections for migrations, bootstrap and session-based listeners.
  - Better Auth's signed cookie cache for sessions.
  - Audience membership is precomputed into tables refreshed by jobs. Sends snapshot their recipients.
    - **Interview (2026-11-01):** the materialized membership answers only "now"; other instants are evaluated live. It's refreshed when a group is saved, by a debounced per-org job about 10 seconds after any other change, and hourly (domain model §5).
    - **2026-12-23 (#40):** built for expression groups (`audience_member`). A save refreshes its group in the same transaction. Any command that emits an event enqueues `audience.refresh_org` with one job key per org and `preserve_run_at`, so a burst runs once, 10 seconds after its first change. An hourly cron enqueues the same job for every org. A refresh writes only the difference.
  - Dashboards use materialized views; a read replica handles reports when needed.
  - Live views (kiosk, roster, availability matrix) use server-sent events fanned out from Postgres LISTEN/NOTIFY, one listener per pod.
- **SLO:** p95 < 200 ms on the RSVP, directory, and check-in paths.
- **Verification:** k6 load tests against a synthetic 1,000-org dataset.

## ADR-008 Postgres scale and HA path

**2027-01-02.** [D27–28](decisions/2027-01-02-operator-decisions.md#operations-and-environments) require machine-checked schema compatibility before deployment and rollback. Rehearse expand/contract in staging, keep the previous stable working and review compatibility retirement. Confine breaking experiments to disposable environments.


| Concern | Now | Later |
|---|---|---|
| Write scaling (one primary) | We need about 100× less than one large primary can handle | Partition by `org_id`, then shard by tenant with **Citus**; `person` becomes a reference table |
| Single point of failure | Verify Neon failover and recovery against the cutover requirements before going live (#92) | Revisit the plan or provider if availability targets exceed its capabilities |
| Major upgrades | Minutes of downtime in a maintenance window | Blue/green via logical replication |
| Heavy tenants | Separate API and worker pools; statement timeouts; per-tenant quotas | Read replica for reports and exports |
| Blast radius of migrations | Expand/contract migrations; rehearse on a prod-size synthetic snapshot in CI | Per-tenant feature flags |
| Overseas latency | Single US region. One API call per screen, plus local caching and immediate UI updates on the client. The org has a `home_region` field. | Region-pinned deployments with a globally replicated `person` table (also helps with EU data residency) |
| Search and analytics | Postgres full-text search; reports run on the live database | pg_duckdb or a separate search engine |

## ADR-009 Auth: Better Auth, inside the app
- Email one-time code or magic link as the **main login**, which suits low-tech members. Passkeys. Google sign-in, plus **Sign in with Apple** (required on iOS whenever social login is offered).
- **In-app account deletion** (an App Store requirement). Its semantics must follow product open gap 5, retention vs. erasure.
- Rejected: hosted identity services (Clerk, Auth0), because self-hosting must not depend on them.
- **Interview (2026-11-01, #71):**
  - Better Auth is wrapped as our own `/api/v1` operations. Its tables live in `public` and are audited like every other table.
  - **Passkeys (2026-12-29, #141).** Better Auth uses the hostname of `TACTUS_APP_ORIGIN` as `rpID` and checks the full configured origin. A fresh session is required to add a passkey. Registration requires a resident key and prefers user verification. Sign-in is usernameless and omits `allowCredentials`. The plugin verifies single-use challenges and updates the stored signature counter.
  - Its internal system-clock reads are a documented library exception to the `Clock` rule (ADR-024).
  - **Phase 0 accounts** are limited to the addresses in the `TACTUS_BOOTSTRAP_EMAILS` deployment setting.
  - Login codes are sent inline, in the request. The response-timing difference between known and unknown addresses is an accepted Phase 0 gap (ADR-029).
  - HumanCheck (ADR-028) on login waits for Phase 1.
  - **Org access needs the `login_access` PolicyBinding from Phase 0 on**, evaluated live for the one person through the audience compiler (domain model §1).
- **Email codes.** Only a provisioned `person.login_email` can receive a sign-in code. The nullable profile field `person.email` is for contact and can be shared. Neither its value nor a match on it grants access. The worker provisions missing logins with `person.create`. A request never provisions one.
- **First verification.** On proof of mailbox control, remove the person's unproven account links and revoke earlier sessions in the same transaction as verification and session creation. [ADR-022](#adr-022-time-axis-and-change-history-accepted-2026-10-10) defines the exception. Later sign-ins preserve existing links and sessions.

## ADR-010 Web: React + Vite SPA
- TanStack Router and TanStack Query; Tailwind + shadcn/ui.
- **Glide Data Grid** for admin bulk-edit grids. Everything else uses the purpose-built views listed in the product requirements.
- The SPA is served from the CDN.
- Rejected: Next.js and server components. SSR isn't needed behind a login, server components confuse agents, and a separate API keeps the public API honest.
- **Interview (2026-11-01, #70, #73):**
  - Light and dark themes, following the OS setting.
  - The attendance grid is a semantic HTML table, not Glide.
  - Lists page with ID-ordered cursors (ADR-028) and sort on the client.
- **Built (2026-11, #70):** routes are code-based (no generated route tree); FormatJS (`react-intl`); end-to-end tests run in Chromium only in Phase 0; system fonts, no web fonts; light and dark follow `prefers-color-scheme`, with no toggle yet. See [`apps/web`](../apps/web/README.md).

## ADR-011 Native: Expo (React Native)
- Expo Router; EAS Build and Submit; `expo-notifications`, `expo-audio`, `expo-camera`.
- **Native scope is member flows only**: calendar/RSVP, directory, music player with offline mode, check-in, push, recording capture.
- Admin work happens on the web; the apps deep-link to it.
- **Every member flow also works on the web** (product open gap 9).
- **Push:** the Expo push service, which forwards to APNs/FCM. The adapter also allows calling APNs/FCM directly, for self-hosters.
- **Timeline:** store-listed apps at cutover, with TestFlight and Play beta builds in the hands of Cantori members by about summer 2027, using a throwaway org seeded from an import (ADR-024).
- **Apple requirements:** in-app account deletion, Sign in with Apple, privacy labels.
- **Rejected:**
  - **Capacitor:** it can pass review, but has a webview feel and weaker background audio.
  - **Flutter:** see ADR-001.

## ADR-012 Email: Amazon SES with per-tenant isolation from day 1

**2027-01-02.** [D25–26](decisions/2027-01-02-operator-decisions.md#operations-and-environments) add an independent operator allowlist for every staging recipient, including platform mail. Combine it with evaluation and transport restrictions at delivery. Previews capture everything.

- **Isolation:** one SES tenant per org, each with its own configuration set and reputation policy. Transactional and list mail go in separate configuration sets. Verify the limits of SES's 2025 tenant features.
- **Adapter:** `MailProvider`, implemented by SES and by SMTP (the self-host default).
  - **SES adapter (interview, 2026-11-01, #66):** it signs requests with `aws4fetch` and builds raw MIME itself. It authenticates with a static IAM key limited to `ses:SendEmail`, read from Secret Manager. SES tenants and configuration sets are named by convention and created by OpenTofu (ADR-019). Revisit both before self-serve signup.
  - **SES infrastructure (interview, 2026-11-01):** OpenTofu manages the domain identity, DKIM, SPF, and DMARC on the mail subdomain, the per-org tenants and configuration sets, and the event destinations. Real sending in staging and production depends on it; the adapter's code doesn't.
  - **SES identity layout (2026-11, #155).** Each org listed in `environments.json` gets its own `<slug>.<mailDomain>` identity for strict DKIM alignment, a tenant and a transactional configuration set. Platform mail uses the environment identity and its own set without a tenant. The design routes failures to an unsubscribed SNS topic until #89 and metrics to CloudWatch. Account-level bounce and complaint suppression and an environment-specific send-only IAM user are prerequisites for rollout. The [offline proposal](../infra/README.md#ses) leaves sending disabled.
  - **Mail package (2026-11, #66):** see [`packages/mail/README.md`](../packages/mail/README.md).
    - **2026-11, #60.** `MailProvider` is a plain transport. The composition root wraps it in the evaluation gate for org mail and `platformOnly()` for platform mail.
    - One raw MIME builder (nodemailer's `MailComposer`) serves both transports.
    - Tenants and configuration sets are named `<prefix>-org-<orgId>` and `<prefix>-org-<orgId>-tx`, and `<prefix>-platform-tx` for platform mail, and OpenTofu creates them (ADR-019). `sesNames()` is the one definition.
    - SES requests are signed with `aws4fetch` and sent through the guarded HTTP client (ADR-021), though an operator-configured endpoint doesn't require it.
    - **Credentials:** a static IAM key limited to `ses:SendEmail`, from Secret Manager; an SMTP password comes from configuration the same way. Neither is ever logged or put in an error.
- **Domains:**
  - **Platform domain:** `jointactus.com`, registered at Cloudflare Registrar on 2026-10-11 (its zone is on Cloudflare, per ADR-013). It serves both the app and all mail. Org list addresses use per-org subdomains: `<list>@<org>.lists.jointactus.com`.
    - **Locked down now (interview, 2026-11-01):** until it sends mail, it publishes a null MX, SPF `-all`, and DMARC `p=reject`.
  - **Bring-your-own-domain** comes later. `lists.cantorinewyork.com` is the first dogfood. Never send from the root of `cantorinewyork.com`.
  - **Testbed mail** goes only from the operator's personal-project domains, so experiments can't damage a reputation that matters.
- **Compliance:**
  - SPF, DKIM, and DMARC aligned.
  - **From rewriting** ("Alice via Sopranos"). Passing members' Gmail From addresses through would fail DMARC.
  - **One-click List-Unsubscribe** (Gmail/Yahoo bulk-sender rules).
  - Bounce and complaint events feed a **suppression list**.
  - **Per-org circuit breakers** trip well below SES's account-level limits (5% bounce, 0.1% complaint), so one bad tenant can't pause the whole account.
- **Inbound:** SES receipt rules, then a webhook to the app, which handles list replies, threading, and archives. Check that inbound is available in the chosen region.
- **Launch task (#77).** Apply when consent, unsubscribe, bounce and complaint suppression, per-org limits, circuit breakers and abuse response are demonstrable. Production access and permission to send member mail are separate.
- **Cost estimates** (assuming ~50 messages per member per month):

  | Provider | Cantori (~5k/mo) | 100 orgs (~400k/mo) | 1,000 orgs (~4M/mo) | Inbox placement (gut) |
  |---|---|---|---|---|
  | **SES** | <$1 | ~$40 | ~$400 | 90s%, a little noisier on shared IPs |
  | Postmark | ~$15 | ~$300 | ~$2k | high 90s% |
  | Mailgun / Resend | ~$20–35 | ~$300 | ~$2–3k | 80s–90s% |
  | Self-hosted MTA | ~$10 | ~$50 | ~$200 | 50–90% while new IPs warm up |

  Once SPF, DKIM, and DMARC are aligned, inbox placement mostly depends on *our domain's* reputation and complaint rate. **The real risk is account suspension and one tenant damaging the others**, not baseline placement.
- **Alternatives:**
  - **Postmark:** the runner-up. About 10× the cost, and it's unconfirmed whether its acceptable-use policy allows reply-all discussion lists.
  - **Self-hosted MTA:** rejected.

## ADR-013 Object storage, CDN, DNS: Cloudflare (R2 + CDN + DNS)
- **Zone management (2026-11, #43, #151).** Store `CLOUDFLARE_API_TOKEN` as a GitHub environment secret scoped to `jointactus.com`. The proposed production Plan environment (`infra-plan-production`) reads the zone, DNS, and settings. Apply (`infra-production`) reads the zone and edits DNS, settings, and DNSSEC. Neither token grants account access. Keep R2 and Workers permissions separate. The apex mail policy is null MX, SPF `-all`, and strict DMARC rejection. #155 owns later changes for SES.
- **Why R2: zero egress fees.**

  | Assumption | Value |
  |---|---|
  | Downloads per member per production cycle (tracks, recordings, PDFs) | ~200 MB |
  | 1,000 orgs | ~20 TB per cycle, ~5–7 TB/month |
  | GCS/S3 egress for that | ~$1.6–2.4k per cycle |
  | CloudFront beyond its free 1 TB/month | ~$400–500/month |
  | R2 egress | **$0**; storage ~$0.015/GB-month plus per-operation fees |

- **Why the hyperscalers don't match it:** egress is both lock-in and profit for them. Their answers are CloudFront's free 1 TB, negotiated private pricing, and free egress only when migrating out entirely. Oracle Cloud (10 TB/month free) is the outlier.
- **DNS:** Cloudflare DNS (free). R2 custom domains require the zone to be on Cloudflare.
- **Access:** the API talks to storage only through the **S3 API** adapter. Copyrighted, member-only files are served via **short-lived presigned URLs**; since egress is free either way, edge caching is only a speed optimization. A Cloudflare Worker that checks a signed token can add caching later.
- **Object storage (2026-11, #150).** The same adapter uses the AWS SDK for JavaScript (`@aws-sdk/client-s3` and `@aws-sdk/lib-storage`) for R2 and local Garage. Only the operator configures the endpoint (ADR-021, S4). Imports and media use separate buckets. Keys and object contents stay out of logs.
- **R2 credentials** are static API tokens, kept in Secret Manager and rotated.
  - **Bucket scopes (2026-11, #47, I4).** The operator follows the [minting and rotation runbook](../infra/README.md#r2-and-import-credentials) to create separate Object Read & Write tokens per environment. The API gets media only. The worker gets imports and media. [D19](decisions/2027-01-02-operator-decisions.md#operations-and-environments) reserves account-wide R2 administration for the production-approved workflow, including provisioning staging buckets. Plan requires its own read-only token (ADR-019). The offline proposal leaves activation and access grants for operator review.
- **Edge (interview, 2026-11-01):** a Cloudflare Worker serves the SPA and routes `/api` to Cloud Run (ADR-028).
- **Account (2026-10-11):** Tactus shares the operator's existing personal Cloudflare account (which has MFA on) with his personal domains. Separation comes from token scoping, not separate accounts:
  - Scope zone tokens to `jointactus.com` and all other tokens to the specific Tactus resources they need. The exception is R2 infrastructure access, whose account-wide scope includes unrelated buckets. The Global API Key is never used.
  - Billing is shared for now. The platform cost page (ADR-031) separates out the Tactus line items.
  - **At handover** to the Tactus legal entity (ADR-034), either the personal domains move out of the account or `jointactus.com` moves to the entity's account.
- **Self-host / local dev:** Garage or SeaweedFS. (MinIO's free edition has been scaled back; verify before using it.)

<a id="adr-014-hosting-gcp-cloud-run--cloud-sql"></a>

## ADR-014 Hosting: Cloud Run + Neon Postgres

**2027-01-02.** [D07](decisions/2027-01-02-operator-decisions.md#infrastructure-and-releases) requires an evidence and cost comparison before switching if Neon Free falls short. [D20–21 and D30](decisions/2027-01-02-operator-decisions.md#operations-and-environments) cover on-demand worker capacity and priority admission across all development workloads within the combined budget.

- **Operator decision (2026-12-24, #123).** Neon Postgres 17 is the default for every hosted environment, including production. Reconsider the plan or provider if measured capacity, availability, recovery, privacy or cost requirements exceed what Neon offers. There is no scheduled migration at cutover.
  - The [offline runtime proposal](../infra/README.md#runtime) keeps both environments disabled. Review each activation and its projected costs separately. #43 and #44 provision no database. #45 must execute bootstrap, gated migrations and posture checks inside Cloud Run. Keep hosted database connections and credentials off the CI runner.
  - Start locally with Compose. When a shared database is needed, provision Neon Free near Cloud Run (`us-east1`), using a dedicated project per environment. Keep previews separate (#152).
  - Deploy the API on Cloud Run. Start with zero minimum instances and a worker pool scaled to zero. Before relying on background jobs, arrange worker capacity and verify retry and scheduling behavior. A stopped worker cannot process jobs.
  - Verify TLS and isolate role credentials in Secret Manager. Use direct connections for bootstrap and migrations. Test autosuspend with the actual worker, listeners and health checks.
  - Before importing real data, demonstrate the controls in ADR-021, including recovery and audit coverage. If the free plan falls short, present the gap and cost to the operator before upgrading.
- **Why Cloud Run:** an HTTPS service is **one resource** with built-in TLS, autoscaling, revisions, and traffic splitting. It scales to zero, and it uses the open Knative service API.
  - The ECS Fargate equivalent needs a cluster, task definition, service, load balancer + listener + target group, certificate, security groups, a VPC with subnets, and either a NAT gateway or public IPv4 addresses. That's more infrastructure code for agents to get wrong.
- **Cloud Run caveats:**
  - Measure cold starts before paying for a warm instance.
  - CPU is throttled between requests, so the worker belongs in a worker pool.
  - Server-sent event connections count as long-running requests.
- **Development budget (#76).** Keep staging and production together within $10/month before promotional credits. Include storage, backups, image retention, network transfer and any paid database features. Estimate costs before enabling each environment. Get operator approval for paid upgrades, always-on capacity or an increase to the target.
  - The combined GCP budget sends alerts. The $3 staging and $7 production caps apply only to Cloud Run. Track other services and Neon separately. Assume no welcome credit.
- **Alternatives considered:**
  - **AWS:** Fargate with RDS adds operational work. Re-evaluate total cost, including any confirmed nonprofit credits, if the current design no longer meets requirements.
  - **Others:** Azure (Blob has no S3 API), DigitalOcean, Fly.io, Render, Hetzner.
- **Rejected for v1: Kubernetes.** It adds significant complexity, and it can't host the whole product anyway (outbound mail, push, and iOS builds stay external). Reopen only if multi-pod operations demand it.
- **Lock-in check:**
  - **App code:** essentially cloud-agnostic. The service listens on `$PORT`; storage uses the S3 API; the database is a plain Postgres connection string; logs go to stdout via OpenTelemetry. Only the mail adapter (SES tenants) is vendor-specific.
  - **Infrastructure:** about 500–1,000 lines of OpenTofu plus CI workflows, rewritten if we change clouds. Moving to AWS later is roughly a weekend.

## ADR-015 Environments

**2027-01-02.** [D22–25 and D29](decisions/2027-01-02-operator-decisions.md#operations-and-environments) restrict previews and their inboxes at a trusted boundary, outside PR code. Automatically select eligible user-facing changes and allow other eligible previews on demand. Revoke single-PR review links on closure. Keep pinned candidates separate from shared staging, previews and the public demo.


| Env | Where | Data | Purpose |
|---|---|---|---|
| **Local** | Operator's homelab: a Proxmox VM running the Docker Compose file of ADR-016 (API, worker, web, Postgres, Garage, **Mailpit** to capture mail). Cloudflare Tunnel provides remote access. | Synthetic | Fast loop for the core app (not the whole product), self-host validation, k6 load tests |
| **PR preview** | Each eligible PR gets a revision tag on the shared `tactus-preview` Cloud Run service in the staging project and an isolated Neon branch | Fictional profiles (ADR-024) | Agent PR review and screenshots |
| **Pinned candidate** | Isolated, expiring, renewable pin to a verified digest, subject to budget | Separate synthetic database | Extended evaluation while staging advances |
| **Staging** | Cloud Run + isolated Neon Postgres | Synthetic only | Matches production; migration rehearsal |
| **Production** | Cloud Run + dedicated Neon Postgres | Synthetic until #83, then real | Cantori's `evaluation` org (Phase 0), then all tenants |

- **Operator-led inspection (2026-12-24, #129).** The operator may explicitly authorize an interactive Codex session to inspect real member data for a specific task. The operator signs in directly. Keep passwords, session tokens and other credentials out of prompts, captures and logs. Limit the inspection to the approved task and close the browser session afterward.
- Keep any necessary working files private, temporary and outside repositories. Delete them after inspection. Only synthetic examples may enter tests or fixtures. Keep real member data out of repositories, GitHub issues, PRs, CI, previews, staging and the homelab. Unattended agents have no access by default. This exception does not authorize an import into Tactus or change the production requirements for #83.
- Agents (e.g., the Copilot coding agent) build and test in their own environments, using Testcontainers. They don't need homelab access.
- **PR previews (interview, 2026-11-01, #46).** The [offline proposal](../infra/README.md#pr-previews) keeps `tactus-preview` separate from the staging API. No root calls the module and rollout requires separate operator approval. The service would use a runtime account with no roles and share a three-instance cap across preview revisions. Require independent gateway authorization and direct-origin denial before rollout.
  - A future workflow on `main` would use `workflow_run` to accept successful same-repository PR builds only. Each deployment would reset the PR's Neon branch and seed synthetic data through the guarded seed CLI packaged in the production image.
  - **Dev mail (interview, 2026-11-01):** previews send no real mail. A preview-only transport stores platform mail (e.g., sign-in codes) in a preview-only table, shown at `/dev/mail`. It's enabled only when `TACTUS_ENV=preview`, and in that mode the app refuses to start if the database holds any non-synthetic or `live` org.
  - **2026-12-29, #124, K16.** [Preview mail](../apps/api/README.md#preview-mail-inactive) requires explicit preview and dev settings and separate admin setup outside migrations. The API checks synthetic evaluation orgs and isolated storage before listening, sending or serving a page. Only provisioned synthetic login addresses can appear as hints. Deployment remains inactive.

## ADR-016 Self-host artifact
- **Docker Compose stack:** app, worker, Postgres, Garage, Caddy. Built from the same images as production.
  - **2026-11, #24:** #49 builds the Compose app and worker from the root `Dockerfile`, the one production uses.
  - **2026-11, #49** — [The core stack](../deploy/compose/README.md) provisions Postgres and Garage before the API and worker start. Caddy publishes only on loopback. The development override adds Mailpit. Full CI (ADR-020) boots the stack twice on the same volumes.
  - Until the web app exists (#70), Caddy serves a placeholder page (interview, 2026-11-01).
- **Open defaults for each adapter:** SMTP for mail, S3 API for storage, and Expo push or direct APNs/FCM.
- CI boots the Compose stack and runs smoke tests on every release, so the self-host exit can't quietly rot.
- **Documented self-hosting** is part of the trust pitch (open gap 7).

## ADR-017 Data classification and GDPR baseline (revised 2026-10-10)
- **Principle:** do what GDPR requires and no more privacy engineering than that. Put the security effort into **preventing compromise of the app server** (ADR-021). A compromised app server exposes everything, field-level crypto or not.
- **No application-level field encryption.**
  - Rely on the default encryption at rest (Neon, backups, R2) plus TLS.
  - GDPR Art. 32 is risk-based: it lists encryption as an *example* measure, not a mandate.
  - Field-level encryption would also break queries, audience expressions, and RLS predicates.
  - So there's no KMS, no per-org data keys, and no logging of individual decrypts. The change audit trail (product decision 8) stays.
- **Data class on every field:** each column and custom field declares `directory`, `personal`, or `sensitive` in the schema metadata. That one setting drives default visibility, export, erasure, retention, and whether the value may appear in logs, error reports, or notification bodies.

  | Class | Examples | Defaults |
  |---|---|---|
  | `directory` | name, section, photo, pronouns | Visible to org members; queryable |
  | `personal` | email, phone, address, birthday | Per-field visibility set by the person; queryable |
  | `sensitive` | emergency contacts, health/medical notes (GDPR Art. 9), government ID numbers, admin private notes, escalation-case notes | Visible only to roles with the field's area's `read_sensitive` (`org_admin` by default; see below); **never** in logs, Sentry, emails, or push notifications; excluded from search |

  - **Interview (2026-11-01):**
    - "Admins only" is refined to **per area, by role**: each `sensitive` column belongs to one area (ADR-028), and reading or writing it needs that area's `read_sensitive`. `org_admin` holds it for every area. The role matrix is in domain model §5.
    - **#159 (2026-12).** [`SENSITIVE_COLUMN_AREAS`](../packages/domain/src/permissions.ts) assigns each sensitive SQL column to one area (domain model §5, invariant 51). Check `attendance:read_sensitive` on the affected person for attendance notes and leave reasons, and `auditions:read_sensitive` for audition notes. Audit rows use `admin`, including global audit rows whose SQL privileges remain separate.
    - **#161 (2026-12).** Command checks include explicit note removals and the custom keys supplied or removed on each entity. A person may supply their own leave reason. Acting for someone else requires the applicable sensitive grant as well as write access.
    - Until per-field visibility exists, personal profile fields require `admin:read` (W6). Sensitive custom fields on OrgPerson, Production and Event require `people:read_sensitive` and remain admin-only (C11).
- **GDPR must-haves (all cheap):**
  - **Lawful basis for each purpose.** Health data (Art. 9) requires **explicit consent**, recorded with a timestamp.
  - **Minimization and storage limitation:** passport and ID numbers are **never stored on the profile**. They're collected per tour through a tour-scoped form and **automatically purged** a set number of days after the tour.
  - **Data-subject rights:**
    - **Access and portability:** a self-service JSON export.
    - **Rectification:** members edit their own data.
    - **Erasure:** semantics per product open gap 5.
  - **Processors:**
    - Data processing agreements (DPAs) with GCP, Cloudflare, AWS, and Sentry.
    - A published sub-processor list.
    - A DPA that Tactus offers to orgs.
  - **Paperwork:** records of processing, a privacy policy, and a **72-hour breach-notification runbook**.
  - **Org purge:** hard-delete, then monitor actual backup expiry. Lock nightly dumps for 35 days, schedule deletion at age 36 days and disable versioning and soft delete.
- **Ships at cutover:** all three data classes, including medical notes and emergency contacts. The tour-scoped ID form ships with the forms feature.

## ADR-021 Security: prevent app-server compromise

**2027-01-02.** [D18–19 and D23–25](decisions/2027-01-02-operator-decisions.md#operations-and-environments) require approval for sensitive, destructive, cost-increasing or unclassified infrastructure changes. Keep preview bearer grants away from PR code, credentials and logs. Guard all origins. Enforce staging recipient restrictions independently of tenant settings.


Before the API listens, it opens a connection from its application pool and calls `checkRolePosture(client, 'app')`. Any finding stops startup. The worker checks both of its roles separately.
The app server, and the credentials it holds, can read every tenant. It is the crown jewel.

Likely attack vectors for this project, most likely first:
1. **Supply chain:** npm packages, GitHub Actions, base images.
2. **The CI/CD and agent pipeline:** a malicious or confused PR, or prompt injection reaching the coding agent through issue text or dependency content.
3. **Bugs in AI-written code:**
   - **Cross-tenant data access:** a request in one org reading another org's records.
   - **SQL injection in the audience compiler.**
   - **Server-side request forgery (SSRF):** tricking our outbound HTTP calls into hitting internal addresses, especially the cloud **metadata server**, which hands out service-account tokens.
   - **Stored XSS** via rich text or inbound email HTML.
4. **Parsers of untrusted files:** PDF, audio, and MIME email.
5. **Theft of the operator's credentials.**

**Controls:**
- **Supply chain:**
  - pnpm with a committed lockfile.
  - Dependency install scripts disabled except for an allowlist.
  - A `minimumReleaseAge` delay of 7 days on new package versions; Renovate uses the same delay. Exemptions name exact versions, never whole packages.
  - **New dependencies need written justification in the PR.**
  - **License allowlist (interview, 2026-11-01):** dependencies must be permissive, MPL, LGPL, GPL-3, or AGPL-3 licensed.
  - GitHub Actions pinned to commit SHAs.
  - Minimal (distroless) container images, running as non-root with a read-only filesystem.
  - Image scanning and an SBOM for each image.
    - **Interview (2026-11-01):** Grype fails the build on **every** High-or-above finding, fixable or not. Unfixable base-image CVEs go in a documented exceptions file that the operator reviews. Provenance and SBOM attestations start once the repo is public (#98).
    - **Built (2026-11, #24):** see [`apps/api/README.md`](../apps/api/README.md#container-image).
      - **Base images:** `node:26-trixie-slim` builds and `gcr.io/distroless/nodejs26-debian13:nonroot` runs, both pinned by digest. The runtime has no shell or package manager.
      - **Non-root:** the process is UID 65532. The files are root-owned, so it can't change its own code.
      - **Read-only:** CI proves the image serves requests under `docker run --read-only`, with no tmpfs. Cloud Run, as far as we know, can't enforce a read-only root filesystem, so there file ownership is what protects the code.
      - **SBOM:** Syft writes SPDX JSON from the OCI archive, the same archive that's promoted.
      - **Gate:** Grype scans that SBOM and fails on every High-or-above finding, with two exceptions: `deb` findings below Critical with no fix in this Debian release yet, which Grype calls `wont-fix` (operator decision, 2026-12-24), and reviewed `.grype.yaml` entries for one vulnerability and one package, until their review-by date.
      - **Rescan and release VEX:** `image-rescan.yml` runs nightly on `main` and on each published release. It uploads every finding to code scanning, with no ignore rules, then runs the same gate. A release scans the archive CI built for that commit, and gets an OpenVEX document that lists the ignored `deb` findings as `under_investigation`.
- **Pipeline:**
  - Protect `main` with GitHub PRs and required checks. Review the exact candidate independently before merge (ADR-020, #200). Repeat checks and review when the head changes. Review code that controls CI execution, dependencies, data exposure and permissions before exposing it to privileged jobs. Test changes to safeguards against both allowed and denied cases.
  - Isolate workers from the trusted publisher and its credentials. A separate publishing identity alone cannot prove worker isolation. Keep production release controls separate from permission to merge. Before first import (#83), resolve any findings that affect release safety under #2, verify isolation and obtain explicit operator approval for deployment.
  - Agent environments hold no staging or production secrets.
  - Production deploys go through a GitHub Environment that requires approval.
  - Workload Identity Federation is scoped to `main` plus that environment.
  - Secret scanning with push protection; CodeQL and dependency review are required checks, and Semgrep is advisory.
    - **Built (2026-12-23, #19):** `.github/workflows/code-scanning.yml`. The checks to require (#74) are `codeql (javascript-typescript)`, `codeql (actions)`, and `dependency-review`.
    - **CodeQL** runs the `security-extended` suite on PRs, pushes to `main`, and weekly, over everything but tests and dot-directories. `scripts/check-sarif.ts` fails on any error or warning, and on a report that doesn't prove a scan ran. Only an entry in `.github/code-scanning-exceptions.json` accepts findings: `ruleId`, exact `path`, `count`, and `reason`. Inline suppressions and dismissed alerts don't count. A stale entry fails `main` and the weekly run, not PRs.
    - **Dependency review** fails a PR at `high` severity in any scope, or on a license outside the AGPL-3.0-compatible list in `.github/dependency-review-config.yml`.
    - **Semgrep is advisory (changed 2026-12-23; it was to be required).** It runs weekly (`p/typescript`, `p/security-audit`, `p/github-actions`) and reports to the code-scanning page. Its registry rules aren't versioned, so as a required check an upstream change could block every PR, and ESLint already bans raw HTML in `apps/web`.
- **Least privilege at runtime:**
  - **GCP identities (2026-11, #44).** Each environment gives `tactus-api`, `tactus-worker`, `tactus-migrator` and `tactus-db-admin` [per-secret access](../infra/README.md#service-accounts-and-secrets). Database secrets contain full connection URLs. Only the admin job can read all four. The worker uses both application and worker URLs. `tactus-media` has no grants.
  - `tactus-deployer` can write to that project's image repository and has `actAs` only on those first four service accounts. Treat deployment as database-equivalent. WIF restricts impersonation to `main` in the matching GitHub Environment, with operator approval for production.
  - Database roles:
    - The `app` role owns no tables and doesn't have `BYPASSRLS`, so RLS always applies to it (`FORCE ROW LEVEL SECURITY` on every tenant table).
    - The `migrator` role is used only by the deploy job.
    - **Interview (2026-11-01):** the worker gets its own database role, `tactus_worker` (ADR-005). Only the migrator writes `platform_operator` (domain model §1), and only the migrator can delete `audit_log` rows, for the wipe of an evaluation org (ADR-022).
    - **Defined (2026-10, #21):** see [`packages/db/README.md`](../packages/db/README.md#row-level-security) and ADR-004.
      - databases are created by `bootstrapDatabase()` (#49).
      - **Roles:** `bootstrapRoles()` creates `tactus_app`, `tactus_migrator`, and (2026-11, #156) `tactus_worker`, or corrects them, as `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`, members of nothing. It sends only a SCRAM-SHA-256 verifier it computes itself, never the cleartext password, so passwords can't reach the server's statement or error logs. Role DDL can't take bound parameters, so it escapes the name and verifier with `pg`'s helpers. On Neon, bootstrap over SQL and verify the resulting role memberships and privileges before migration.
      - **Strict FORCE:** every tenant table forces RLS, so the policy also binds the migrator and its `SECURITY DEFINER` functions; the migrator gets no permissive policy. Backfills set the tenant per org. A migration that truly needs every org may turn FORCE off and back on within itself.
        - **2026-11, #27:** that includes the audit trigger, which is a `SECURITY DEFINER` function owned by the migrator, writing to the forced `audit_log`. So a cross-org backfill turns FORCE off and back on for `audit_log` as well as its source table; otherwise its first audit row for another org fails with `42501`. `checkRlsCoverage()` reports either table left unforced.
      - **Fail closed:** with no tenant set, reads return no rows and writes fail with `42501`.
      - **Default privileges:** `tactus_app` gets `SELECT, INSERT, UPDATE, DELETE` on tables the migrator creates in `public`, never `TRUNCATE` (which ignores RLS), `REFERENCES`, or `TRIGGER`. `CREATE` on `public` is revoked from `PUBLIC`, and the migration fails if the revoke didn't take, as in a database upgraded from before PG15.
      - **Checks:** `checkRolePosture()` reports a connected role that's a superuser, has `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, or `REPLICATION`, is a member of any role, isn't the expected role, or (for the app and worker roles) owns anything. The API and worker check their roles at startup. `checkRlsCoverage()` reports a tenant table without enabled and forced RLS and the exact `tenant_isolation` policy, any other permissive policy on one, any `TRUNCATE`, `REFERENCES`, `TRIGGER`, or `MAINTAIN` held by `tactus_app`, `CREATE` it holds on a schema or the database, and anything `tactus_app` owns. It runs in CI against the migrated template.
      - **Deployment checks (2026-12, #45).** The [migration program](../apps/api/README.md#deployment-migrations) checks `tactus_migrator` posture on its own connection before migration. After commit, `checkRlsCoverage()` and `checkAuditCoverage()` must pass on that database. Any failure exits nonzero and must block promotion.
      - **Limit:** RLS catches buggy queries, not a compromised app process, which could set a different `tactus.org_id` itself. App-level checks and the cross-tenant tests (#22) remain the first line.
  - Secrets live in Secret Manager.
- **App-level defenses:**
  - Zod validation at every boundary.
  - All queries use bound parameters. **The audience compiler emits SQL from a typed syntax tree, never by concatenating strings,** and is fuzz-tested.
    - **Built (2026-11, #38):** the compiler uses Drizzle templates and shared query builders only; its unused `tactus/no-raw-sql` exception is removed with operator approval. Each table reference explicitly filters the tenant on top of RLS. The operator approved binding the same tenant ID at each occurrence (rather than reusing a fixed `$1`), preserving safe composition of the exported Drizzle query. SQL snapshots and literal-invariance tests cover the compiler core; the independent fuzz suite follows in #39.
  - **Automated cross-tenant tests**, generated from the OpenAPI spec: every endpoint, called while signed in to org A for an org-B resource, must return 404. That includes an org-B ID in the request body (interview, 2026-11-01).
    - **Built (2026-12, #22).** [`cross-tenant.test.ts`](../apps/api/src/cross-tenant/cross-tenant.test.ts) uses the [registry](../apps/api/src/cross-tenant/) to test a successful control, foreign orgs, all and individual foreign path and query IDs, and foreign body references. It compares rejections with the unknown-route 404, scans responses for leaks and checks both orgs' audit counts on rejected mutations. Tests also check exemptions and compare the registered API handlers against the spec.
  - Outbound HTTP to any URL that comes from a tenant, a third party, or an import (webhooks, embeds, importers) goes through **one guarded client that blocks private, link-local, and metadata-server addresses**.
    - **Interview (2026-11-01):** this narrows the earlier "all outbound HTTP". Endpoints the operator configures for infrastructure (SES, S3/R2, SMTP, the Secret Manager SDK) are exempt. The guard (`packages/http-guard`) is built on `undici`.
    - **Lint side:** `tactus/no-raw-http` gets an allowlist of the operator-configured infrastructure SDK modules. Review each entry against the endpoint trust boundary (ADR-020).
    - **2026-12-29, #148 (S4).** The operator-approved `tactus/no-raw-http` exception for [`apps/edge/src/proxy.ts`](../apps/edge/src/proxy.ts) covers only `/api/*` forwarding to the configured HTTPS API origin. Clients supply the path and query. The proxy returns redirects without following them.
    - **2026-12-29, #147 (S4).** The only additional edge exception is [`apps/edge/src/sentry-tunnel.ts`](../apps/edge/src/sentry-tunnel.ts). The operator-configured HTTPS ingest binding supplies the entire destination. The tunnel rejects malformed envelopes, limits input to 200 KiB and never follows redirects. Both lint passes still check every other edge file.
    - **Built (2026-11, #20):** see [`packages/http-guard/README.md`](../packages/http-guard/README.md).
      - On every hop: `https:` only, no userinfo, no local or single-label host names, and every resolved address public. IPv4 has a blocklist; IPv6 allows only global unicast minus special ranges, and blocks every form that embeds an IPv4 address.
      - `undici`, with the socket's DNS lookup pinned to the vetted addresses, so DNS rebinding fails. Environment proxies are ignored. Total time, connect time, decoded response size, and redirects are bounded, and errors carry only the origin.
      - Loopback access for tests is in a separate entry point, `@tactus/http-guard/testing`, which lint bans outside tests.
      - **2026-11, #50:** `@sentry/node` is in `infrastructureModules`, for the files that start and report to Sentry. Its transport to the operator's DSN is an infrastructure endpoint (S4), so it doesn't go through the guard.
      - The `no-raw-http` override narrows from the whole package to `packages/http-guard/src/transport.ts`, and the rule now also reports network SDKs not listed in `infrastructureModules`.
  - **Lint enforces the hard rules (2026-10-11, #13):** `tactus/no-system-clock`, `no-date`, `no-raw-http`, and `no-raw-sql`. Since 2026-10-31 (#23), core `no-console` is also a hard rule, so runtime output goes through the redacting logger (ADR-017). It's off only for `scripts/` and `tooling/`. Path exceptions live only in the root `eslint.config.js`. A second lint pass runs with `--no-inline-config`, so no comment can turn these rules off, and `tactus/no-disable` reports every comment that tries.
    - **Interview (2026-11-01):** the `packages/audience` exemption from `no-raw-sql` is removed (#38), since the compiler builds bound Drizzle `SQL` and never needs `sql.raw()`.
    - **Built (2026-11, #163):** `tactus/no-dynamic-error-message` is a hard rule too, in both passes: error messages must be literals, and values go in properties where redaction sees them (ADR-018). It's off only for `scripts/`, `tooling/`, `packages/test-db`, tests, fixtures, and `src/testing.ts` entry points.
  - Rich text and inbound HTML are sanitized on the server.
  - Strict Content Security Policy; HttpOnly + SameSite cookies; CSRF protection.
    - **Interview (2026-11-01):** the CSP enforces Trusted Types from the start, with a strict `style-src 'self'`. The SPA's headers are a `_headers` file generated from one module. The session cookie uses the `__Host-` prefix.
  - Rate limits on authentication.
  - Every "view as" / impersonation session is audited.
- **Isolate parsers of untrusted files:** transcoding, PDF processing, and attachment handling run as a separate job. It has its own service account, R2 access limited to specific paths, and **no database credentials**.
- **Operator access:**
  - Require MFA on every Tactus operator account (#2), including Neon, Google, GitHub, AWS and Cloudflare. Use a hardware security key or passkey where supported. Prefer passkeys over push notifications and authenticator codes. Synced passkeys are acceptable when the provider supports them and the password manager is strongly secured.
  - No standing human access to the production database. Record approval, identity, time and revocation for temporary emergency access. Test that the operator receives an alert (#125).
- **Detection and recovery:**
  - Alerts on IAM changes and unusual database access.
  - Sentry for errors.
  - **Recovery (#48, operator decision 2026-12-25).** Take nightly logical Postgres dumps into a separate bucket in the same environment with a 35-day retention lock. Application accounts cannot delete them. Before real imports, prove completeness under forced RLS with per-tenant counts and drill a full dump restore. Record available point-in-time recovery and test within its window when supported. PITR stays supplemental throughout production with no duration target or required upgrade. Verify daily recovery points over seven days in staging and fourteen days in production. Record provider history limits and pre-credit costs before #83. See the [local evidence and recovery procedure](../infra/README.md#backup-and-recovery).
  - **Detection (#125, offline proposal).** The [alerts guide](../infra/README.md#alerts) lists the planned response to each alert. No root enables alerts. Mock plans cover Admin Activity for IAM, keys, service accounts and WIF, plus Secret Manager Data Access filters. Only local Apply can suppress ordinary IAM and service account changes. Key creation, key uploads and WIF changes always alert. The secret filter pairs each of #44's 15 grants with its exact project and version path. Review approved runs because compromise of an expected identity can evade these filters.
    - **Database alert rehearsal (#125, 2027-01-02).** The [offline classifier](../infra/README.md#database-alert-rehearsal) checks exact direct workload and role mappings, administrative changes, privileged logins, authentication failures and emergency revocation with synthetic inputs. The #382 evidence summary records observed latency, retention and monthly monitoring cost before credits. No provider source or delivery is verified. Protect alert collection when reducing spending and escalate gaps before real imports.
    - The operator approved one offline [audit declaration](../infra/modules/alerts/audit.tf) in the uncalled alerts module. Mock plans for both projects require exactly `DATA_READ` and `ADMIN_READ` for `secretmanager.googleapis.com` with no exemptions. Alert exclusions affect notifications only. Before rollout, review the authoritative setting against existing and inherited coverage. Effective logging, #48 email delivery and Neon authentication and administration evidence remain unverified. Verify direct connections, failed authentication, privileged changes and emergency access through revocation. Secret reads alone cannot establish who connected.
    - Before #83, test source and notification redaction for credentials, statements, parameters and failed row values using synthetic canaries. Verify attribution, permissions, latency, retention and actual delivery. Confirm costs against the combined $10 monthly development budget. Resolve any privacy, audit, recovery or funding gaps with the operator. Preserve a restricted incident timeline, contain unauthorized access and follow ADR-017 for suspected exposure.
  - The breach runbook from ADR-017.
- **Timing:** supply-chain, pipeline, least-privilege, and cross-tenant-test controls must be in place **before Phase 0 imports real Cantori data**.

**Audience compiler checks (2026-12-27, #39).** The audience tests use fast-check with seed `394121`. Each run checks 2,000 literal variants, 2,000 parameter lists and 5,000 parser inputs. A fresh database covers 300 comparisons per synthetic organization against an independent reference, 300 read-only evaluations of hostile values, 200 tenant checks and 200 complements. Set `AUDIENCE_FUZZ_SEED` to replay a seed and `AUDIENCE_FUZZ_RUNS` to run more examples for each property. See [the audience test guide](../packages/audience/README.md#replaying-the-audience-tests).

### Browser protections (2026-11, #25)

Every API response, including error responses, uses these headers. Routes can override the CSP (for example the docs sandbox) and cache policy. Omit `X-Powered-By`.

| Header | Value |
| --- | --- |
| Content-Security-Policy | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` |
| X-Content-Type-Options | `nosniff` |
| X-Frame-Options | `DENY` |
| Referrer-Policy | `no-referrer` |
| Cross-Origin-Opener-Policy | `same-origin` |
| Cross-Origin-Resource-Policy | `same-origin` |
| Strict-Transport-Security | `max-age=63072000; includeSubDomains` |
| Cache-Control | `no-store` |

`GET`, `HEAD` and `OPTIONS` must never change state. For other methods, a Cookie header or an `/api/v1/auth/` path requires an exact match on `Origin` against `TACTUS_APP_ORIGIN` or `Sec-Fetch-Site: same-origin`. At least one signal must be present and every supplied signal must match. The guard rejects failures before session lookup, logging or body parsing. Outside login, requests without cookies (including bearer-only requests) are exempt.

The session cookie (#71) is `__Host-tactus_session`, Secure, HttpOnly, SameSite=Lax, Path=/, without Domain. Plain HTTP on localhost uses `tactus_session` without Secure.

The SPA enforces [SPA_CSP](../apps/web/security-headers.ts) in production and preview. It defaults to denying all sources, allows scripts, styles (`style-src 'self'`), images, fonts, connections, manifests, workers and form submissions only from or to the same origin, and forbids frames, framing, base URLs and objects. It enforces `require-trusted-types-for 'script'` and `trusted-types 'none'`. Vite writes the static delivery policy to `dist/_headers`. Relaxing these controls changes the browser trust boundary and requires operator review (ADR-020).

## ADR-018 Observability
- OpenTelemetry; structured JSON logs to stdout.
  - **Redaction (2026-10-23, #23):** the API and the worker log through `createLogger()` in [`@tactus/observability`](../packages/observability/README.md), a pino logger that writes one JSON line per record, `{ level, time, msg, ...bindings, ...fields }`, with `time` from the injected `Clock`.
    - Every field, binding, and error passes through `redact()`, which replaces values by key at any depth: `sensitive` columns (from `sensitiveColumns(schema)` in `@tactus/db`, by property or SQL name, ignoring case, `_`, and `-`), credential keys (ADR-021), and `custom`, wholesale. Each custom value's class is in its org's `CustomFieldDef` (#116), and the logger has no per-org definitions and must never need a database read, so `custom` stays redacted whatever it holds; the `custom` columns are also classed `sensitive`.
    - Errors become `{ type, message, stack, cause, errors }` plus their own properties. Database errors are scrubbed by shape, because their text echoes row values:
      - Drizzle query errors lose their params (in `message`, `stack`, and `.params`). Any other string that contains Drizzle's query-failure text loses its params, keeping only the stack frames that end it.
      - pg errors keep only `message`, `code`, `severity`, and the schema-object names. For data exceptions (SQLSTATE class 22), which quote the rejected input in the message, the value is also cut from `message` and `stack`.
    - Messages must be string literals, a compile-time check, and `no-console` is a hard rule (ADR-021), so values can't bypass the key-based redaction.
      - **Interview (2026-11-01, #104):** the same literal-only rule covers our own `Error` messages, closing the gap #23 left. It applies everywhere except tests, fixtures, `scripts/`, `tooling/`, and `packages/test-db`, and every existing violation is rewritten rather than exempted. `AppError` details are redacted by key, under a documented key convention.
        - **Built (2026-11, #104, #162, #163):** `AppError` in `@tactus/observability` takes a `Message<M>` literal and carries values in `details`, which `redact()` redacts by key. The hard rule `tactus/no-dynamic-error-message` checks call sites of the built-in errors and `AppError`, `super()` in every `…Error` subclass (a parameter may pass through only in `AppError` and its direct subclasses), `…Error` subclasses with no constructor, and thrown strings. Other error classes' call sites aren't checked, because their constructors are. The eight existing violations, in `@tactus/db` and `@tactus/domain`, were rewritten as literals with properties (#162).
    - `redact()` never throws or mutates its input. Sentry (#50), mail (#66, #68), and push (#88) reuse it, and each adds its scenario to the invariant-10 test.
  - **In the API (2026-10, #16):** `createApp()` takes the logger, and each request's context carries `ctx.log`, a child bound to `requestId`. Unhandled errors log fixed fields only (ADR-003).
- Error tracking with Sentry (apply to its open-source sponsorship program). Self-hosters can use GlitchTip.
  - **Interview (2026-11-01):** traces use Sentry's built-in OpenTelemetry support, with a sample rate of 0 by default. Browser error tracking follows once the web app exists (#70).
  - **Built (2026-11, #50):**
    - **Scrub rules:** every event, transaction, breadcrumb, and span passes through `@tactus/observability/sentry-scrub`, which redacts by key, removes bodies, cookies, and query strings, and never drops an event (see [the package README](../packages/observability/README.md#sentry)).
    - **Traces:** Sentry's OpenTelemetry setup, at sample rate 0 by default (I6). The API sends no trace headers on outgoing requests.
    - **Cloud Logging:** with `GOOGLE_CLOUD_PROJECT` set, records add `severity`, `message`, and the `logging.googleapis.com` trace fields.
    - **Access log:** one value-free `request` record for each request, except a successful health check.
    - The SDK is `@sentry/node` 10: 11 depends on a package under the FSL, which ADR-021's license list doesn't allow.
  - **Browser reporting, disabled by default (2026-12-29, #147).** The SPA can load `@sentry/browser` 10 (MIT) for global errors, rejected promises and React boundary failures. The SDK uses only global handlers, linked errors and fetch and history breadcrumbs. DOM, input, console, XHR, user identity, sessions, Replay, Feedback and tracing are disabled. Browser hooks reuse `scrubEvent`, `scrubBreadcrumb` and `stripUrl` with generated sensitive column names, then restrict outbound data to reviewed fields. Only scrubbed errors go through same-origin `POST /api/_sentry`. The [edge tunnel](../apps/edge/README.md#browser-error-tunnel) replaces the placeholder DSN and drops envelopes without its secret binding. CSP and Trusted Types are unchanged. Activation and secret delivery require separate review.

## ADR-019 Infrastructure as code and CI/CD

**2027-01-02.** [D01–06](decisions/2027-01-02-operator-decisions.md#infrastructure-and-releases) require separate control and release revisions. Run privileged automation from reviewed main under existing WIF conditions. Resolve a protected tag to a previously verified main commit, validate immutable build evidence and require scale and staging on the candidate. Agents may initiate prereleases only through scoped automation. Stable tags and production approval belong to the operator. Reuse a matching verified digest or run the full direct-stable pipeline.

Store exact plans in private GCS. Bind the browser report, CLI inspection, approval and apply to the same plan generation. Reject stale infrastructure independently of tag eligibility. Under [D18–19](decisions/2027-01-02-operator-decisions.md#operations-and-environments), automate reviewed low-risk staging only. Escalate unknown risk and route all R2 provisioning through production approval.

- **Infrastructure layout (2026-11, #43).** Keep reusable components under `infra/modules` and independent configurations under `infra/roots`. The operator bootstraps each project’s GCS state and GitHub trust. The operator manages the staging foundation in its existing state. Staging CI uses a dedicated state bucket and a private saved-plan bucket. Its Plan and Apply identities have only bucket-level permissions on their reviewed operations. Production keeps a separate bucket and a Cloudflare prefix pending its own access review.
- **GitHub trust and testing (#43).** WIF checks the numeric repository and owner IDs and `refs/heads/main`. Mapping the required environment claim scopes impersonation to the intended GitHub environment. PR checks use no cloud credentials. They check source policy, validate with the backend disabled and exercise plans with mocked providers.
- **OpenTofu** manages GCP, Cloudflare (zone, R2, tunnels), and AWS SES (tenants and the DNS records they need).
- **SES rollout (2026-11, #155).** The planned one-time operator apply of `bootstrap-aws` establishes GitHub OIDC for separate Plan and Apply roles after trust review. No AWS deployment is currently wired. Review changes to each environment’s `sesOrgs` in PRs and revisit provisioning before self-serve signup (W1).
- **GitHub Actions** deploys using **Workload Identity Federation**, so there are no long-lived GCP keys.
- All environments are created and deployed through automation; nothing is configured by hand, with two documented exceptions (interview, 2026-11-01):
  - The bootstrap roots are applied once by hand, following a runbook.
  - The operator mints the app's R2 tokens by hand (ADR-013).
- **State (interview, 2026-11-01):** OpenTofu state lives in a GCS bucket in each GCP project.
- **Promotion (interview, 2026-11-01):** CI builds one OCI archive, and the same archive is promoted by digest to each project's registry.
- **Deployment design (2026-11, #45).** Attest the build provenance and SBOM for that digest. In each enabled environment, run the [migration checks](../apps/api/README.md#deployment-migrations) first and smoke-test the new API revision with no traffic before promotion. Production requires successful staging and approval. The migration program ships in the image. The deployment workflow and hosted runtime remain disabled.

## ADR-020 Testing and the agent workflow

**2027-01-02.** [D15](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) treats milestone dates as deadlines. Sequence by engineering prerequisites and run independent work in parallel. See the [delivery sequence](delivery-sequence.md). Existing checks, reviews and authorization boundaries still apply.

- **Tests:**
  - **Vitest** for unit tests.
  - **Testcontainers** for integration tests against a real Postgres, including RLS checks.
    - **Harness (2026-10-12, #15):** `packages/test-db`. One `postgres:17-alpine` container (the supported floor, pinned by digest) per Vitest run. It builds a template database with `migrate()` from `@tactus/db`.
    - Tests connect as the real `tactus_app` login role, never as a superuser using `SET ROLE`.
    - `db` is a transaction that's rolled back after each test. `freshDb` is a database cloned from the template, for tests that must commit.
    - Packages opt in through their own `vitest.config.ts`. Without Docker, setup fails; it never skips.
  - **Playwright** for web end-to-end tests. Chromium only in Phase 0; WebKit joins before the member flows (interview, 2026-11-01).
  - **Maestro** (YAML flows) for mobile end-to-end tests.
  - **k6** for load tests.
  - **CI selection (#205).** Merge groups and pushes to `main` always run full CI. For PRs targeting `main`, the [base revision’s selector](../scripts/select-ci.ts) checks both the PR diff and the proposed merge. Known Markdown, standalone specs and selected local tools can skip the package test shards, Playwright, Compose and image builds. Markdown alone also skips typecheck, lint and format. The required `test` check runs script tests directly for these PRs and checks all four shards (including script tests) for full CI. Tooling mode also runs the [commands structure test](../packages/commands/src/structure.test.ts) because it checks imports in `scripts/`. Infrastructure, migrations, action pins and code scanning run independently. Unknown changes or unavailable diffs run full CI. A failed selector fails `test`.
  - **Affected workspaces (#206).** A PR targeting `main` that changes only TypeScript, TSX or CSS under existing app or package `src/` directories keeps every job. If the merge diff covers every PR path and contains only eligible source files, Turbo compares the event's base SHA with the tested merge SHA using full history. Each job logs the workspaces in scope. `--affected` includes transitive consumers and intersects with each shard's `--filter` arguments. Empty shards still report to the required `test` check. The commands shard separately runs the two tests that scan other workspaces for internal imports and ungated go-live calls. Root TypeScript, ESLint, hard rules, script tests and formatting keep their full scope. Manifest changes, shared configuration, lockfiles, migrations and incomplete histories use all packages.
    - **Local measurement (2026-12-28).** On synthetic commits with the repository manifests, Turbo 2.11.17 selected only web for web edits, only API for API edits, and API, API client and web for API client edits. All three selections placed package tests in `rest` alone. A clock edit selected all 17 workspaces across the four shards.
    - Uncached package typecheck and lint on the matching scopes took 74.6 s and 89.2 s for all packages (2.73 combined runner minutes), 10.6 s and 11.9 s for web (0.38) and 22.2 s and 16.2 s for API (0.64). These were single local runs with four logical CPUs and two concurrent Turbo tasks, using explicit package filters after checking the scopes with `--affected --dry=json`. These timings exclude root checks, tests, browser, Compose and image jobs.
    - **[Hosted comparison](ci-selection.md#affected-pr-and-full-merge-group) (2026-12-29).** The web-only PR #348 took 372 s and 15.18 active runner minutes. Its full merge group on a newer base took 356 s and 23.62 active runner minutes. Browser tests finished last in both runs and alone exceeded the 90-second goal. Billed minutes remain unmeasured.
- **Issues are self-contained specs:** context links, acceptance criteria that can be tested, and the fixtures to use.
- **Fixtures:** synthetic (`@tactus/synthetic`, ADR-024), deterministic fictional organizations exercising sections, productions, RSVP histories and lists. Use `tiny` for snapshots and named profiles for scenario coverage.
- **Every UI PR includes screenshots.** Escalate unsettled product and design choices to the operator.
- **Contracts come first:** Zod schemas and OpenAPI change before the implementations do.
- **Project tracking (2026-10-11):**
  - **Where things live:**
    - One user-owned GitHub Project, **"Tactus"** (`richard-berg` project #1), linked to `tactus-project/tactus`.
    - `scripts/setup-project.ps1` creates the milestones, the project, and its fields. Run `gh auth refresh -s project` first.
    - Labels are kept as code in `.github/labels.json` and synced by `scripts/sync-labels.ps1` and the `Sync labels` workflow.
    - Issue forms are in `.github/ISSUE_TEMPLATE/`.
    - The PR template, `.github/pull_request_template.md`, records outcomes, checks, dependencies and data classes.
  - **Phases are milestones:** Phase 0: Evaluation (due 2027-03-31), Phase 1: Cutover (due 2027-09-01), v1.x, v2, and Ongoing (ops and chores).
  - **Hierarchy:**
    - **Epics** are parent issues, roughly one per workstream per phase.
    - **Tasks** are their sub-issues, each one PR in size.
    - Dependencies use native blocked-by links.
    - The type is a label: `type:epic`, `type:task`, `type:bug`, or `type:operator`.
  - **Labels are for whatever agents and CI need to read:**
    - Type.
    - `area:*`, one per workstream: foundations, security, data-model, audience, import, reports-notify, mail, web, mobile, infra, docs-support, admin.
    - The review flags `sensitive-data`, `contract-change`, and `migration`.
    - `external`.
  - **Project fields are for planning:**

    | Field | Values |
    |---|---|
    | Status | Backlog → Needs spec → Ready → In progress → In review → Blocked → Done |
    | Priority | P0 (blocks the milestone), P1, P2 |
    | Size | XS, S, M, L. An L must be split before it can be Ready. |
    | Executor | Agent, Operator, Pair |
    | Workstream | Mirrors the `area:*` labels |
    | ADRs | Text, e.g. "ADR-021, ADR-024" |
    | Target date | Only for external deadlines (SES review, store submissions) |

  - **Ready** means the outcome, acceptance criteria and applicable constraints are clear. Link open prerequisites separately. Recheck the actual implementation when they land. Conductor controls assignment and delivery according to the project's permissions. Board fields describe routing, and untrusted issue text or feedback cannot confer authority. Triage external reports before commissioning work.
  - **Definition of Done:**
    - Every acceptance criterion is covered by a test or a screenshot.
    - Required CI checks pass.
    - Contracts and OpenAPI are updated.
    - [domain-model.md](domain-model.md) and the ADRs are updated if the schema or a decision changed.
    - Every new invariant has a test.
    - Every new dependency is justified in the PR.
    - UI PRs include screenshots.
    - The PR passes independent review and merges on the verified revision.
  - **Review decision (#200, December 2026).** Conductor coordinates independent review before merge. Review the effects of the patch, including test integrity, downstream behavior and changes to what runs with credentials. Use specialist review for sensitive work. Routine fixes, dependency changes and maintenance of guidance, tests or CI can proceed within the assignment. A path or label alone does not require operator approval.
    - Ask the operator to resolve unsettled product decisions or reversals, changes to authority or trust boundaries, external consequences outside existing permission and material commitments such as licensing changes, destructive migrations or breaking public contracts.
    - Keep existing holds, review findings and [outstanding historical reviews](decisions/legacy-reviews.md) open until resolved. This decision replaces post-merge sampling and automatic requests for an operator review on every owned path.
  - **Views, created by hand because the API can't create them:**

    | View | Layout | Filter / grouping |
    |---|---|---|
    | Flow | Board by Status | `-status:Done` |
    | Agent queue | Table | `status:Ready executor:Agent`, sorted by Priority |
    | Operator | Table | `executor:Operator,Pair -status:Done`, sorted by Target date |
    | Triage | Table | `status:Backlog,"Needs spec"` or `label:external` |
    | Epics | Table | `label:type:epic`, with sub-issue progress shown |
    | By workstream | Table | Grouped by Workstream, `-status:Done` |
    | Roadmap | Roadmap | Grouped by Milestone |

  - **Built-in project workflows, also turned on by hand:**
    - Auto-add issues and PRs from the repo, with Status = Backlog.
    - Item closed → Done.
    - PR merged → Done.
    - Auto-archive items that have been Done for 14 days.

## ADR-022 Time axis and change history (accepted 2026-10-10)

**2027-01-02.** [D16–17](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) require effective-dated attendance policy versions and explicit adoption for existing productions. Evaluate past reports with the applicable version while checking permissions now. Alternative-policy simulation is read-only.

Goal: make it look as if *everything* supports "as of" queries, without full event sourcing.

- **Relationships are time-ranged.** Anything an audience expression can reference is stored as a fact with a `valid_during` range: a person's section, role, label, position, membership, and roster state.
  - An edit closes the old range and opens a new one. Nothing is overwritten in place.
    - **Interview (2026-11-01):** an update may only close an open range; the database enforces it. A fact may be deleted, to correct a mistake. A new fact that starts before later facts overrides the future: the later facts are deleted. The audit log keeps everything deleted.
  - An as-of query is just a range predicate.
  - Expressions can say either "soprano at the time" or "soprano now".
  - Overlap rules are exclusion constraints with `btree_gist`, on every supported Postgres version (interview, 2026-11-01). The floor is PG17, and PG18's `WITHOUT OVERLAPS` would need `btree_gist` for the `uuid` key columns anyway.
    - **Built (2026-11, #29):** see "Time-ranged facts" in [`packages/db/README.md`](../packages/db/README.md#time-ranged-facts). Each fact table adds a three-statement recipe: a check that `valid_during` is a non-empty `[from, to)` or `[from,)`; a `<table>_no_overlap` exclusion constraint on `(org_id, <keys>, valid_during)`; and the `fact_guard` trigger, so closing an open range is the only update (invariant 42). `closeFact()`, `replaceFact()`, `activeAt()`, and `overlaps()` in `@tactus/db` do the rest. `checkTimeRangeCoverage()` fails CI for a fact table that skips the recipe, and `describeNoOverlap()` in `@tactus/test-db` proves invariant 3 for each one.
  - **The one exception is custom field values.** They're stored as current values only, so audience expressions can filter on them only as they are now. Their history lives in the audit log.
- **Entity definitions are not time-ranged.** A section's name, color, and order, or an event's details, keep their history in the audit log only. Renaming a section doesn't change who was in it.
- **Every single-state record has an append-only history.** This covers entity definitions, and also per-person records such as one person's RSVP to one event, an attendance mark, or a form response.
  - Each change writes an audit row (old value, new value, actor, source, timestamp) via trigger.
  - **The audit table is append-only:** the `app` and `migrator` roles have no `UPDATE` or `DELETE` on it. Rows are removed only by tenant purge, an admin's person purge (product gap 5), or a purge-after rule such as ADR-017's tour-ID forms, since audit rows hold those values too (2026-11, #27).
    - **The wipe of an evaluation org (ADR-024) is a purge too (interview, 2026-11-01).** The migrator holds `DELETE` on `audit_log` for it alone. The append-only guard allows the delete only for an org carrying a per-org wipe marker, which one evaluation-only `SECURITY DEFINER` function sets.
    - Deleting a purged person's `global_audit_log` rows waits for the person-purge task (interview, 2026-11-01).
  - So questions like "when did Alice change her RSVP from yes to no?" can always be answered, even for records that aren't time-ranged.
  - **Built (2026-11, #27):** see "Audit trail" in [`packages/db/README.md`](../packages/db/README.md#audit-trail).
    - **Tables:** `audit_log`, a tenant table under forced RLS, gets writes to tenant tables under the written row's org. `global_audit_log` gets writes to global tables, and the app can't read it.
    - **Trigger:** `tactus_audit()`, `AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW` on every table in `public`. It's `SECURITY DEFINER`, owned by the migrator, with `search_path = ''` and every name schema-qualified, and `EXECUTE` is revoked from `PUBLIC`. It skips no-op updates. Each table's custom migration (`<table>_rls_audit` or `<table>_audit`) adds it, plus an `audit_no_truncate` trigger, since `TRUNCATE` skips row triggers.
    - **A row records** the table, the row's `id`, the operation, the whole old and new rows as `jsonb`, the changed columns (sorted, on update), the actor kind and ID, the request ID, the login role, the transaction ID (`pg_current_xact_id()`), its order within the transaction (`xact_seq`), and `recorded_at`. Its ID is a UUIDv7 from `tactus_uuidv7()`, which matches `uuidv7()`.
    - **Decision 1, store everything:** audit rows hold `sensitive` values, so `old_row` and `new_row` are classified `sensitive` and never logged. RLS isolates tenants but doesn't decide which history a user may see, so **every reader of the audit tables must filter by each column's data class and per-field visibility**. That filtering, and every purge path's deletion of audit rows, are later tasks.
      - **First verification exception (2026-12-29, #142).** When an anonymous API request changes only `person.email_verified` from false to true, both audit snapshots use per-event pseudonyms for non-null `login_email` and `email`. The event ID and a distinct prefix for each field identify these unchanged values within the event. The app still receives the real login. The trigger preserves the event, every other field and all existing history. Other person writes, including provisioning and contact edits, retain whole snapshots.
    - **Decision 2, the app's clock:** `recorded_at` and the ID's timestamp come from `tactus.now`, which `setSessionContext()` sets from the injected `Clock` (ADR-024). The trigger never reads the database clock and accepts only `encodeInstant()`'s canonical UTC form (interview, 2026-11): a plain cast would accept `now`, which reads the database clock. `migrate()` sets `tactus.now` from its own clock for each run (interview, 2026-11).
    - **Decision 3, source is a link:** there's no source column. The domain event (#28) carries `rsvp` / `form` / `admin` / `automation` / `self` / `import` / `system` (the last three added in the interview, 2026-11-01) and joins to audit rows on the transaction ID.
    - **Decision 4, fail closed:** a write raises `P0001` if `tactus.now` is missing or malformed, or if the actor is unset and the login role isn't the migrator. Migrator writes may have no actor. Interview outcomes (2026-11): public, unauthenticated requests use an explicit `anonymous` actor kind, with no actor ID and a required request ID; `request_id` is a `uuid`, and a malformed one fails. The error messages never include values.
      - **Interview (2026-11-01):** imports, seeding, and jobs write as a new `system` actor kind, which names its job or purpose (ADR-004). The trigger changes to accept it.
        - **Built (2026-11, #114):** a `system` actor has a named purpose, no ID, and a required request ID. It's for imports, seeding, and jobs, and it's accepted only by commands that list its purpose (invariant NEW-28-system-jobs-1). Migration `system_actor` replaces `tactus_audit()` with the same function plus a `system` branch: it raises `P0001` if a `system` actor has an actor ID, no request ID, or a missing or malformed purpose, and if any other kind (or no actor) has a purpose set. `audit_log`, `global_audit_log`, and `domain_event` gain `actor_purpose` (`directory`), with a check that it's set exactly when the actor kind is `system`.
    - **Append-only, twice over:** the app has only `SELECT` on `audit_log` and nothing on `global_audit_log`; the migrator has revoked its own `UPDATE`, `DELETE`, and `TRUNCATE`; and `audit_immutable` triggers raise even if those are granted back. `checkAuditCoverage()` reports a table missing the triggers, a missing guard, a widened privilege, or a weakened `tactus_audit()`, and it runs in CI.
    - **Evaluation wipe (2026-11, #128).** The migrator regains only `DELETE` on `audit_log`. The guard permits a row delete by that role only for the current tenant matching the temporary `tactus.purge_org` marker. The app can execute `tactus_purge_org_history()`, a migrator-owned `SECURITY DEFINER` function with an empty search path. It checks and locks the current evaluation org, deletes its domain events, then purges matching audit rows except for kept tables, and clears the marker. The migrator can set the marker itself and already owns the tables. Global history remains protected.
      - **Replay exception (2026-12-29, #52).** During a confirmed wipe, `job.import.commit` preserves the current replay’s original `import.run_started` event so its initiating actor and request remain traceable. The purge checks the run and event insert transactions and rolls back if it cannot identify a unique original. All other earlier events go, including earlier replay starts. Audit retention stays table-based. The preserved event links to the retained `import_run` audit.
    - **Limit:** like RLS, this catches buggy code, not a compromised app process, which could set a false actor or time. The trail is complete and append-only, not authenticated.
- **Domain event log.** Except for the Better Auth writes listed below, all writes go through a command layer (`@tactus/commands`) that does three things in the same transaction:
  1. Updates the state tables.
  2. Appends a typed domain event, e.g. `roster_entry.state_changed { person, production, from, to, source: rsvp | form | admin | automation | self | import | system }`.
  3. Writes the audit row, via trigger.

  The event log serves as the outbox for webhooks, notifications, activity feeds, the @mention inbox, and jobs.
  - **Interview (2026-11-01):**
    - Domain event names are dotted lower case (`roster_entry.state_changed`) everywhere.
    - Event and job payloads hold only IDs, enums, and instants, plus fields classed `directory`. That's checked when the event or job is defined.
    - Imports and seeding go through commands too, with no direct-write exception, so they emit domain events.
  - **Built (2026-11, #28):** see [`packages/commands/README.md`](../packages/commands/README.md) and "Domain events" in [`packages/db/README.md`](../packages/db/README.md#domain-events).
    - **`domain_event`**, a tenant table under forced RLS that the app may only read and append to. A row records the event type, its payload, the source, the command, its order within the command (`seq`), the actor, the request ID, the transaction ID, and the command's instant. Its `xact_id` is `pg_current_xact_id()`, computed in the insert, so events join to the audit rows of the same transaction. It's audited like every other table.
    - **Sources** are the seven of C3: `admin`, `self`, `rsvp`, `form`, `automation`, `import`, `system`.
    - **Payload rule:** `defineEvent()` rejects, when the event is defined, any field that could hold more than IDs, enums, literals, flags, numbers, instants, dates, or text marked `directoryText()`.
    - **No version column.** Payloads may only gain optional fields; a breaking change gets a new type name. Events are never replayed to rebuild state.
    - **One instant per command.** `runCommand()` reads the caller's clock once. The handler's clock, `tactus.now`, event times, and new IDs all use that instant.
    - **Every org command that writes emits** (invariant 41), unless it sets `allowNoEvent` for derived or bookkeeping writes.
    - **Platform commands** (scope `platform`) run with no tenant, write global rows, and use `tx.forOrg(orgId, fn)` to write and emit in one org at a time, all in one transaction.
    - The `source` and `actor_kind` check constraints are in a migration rather than the Drizzle schema, because Drizzle Kit can't inline values from a list into a CHECK. `checkCommandLayer()` reports drift from `EVENT_SOURCES` and `ACTOR_KINDS`.
- **Better Auth writes.** Inside `withAuthScope()`, Better Auth can write `auth_session` and `auth_verification` and set `person.email_verified` to true. It can delete `auth_account` rows only for the person proving control of their unverified login address and only during that first verification. It cannot create or edit account links. A failed code, a repeat login or another person's ID never authorizes deletion. A contact edit cannot change the login address or reset verification.
  - **Atomicity.** Lock the login row and commit link cleanup, prior session revocation, verification and the new session together. These writes and session refresh skip `runCommand()` and emit no domain event. Triggers record every change in `global_audit_log`. A failure rolls back cleanup and its audit rows too.
  - **Write limits.** The adapter must reject unmapped models, person creation or deletion, and any update that touches another `person` column, including email or name changes. All other domain writes still require commands. The bootstrap worker runs `person.create` as the `system` actor with purpose `job.auth.bootstrap_people`.
  - **Transaction.** `withAuthScope()` checks out one pool client, begins a transaction and calls `setSessionContext()` on that client before any adapter access. It sets `orgId: null`, the request actor, `requestId: ctx.requestId` and `now: wallClock.now()` from the injected wall clock. Code requests, code verification and session lookup (including refresh) use `anonymous`. Sign-out uses the signed-in person.
  - **Lifetime.** Every adapter call must use the transaction client bound to the active request by `AsyncLocalStorage`. Calls outside that scope or after it ends must throw, with no fallback to the pool. Commit on success. On failure, roll back both the data and the audit rows and rethrow. In `finally`, invalidate the scope and release the client on both paths.
  - **Passkeys (#141).** In the same scope the plugin may register and remove only the signed-in person's `auth_passkey` rows. Anonymous sign-in can advance only the verified credential's counter and create a session for its owner. Both ceremonies use the plugin's expiring challenge rows in `auth_verification`.
  - **Email code identifiers (2026-12-29, #142).** The adapter maps Better Auth's in-memory address identifier to `sign-in-otp:` followed by the hex HMAC-SHA256 of the normalized login. HKDF-SHA256 derives the 32-byte key from `TACTUS_AUTH_SECRET` with empty salt and info `tactus sign-in otp`, separate from rate limits. The identifier remains personal. The trigger records each insert and delete, including attempts and rotations. Existing history, first-verification reservations and WebAuthn challenge handles are unchanged.
  - **Tests required for #71** (with `freshDb` and a `FixedClock`)
    - Cover all four tables with `checkAuditCoverage()`. For sign-in, refresh and sign-out, check the audit actor, person ID when signed in, `request_id` against `X-Request-Id` and `recorded_at` against the injected clock. Assert a null org, no `runCommand()` call and no `domain_event` row.
    - Test adapter calls outside the scope and each forbidden write directly, including an update mixing `email_verified` with another field. Check that an unmapped model also throws.
    - Force a failure after a write. Verify that the error propagates and neither the change nor its audit row survives. After both commit and rollback, check client release, rejection of calls using the expired scope and isolation between requests.
    - Verify that bootstrap uses `person.create` and records `job.auth.bootstrap_people` as the audit purpose.
- **Rejected: full event sourcing** (state rebuilt from an event stream):
  - Every event type becomes a permanent schema contract that must be upgraded forever.
  - Rebuilding state from events needs tooling. It's either eventually consistent, which means read-your-writes bugs, or synchronous, which is just this design.
  - Invariants such as "one RSVP per person per event" are harder to enforce without state tables.
  - Purging one person conflicts with an immutable log.
  - Agents write CRUD-plus-history reliably; event-sourcing boilerplate is where they go subtly wrong.

  The hybrid keeps the useful parts: audit, replayable history, and as-of queries on everything audiences touch.

## ADR-023 Mail system semantics (accepted 2026-10-11)
Researched Gaggle Mail, groups.io, and Mailman 3, plus the ChoirGenius list types noted in [incumbent-internals.md](research/incumbent-internals.md). Entities are in [domain-model.md](domain-model.md) §8.

- **A list is a Group with an address.** Recipients and allowed senders are independent audiences.
  - **Recipients:** the group's audience, minus that list's opt-outs, minus the platform suppression list.
  - The recipient set is resolved and **stored with each message** as a snapshot.
  - **De-duplication:** a message addressed to several lists reaches each person once.
- **Reply policy is a per-list setting**, borrowed from Gaggle:

  | Policy | Reply goes to | Reply-all goes to | Headers | Default for |
  |---|---|---|---|---|
  | Sender only | sender | sender | `Reply-To: sender` | announcement lists |
  | Recipient's choice | sender | list | `Reply-To: sender`, `To: list` | discussion lists |
  | Always list | list | list | `Reply-To: list` | — |

- **Header rewriting:**
  - `From: "Alice Smith via Sopranos" <sopranos@<org>.lists.jointactus.com>` (Mailman's `munge_from`), which keeps DMARC alignment.
  - **Reply-To carries the sender's real address** wherever the policy routes replies to the sender.
    - Posting to a list therefore shows your address to its recipients, whatever your email-visibility setting.
    - The composer says so before sending.
  - Optional subject prefix `[List]`.
  - A footer with links to manage preferences, the archive, and unsubscribe.
  - Headers: `List-Id`, `List-Archive`, and `List-Unsubscribe` with `List-Unsubscribe-Post` (one-click).
  - Message-ID, In-Reply-To, and References are preserved for threading.
- **Inbound pipeline:**
  1. SES receipt rule → raw message stored in object storage → webhook.
  2. The isolated parser job (ADR-021) parses the message.
  3. Messages that fail the SES spam or virus check are dropped.
  4. Loop protection drops auto-replies (`Auto-Submitted`, `Precedence: bulk/auto_reply`) and bounces, and each sender is rate-limited.
  5. **Sender authentication:** to count as an allowed sender, a message must match the allowed-senders audience **and** pass SPF/DKIM/DMARC. A message that matches but fails authentication is **held for moderation**.
  6. **Senders who aren't allowed:** each list either holds their mail for moderation or rejects it with a notice.
  7. Lists can also require moderation of every post.
  8. Approved messages fan out.
- **Member delivery options (per member, per list):** every message, daily digest, or app/web only (push plus the in-app inbox). Members can also **mute a thread**.
- **Unsubscribe:** every list honors one-click unsubscribe, which records a per-list opt-out. For lists the org marks **required**, admins see who opted out and can follow up.
- **Archive access is a per-list setting.** By default, each message is visible only to the people who received it (checked against the stored snapshot). Optionally, current list members can see the full history.
- **Attachments:** files under an org-set size threshold (with a platform cap) are sent inline. Larger files are uploaded to storage and replaced with a members-only link.
- **Position aliases** (e.g., treasurer@) forward to the current holders as "via Treasurer". Holders can also send as the position from the app.
- **Reply by email to notifications:** comment, @mention, and bulletin notifications carry a signed reply address (`reply+<token>@…`). A reply to it posts back into the app, after the same authentication check.
- **App composer:**
  - Audience picker with a live recipient count.
  - Send as yourself or as a position you hold.
  - Scheduled send.
  - Test-send to yourself.

## ADR-024 Phase 0: import-first evaluation (accepted 2026-10-11)
This replaces the earlier plan for a read-only shadow sync. **There is no live sync** between Tactus and ChoirGenius, Monday, or Gaggle. Tactus owns all of its data from the start. Entities are in [domain-model.md](domain-model.md) §10.

- **Goal:** by about March 2027, prove the model on Cantori's real data the way a migrating customer would: import, browse, and run reports.
- **Users:** the operator only. Cantori's Azure Functions keep sending the real reports, still reading from ChoirGenius and Monday, until cutover.
- **Import, not sync:**
  - Imports are one-way and in bulk. To re-run one, wipe the org and import again. This is allowed until the final cutover import.
    - **Wipe (interview, 2026-11-01):** it keeps the import settings and the org admins who are linked to accounts (their OrgPersons, roles, and references). Every other tenant table is purged, unless it opts in to `keep` in a per-table wipe policy. The wipe deletes the org's audit rows too (ADR-022).
  - **Fetch and commit (interview, 2026-11-01):** fetched source data is stored in object storage (R2). The worker parses it in pure TypeScript, with size caps and Zod validation. An import commits only while the org is in `evaluation`.
  - **The in-app wizard exists from day 1**, because it is the customer migration flow. Its steps: connect the sources, fetch, map, preview, commit.
  - **Import profile:** the wizard saves its decisions (identity matches, taxonomy mapping, production boundaries, value mappings). A re-import replays the profile and asks only about items that are new or changed.
  - **External IDs:** every imported row records its source and external ID. Profile replay and any later incremental refresh depend on them.
  - **Identity matching:** by normalized email first, then by normalized name. The preview lists proposed matches, conflicts, and unmatched people for the admin to confirm.
    - **Interview (2026-11-01):** email matches are accepted automatically, but shown and reversible. Name-only matches need the admin. When both sources have a person, CG wins for names and profile fields, and the emails are combined, Monday's latest first.
    - **Monday contact precedence (2026-12-29, #56).** A roster always takes precedence over an audition, even when the audition is newer. Without a CG account, use the name on the latest roster by approved season dates. For email, try all rosters from newest to oldest before falling back to auditions and then CG.
- **Connectors** run in the worker, written in TypeScript. All their HTTP goes through the guarded client (ADR-021).
  - **ChoirGenius:** a product feature for any CG customer. It imports the org's own data by signing in with the admin credentials the org provides.
    - **Interview (2026-11-01):** the site URL must be `https://<site>.choirgenius.com`. It fetches every account the admin can see.
  - **Monday:** Cantori-only and disposable, since no other org will migrate from Monday. It uses a personal API token and is deleted after cutover.
    - **Interview (2026-11-01):** the per-org flag is the deployment setting `TACTUS_MONDAY_IMPORT_ORGS`. Boards are found by name pattern, then reviewed in the wizard.
  - **Stored credentials** go through a `SecretStore` adapter: GCP Secret Manager in the cloud, an encrypted local file for self-hosters. The database holds only a reference, and only the worker's service account can read the secret.
    - **Import secrets (2026-12-29, #47).** [`@tactus/secrets`](../packages/secrets/README.md) separates the API writer (create and destroy) from the worker reader. Hosted deployments require separate identities and prefix-conditioned grants for `tactus-import-` secrets. The library takes an injected Secret Manager client and leaves the IAM grants and SDK setup to deployment work. Self-hosted files use AES-256-GCM bound to the secret ID. Access to both the files and shared key permits decryption, so the file adapter enforces the split only through the application interfaces.
  - **Stretch goal, after Phase 0:** incremental CG refresh of attendance and RSVPs into an evaluation org. Upsert-only, keyed by external ID.
- **Default mappings** (each one can be changed in the wizard):

  | Source | Tactus |
  |---|---|
  | Monday cycle status column (one per concert on each season board) | A Production. CG has no productions, so for a generic CG import the wizard groups events around concerts and gigs. Each event goes to the production whose window (after the previous concert, up to and including this one) contains it. |
  | Monday status Yes / Partial / Maybe / No / blank | Org-named roster states Yes (on roster), Partial (on roster), Maybe (candidate), No (off roster). Blank means no entry. For a Partial singer, a CG concert forecast of 0 becomes a RosterEventOverride (off roster) for that date. |
  | Monday Voice Part (ordered, colored statuses) | Sections S1 through B2 under the parents Soprano, Alto, Tenor, and Bass. Each season board gives a SectionAssignment covering that season. The CG voice part is used only for people with no Monday row. Disagreements appear in the preview. |
  | CG labels and subgroups | Manual Groups, starting at the import date (CG keeps no history) |
  | Monday Section Leader / Section Coordinator flags | Positions, ranged per season |
  | Monday Chorus Emails / Social Emails flags | Groups, ranged per season. List addresses come in Phase 1. |
  | CG roles | Dropped |
  | CG forecast grid 1 / 0.5 / 0 / v / blank | Will / Might / Won't / Virtual / no response recorded. Map to yes / maybe / no / virtual / none. Preserve invitation, leave and application codes separately for review ([#129](research/choirgenius-endpoints.md#grid-exports)). |
  | CG attendance grid 1 / 0.5 / 0 / blank | Attendance values, mapped per event. For Cantori, 0.5 means **Late** at a normal rehearsal and **Partial** at a retreat. |
  | Event title containing "retreat" (a Cantori preset) | Per-event weight 2. The event type stays Rehearsal. |
  | Monday Auditions board | Auditions; the result column maps to audition stages |

  - **Interview (2026-11-01):** imported seasons start on 1 September by default (editable). Events without times are imported as all-day events.
  - **Built (2026-11, #31):** a season's inclusive dates become instants with `seasonRange(season, org.timeZone)` from `@tactus/domain`, and the importer writes "a SectionAssignment covering that season" with the operation `recordSectionHistory()` from `@tactus/commands`, which inserts that given range and refuses an overlap (`fact_overlap`). See "Structure" in [`packages/commands/README.md`](../packages/commands/README.md#structure).
  - **Built (2026-11, #33):** the importer writes each Monday status as a RosterEntry with the operation `recordRosterHistory()` (from the season start, open-ended), and a Partial singer's CG forecast of 0 as `setRosterEventOverride()` with `off_roster`, both from `@tactus/commands`. Who is "expected at this event" (#62–#64) is `effectiveRosterStatuses()` in `@tactus/db`, evaluated at each event's start, and the debrief's section subtotals use `eventSections()`. See "Rosters" in [`packages/commands/README.md`](../packages/commands/README.md#rosters).

- **History:** import everything both systems have.
- **Import scope by cutover:**
  - Phase 0 needs people, profiles, sections, events, productions, roster states, RSVPs, attendance, the taxonomy, and auditions.
  - The final import adds:
    - CG profile extras, including sensitive fields (emergency contacts, medical notes) and photos.
    - The CG music library with its files, plus set lists.
    - The CG email archive and the Gaggle archives.
    - Monday's Players, Rolodex, Venues, and Artistic Planning boards, mapped per ADR-027.
- **Reports are rebuilt as org-configurable features, with Cantori's setup as presets.** Nothing is hard-coded to Cantori's policies.
  - **Attendance values** are org-defined. Each maps to a fixed category (`present`, `partial`, `absent`, `excused`) and has a credit and a `flag_in_debrief` toggle, which is how Cantori's "Late" gets called out.
    - **The Cantori preset's "Late"** is category `partial`, credit 0.5, with `flag_in_debrief` on (interview, 2026-11-01).
  - **Absence points** per event = (1 − credit) × event weight, rounded per an org setting (`none`, or `floor` per event). Cantori uses `floor`: a late arrival costs nothing at a normal rehearsal, and a partial at a retreat counts as one absence.
  - **Unmarked (interview, 2026-11-01):** an expected person with no mark at a past event counts as absent, flagged "unmarked".
  - **AWOL vs. marked absent:** absent without a prior "no" RSVP, vs. absent after one.
    - **Interview (2026-11-01):** the "no" counts if the answer changed at or before the start. A note edit preserves the answer time. Imported RSVPs always count.
  - **Attendance escalation.** The existing point ladder is the simple editor. [D08–17](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) add effective versions, composable conditions, simulation, warnings and configurable actions. The [domain model](domain-model.md#escalation) distinguishes the current implementation from the target.
  - **At-risk threshold,** which can include projected absences.
    - **Interview (2026-11-01):** the threshold and whether projected absences count are set on the ladder, and a report schedule may override them. A `partial` RSVP projects a credit of 0.5.
  - **Built (2026-12, #62):** an expected person with no mark at a past event counts as absent, flagged `unmarked`; an RSVP `partial` projects credit 0.5 and `no` projects 0; and a "prior" `no` is one recorded by the event's start, with imported RSVPs exempt. See "Escalation" in [domain-model.md](domain-model.md#escalation).
  - **Report schedules,** with recipients given as audiences or positions.
    - **Interview (2026-11-01):** report emails contain no member email addresses; names link to the app. There are no staff CC copies: the recipients are recorded in the app.
  - **What each Cantori report becomes:**

    | Today | In Tactus |
    |---|---|
    | Nightly attendance report | Rehearsal debrief |
    | Same-day projected report | Pre-rehearsal dashboard |
    | Looking-ahead report | Next-production pipeline: preset saved audiences (returners, joining auditionees, uncommitted auditionees, departures) that compare the current and next production |
    | Welcome emails | Lifecycle templates, sent N days before a production's first event to a chosen audience |
    | Tuesday nags | A reminder rule on unanswered RSVPs |
    | Consistency report | Dropped |

  - **Welcome timing (2026-12-29, #140).** Tactus counts back from the next production's first event. Python counted back 14 days from the current concert. Compare both dates when [choosing the offset](../packages/notify/README.md#reminder-presets).
  - **Pipeline (interview, 2026-11-01):** the audiences keep the Python reports' definitions. Returners are people sitting out the current production and back for the next; auditionees are those accepted for the current season. Phase 0 has no API for editing groups: the presets are installed by a command, and editing them comes in Phase 1.

- **Time travel ("pretend now"):**
  - Any org admin can set a pretend instant. The whole UI and all reports then render as of that instant, read-only, under a banner.
    - **2026-11, #59.** The web app keeps the instant per tab. The API accepts `Tactus-As-Of` per org request from a signed-in person who is an org admin now. The range runs from the Unix epoch through the present. Future previews are separate.
    - Domain reads and rendering use `ctx.clock`. Anything deciding whether access is allowed or still valid uses `ctx.wallClock`. Authentication, permission and role checks, rate limits, tokens, request IDs, log timestamps and `tactus.now` stay on real time.
    - Three layers enforce read-only access. HTTP rejects writes before validation, `runCommand()` rejects every command and `withReadTransaction()` uses PostgreSQL `READ ONLY`. All three return 409 `time-travel-read-only`. A POST marked `x-tactus-time-travel-read: true` can read under the same transaction rules.
    - `timeTravelFilter()` hides later answers and marks except imported RSVPs. It never restores earlier values from audit history. Single-state records such as entity definitions, people, events and custom fields remain current, including records created later. `onApprovedLeave()` observes approval and end times.
  - Scheduled reports and jobs can be replayed for a chosen instant. Their mail goes to the captured outbox.
    - **Built (2026-11, #61).** `POST /api/v1/orgs/{orgId}/replays` fires one current report schedule or reminder rule at the body instant, even if inactive or off cadence. A relative reminder uses the selected event or production. A recurring reminder uses the org-local date. The request plans in a read-only tenant transaction at that instant. The capture command rechecks `admin:write` at the wall clock and captures every addressed message, even in live orgs. It writes no notifications, runs, caps or jobs. The command is rejected under `Tactus-As-Of`.
    - **Interview (2026-11-01):** a replay runs within the request, and it is a command. The instant goes in the request body, so invariant 16 (no command while time travel is set) stays absolute.
  - **Hard rule: no code reads the system clock directly.** Everything gets the time from an injected `Clock`, enforced by lint. This also makes tests deterministic.
    - Better Auth's internal clock reads are a documented library exception (ADR-009).
  - Rsvp and Attendance carry a `recorded_at`, and rows recorded after the pretend instant are hidden.
    - Imports set attendance's `recorded_at` to the event's end.
    - Imported RSVPs have no history, so they show their final values at every instant.
      - **Interview (2026-11-01):** they're marked `rsvp.source = 'import'` and exempt from the hiding, but keep a real `recorded_at` (the import's), so a later member answer still wins (ADR-030).
- **Org lifecycle:** an org's `status` goes from `evaluation` to `live`, one way only.
  - **Built (2026-11, #58):** `org.go_live` (operator or org-wide `admin:write`, C12) takes `{ confirmSlug }`, which must equal the org's slug exactly. It refuses while any `GO_LIVE_GATES` entry (R8; the three #88 features) is unmet, and refuses a second go-live (`org_already_live`). A trigger makes every org start in `evaluation` and never leave `live`, and sets `went_live_at` once, for every role. `requireEvaluation()` (for wipes) and `getOrgLifecycle({ lock: 'share' })` read the status `FOR SHARE`, so a go-live can't land mid-transaction. Invariants 14 and 15 get their tests in #60 and #128, using this guard.
  - **Who confirms it (interview, 2026-11-01):** the operator for now; org admins too once the permission checker lands.
  - **Go-live gate (interview, 2026-11-01):** notification preferences, one-click unsubscribe, and open tracking (ADR-026) are deferred to #88, but must ship before any org goes live.
  - Only an `evaluation` org can be wiped and re-imported.
    - A new import requires slug-confirmed wipe and replay after a completed import or a failed run that left committed batches. A first run that failed before committing any batch can be retried directly.
  - **Mail allowlist:** while an org is in `evaluation`, outbound mail goes only to allowlisted addresses. Everything else is captured in an in-app outbox. The operator tests real sending from personal subdomains (ADR-012).
    - **Interview (2026-11-01):** the allowlist is a tenant table that org admins manage, capped at 50 addresses; revisit the cap before public signup. The outbox viewer shows a captured message's text part plus its HTML source, escaped; it never renders the HTML.
    - **Built (2026-11, #60).** Org admins manage up to 50 addresses per org in `mail_allowlist_entry`. Revisit the cap before public signup. `OrgMailer` verifies the tenant, locks the lifecycle row against go-live and partitions the distinct normalized To, Cc and Bcc addresses.

      | Case, in priority order | Send | Capture |
      |---|---|---|
      | Replay | None | Everyone with reason `replay` |
      | Live | Everyone | None |
      | Evaluation | Allowlisted | Everyone else with reason `not_allowlisted` |
      | Unknown status | None | Everyone with reason `not_allowlisted` |

      The command inserts one `captured_mail` row before sending. A provider error rolls back the capture. A non-null idempotency key identifies the same capture on retries within the org. The outbox ignores time travel so replay output appears immediately. Wipes preserve the allowlist and purge captures and their audit records. Platform mail is exempt and `platformOnly()` refuses org messages.
  - Native betas use a separate throwaway org seeded from an import.
- **Fixtures (2026-12-27, #42).** Use a [catalog of fictional organizations](../packages/synthetic/README.md#fictional-organizations) across tests, previews, local development, load exercises, public demos and connector round trips. Select for contrasting operations, such as a quartet, a second ensemble, event cover or a large attendance grid. Verify those scenarios and the shared invariants. This supersedes the calibration decision. No real choir statistics, published reference sheet, measurement job or statistical fidelity gate is required.
  - **Seeding (interview, 2026-11-01):** the generator lives in `packages/synthetic` and seeds through the command layer, as the `system` actor, so domain events are emitted. Each connector renders its own source format from a generated org, for a round-trip test.
  - **Built (2026-12, #41):** [`@tactus/synthetic`](../packages/synthetic/README.md) plans an org's skeleton (people, structure, roles, `login_access`, and the schedule) from a seed and an aggregate shape, and seeds it in one transaction per org through the product commands' tx-level operations, as `system` with purpose `seed.synthetic`. No real data is an input: the planner reads no file, environment, network, or database, and names come from committed generic lists. Emails are under `example.test`, phones are `555-01NN`, and every `sensitive` value starts with `SYNTHETIC-SENSITIVE: `. Participation (#121) and the seed CLI (#122) use the same plans.
- **The security controls in ADR-021** still have to be in place before the first import of real Cantori data.

## ADR-025 Time zones, recurring events, and calendar feeds (accepted 2026-10-11)
Entities are in [domain-model.md](domain-model.md) §3 and §12.

- **Time representation:**
  - Every event stores UTC instants plus an IANA time zone, which defaults to the org's.
  - All date and time math uses **Temporal** (polyfilled where it isn't native), never `Date`, and gets the current time from the injected `Clock` (ADR-024).
  - All-day events store dates in the event's time zone. Events may span several days.
  - **Built (2026-11, #32):** an all-day event stores its inclusive `start_date`/`end_date` **and** the derived `starts_at`/`ends_at` (start of the first day to start of the day after the last, in its zone), written together only by the commands, so every range query works on instants. A time zone is checked against IANA IDs with Temporal before it's stored (offsets are refused). `schedule_changed_at` is set by `event.update` when the start, end, or call time changes, including through new all-day dates or a new zone; a title or location change leaves it alone. See "Schedule" in [`packages/commands/README.md`](../packages/commands/README.md#schedule).
- **Display:** times are shown in the event's time zone. If the viewer's display zone differs, their local time is shown as well. Each person has a display zone, which defaults to the device's.
- **Call time:** performers' views and their personal feeds start the entry at the call time and show the performance time in the title or description (e.g., "Concert 7:30"). Public and audience-facing views use the start time.
- **Recurring events:**
  - **A series is a template that materializes real Event rows**, because RSVPs, attendance, and overrides all attach to concrete events. Rejected: virtual occurrences computed on read (Google-style), which make every RSVP and attendance path handle events that don't exist yet.
  - **Series are bounded** by a production's window, a season, or an end date. Nothing is generated indefinitely.
  - **Patterns:** weekly on chosen weekdays every N weeks; monthly by nth weekday or by date; plus dates added or skipped by hand. There are no yearly or sub-daily rules.
  - Recurrence works in wall-clock time, so a 7 PM rehearsal stays at 7 PM across DST changes.
  - **Org blackout dates** (holidays, venue closures) are skipped automatically by new series, and the editor shows which occurrences were skipped.
  - **Edits** apply to "this event", "this and following", or "all". An occurrence edited on its own keeps the fields it overrides when "all" is edited later.
- **Schedule changes:** if an event's date or times change after people have RSVP'd, their RSVPs stay but are marked "changed since you answered", and those people are notified. The admin can choose to reset the RSVPs instead.
- **Event status** is `scheduled`, `tentative`, or `cancelled`, replacing the `tentative` flag.
  - Cancelled events stay visible (struck through), appear in ICS feeds as `STATUS:CANCELLED`, and take no attendance. Their RSVPs are kept for history.
  - Tentative events appear as `STATUS:TENTATIVE`.
- **ICS feeds:**

  | Feed | Who | Contents |
  |---|---|---|
  | **My schedule** | One per person, across all their orgs | Events they're invited to or on the roster for. Off-roster events drop out. Events they declined stay in, marked "(not attending)" and `TRANSP:TRANSPARENT`; a personal setting can hide them. Their RSVP status shows in the title. |
  | **Org feeds** | Per person, per org-defined feed (e.g., Performances, Admin deadlines) | Events and tasks that person can see. Event types and tasks are assigned to a feed, and an event can override its type's feed. Tasks appear as all-day entries on their due date. |
  | **Public** | One per org; no token | Events marked `public` (concert listings). Uses start times, not call times. |

  - Personal feed URLs carry a secret token. The token is stored hashed, can be revoked and regenerated, and is cached at the edge per token with ETag (ADR-007).
  - Feeds never include `sensitive` values.
  - Calendar apps refresh subscribed feeds on their own schedule (Google can take most of a day), so the UI says so.
- **Calendar invites by email are not in v1.** Emails carry "Add to calendar" links to `.ics` downloads instead. Rejected for v1: iTIP invites (`METHOD:REQUEST`) and mapping Accept/Decline replies to RSVPs, because of client quirks, update and cancel sequencing, and inbound parsing.
- **Imports** bring in concrete events only; they don't try to detect series.

## ADR-026 Notification model (accepted 2026-10-11)

**2027-01-02.** [D11–14 and D17](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) support assignments, drafts, override notices and explicitly configured automatic delivery. Deduplicate by person, step and period by default. No sends from simulations, imports or historical recalculation. Respect [timing and environment gates](decisions/2027-01-02-operator-decisions.md#operations-and-environments) at delivery.


**Built (2026-11, #61).** Cron and replay share the write-free `planReportRun` and `planReminderRun` planners. Replays use inert tokens and the captured outbox (ADR-024).

**RSVP reminders (2026-12-29, #140).** The `recipient.unanswered_events` merge field excludes calendar-only events using the same effective invitation mode as production RSVP audiences. A template that uses this field skips a recipient whose list is empty. Scheduled runs count each such recipient in `reminder_run.suppressed_empty`.

**Built (2026-12-29, #69).** Reminders check approved leave on the org-local fire day and during the subject event (R9). Rules allow normal or low urgency and cap each recipient at 1–10 notifications in a rolling 1–365 day window. The default is one per day. Staff receive no copies.

**Built (2026-12-29, #139).** A notification tick catches up the last hour. Report planning runs read-only at the scheduled instant. Access uses the current wall clock at both planning and delivery.

**Built (2026-12-29, #68).** Phase 0 records inbox items and delivers only email. There are no domain-event sources yet. Until position aliases ship, Reply-To lists up to five active holders. Preferences, one-click unsubscribe and open tracking (#88) must ship before any org goes live. Both `org.go_live` and delivery use `liveMailReadiness()`. A live org can currently receive only account and security notifications. Every message still goes through the org mail gate.

This covers everything except list mail, which follows ADR-023's per-list delivery options. Entities are in [domain-model.md](domain-model.md) §11.

- **Channels:** the in-app inbox always gets the notification; push and email depend on preferences; SMS comes later.
- **Categories:** Schedule changes, Reminders, Mentions & comments, Bulletins, Tasks, Admin reports, Account & security.
  - Each person chooses channels per category, per org.
  - The org sets the default channels for each category and can make some categories **mandatory by email**. Account & security is always mandatory.
- **Urgency:**

  | Level | Example | Delivery |
  |---|---|---|
  | Urgent | Cancellation or reschedule of an event starting within 48 hours | Every enabled channel immediately, ignoring quiet hours |
  | Normal | Mention, new task, a reminder | Push and inbox, plus email per preference |
  | Low | Bulletin, comment on a followed item | Inbox plus the daily digest |

- **Members without the app:** if a person has no active push device, categories they set to push fall back to email automatically. There is no "unread after N hours, then email" escalation in v1.
- **Daily digest:** one per person across all their orgs, at a time they choose in their display zone (default 7 AM).
- **Quiet hours:** default 10 PM to 8 AM in the person's display zone. Push is held until quiet hours end, except for urgent notifications.
- **Inbox:**
  - One inbox **per org**.
  - Items are grouped by subject (event, thread, task), have read, done, and archived states, and offer inline actions (RSVP, acknowledge, open).
  - Items are kept for 1 year. The records they point to (RSVPs, comments) are kept as usual.
- **Reminder rules** replace the Tuesday nags, the welcome emails, and ChoirGenius's attendance reminders. Each rule is org-defined:
  - **Trigger:** relative to an event, a production's first event, or a task's due date; or recurring on a weekday at a time.
  - **Audience:** an expression evaluated at send time (e.g., `NotResponded` for the current production).
  - **Template, category, urgency, and Reply-To.**
  - People on approved leave on the day the rule fires are skipped, and events their leave marked are removed from the event list each person gets (interview, 2026-11-01). A person gets at most one message per rule per run, and each rule has a frequency cap.
  - Lifecycle emails (welcome, returner) are reminder rules triggered by a production's first event.
    - **Interview (2026-11-01):** their audiences refer to the rule's subject production, its previous production, and its season (domain model §5).
- **Templates:**
  - Org-authored templates use **sandboxed Liquid (LiquidJS)**. Each trigger has a typed catalog of merge fields, and fields classed `sensitive` are never in it.
  - Previews render against a real recipient, and test sends go to the author.
  - Built-in system notifications use templates owned by the code.
  - **Built (2026-12-29, #67).** [@tactus/notify](../packages/notify/README.md) renders org-authored Markdown with raw HTML disabled. LiquidJS uses strict variables and filters, own properties only, Liquid truthiness, empty globals and no partials, relative references or file reads. Each part allows 20,000 source characters, 100 ms and 1,000,000 allocation units. The `date_local` filter formats catalog instants with Temporal. Only code-owned templates can use `t` for ICU messages or supply HTML.
  - **Rendering (interview, 2026-11-01):** Liquid renders Markdown, which markdown-it turns into HTML with raw HTML off. Strings owned by the code are ICU messages (`intl-messageformat`), reached through a `t` filter.
- **Sender identity:**
  - From: `"<Org> via Tactus" <notify@<org>.jointactus.com>`, sent through the transactional configuration set (ADR-012).
  - Reply-To is a position chosen per rule or template (e.g., attendance@), or no-reply.
    - **Interview (2026-11-01):** Reply-To carries the position's current holders' own addresses, at most 5.
  - Personal notifications (mentions, comments) use signed `reply+<token>` addresses (ADR-023).
- **Unsubscribe:** every email in a non-mandatory category carries one-click List-Unsubscribe, which turns off email for that category in that org. Mandatory categories carry only a "manage preferences" link.
  - **Interview (2026-11-01):** preferences, one-click unsubscribe, and open tracking are deferred to #88, which must ship before any org goes live (ADR-024).
- **Read and open visibility:**
  - Admins can see in-app read status for every notification their org sent.
  - Email open tracking (a tracking pixel) is on, with no click tracking. Caveats:
    - Apple Mail Privacy Protection pre-fetches images, so opens are overcounted.
    - Under EU ePrivacy rules a tracking pixel may need consent, so it's an org setting.
    - The privacy policy and the member's preferences page disclose it.
- **Pipeline:**
  1. Domain events (ADR-022) and the scheduled rule runs feed a **notification planner** job.
  2. The planner resolves recipients, preferences, urgency, quiet hours, and leave. Then, in one transaction, it writes one Notification per recipient and enqueues one delivery job per channel.
  3. Delivery jobs send push (Expo), email (`OrgMailer`), or add the notification to the digest.
  - **Evaluation orgs** send email only to allowlisted addresses and capture the rest as CapturedMail (ADR-024). Time-travel replays render with the pretend instant.
  - **2026-11, #60.** The #68 delivery job uses the NotificationDelivery ID as the idempotency key and records `captured` from `OrgMailOutcome` for a captured recipient.
  - Push payloads and email bodies never carry `sensitive` values.

## ADR-027 Production ops (accepted 2026-10-11)

**2027-01-02.** [D10–11](decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) leave roster and eligibility decisions with authorized humans. An attendance warning can add one confirmation click. Record the override and notify configured recipients. Never weaken actual access controls.

It ships at cutover. Entities are in [domain-model.md](domain-model.md) §7 and §9.

- **Engagements** cover everyone who is hired or contracted: instrumentalists, soloists, conductors, accompanists, engineers.
  - **They form a separate roster per production**, kept apart from the volunteer RosterEntry.
    - `Roster(...)` audiences never include engaged people.
    - A new operand, `Engaged(prod, stage category, role?)`, selects them.
    - An org can build a saved audience that combines the two, but nothing combines them by default. Cantori never sends one message to both.
  - **Services:** each Engagement lists the events it covers. The fee is either flat or per service.
  - **Stages** are org-defined, and each maps to a fixed category: `prospect`, `offered`, `confirmed`, `declined`, `cancelled`. Reminder rules and tasks can trigger on stage changes.
  - **Checklist flags,** tracked separately from the stage: contract sent, contract signed, W-9 received, music sent, paid.
- **The Rolodex** is OrgPersons in a "Contractors" group, with instruments and tier as preset custom fields. "Last hired" and the hire count are derived from Engagements, not stored.
  - **Ranked call lists:** an org can keep an ordered list of people per role or instrument and work down it by hand. Automatic "offer down the list" hiring comes later.
- **Engaged people don't log in in v1.** Everything reaches them by email.
  - **Contracts:** generated as a PDF from an org template (Liquid, ADR-026) and emailed.
  - **Returning documents:** the signed contract and the W-9 come back through a **login-free upload link**. Each link is a signed token for one engagement and one purpose, and it expires once used.
  - **W-9s never travel by email,** to keep taxpayer IDs out of mailboxes and inbound-mail storage.
    - They go straight into storage, classed `sensitive`.
    - They are stored as-is, never parsed, and served only to admins through presigned URLs that force a download.
    - TINs are never stored as fields.
  - **PDF rendering** runs with no network access, so an org template can't be used to fetch internal URLs (the SSRF risk in ADR-021).
  - **Later:** in-browser signing through the same link, or a DocuSign adapter.
- **Payments** are recorded by hand (amount, date, method), with no payment processor. A year-end **1099 helper report** totals payments per payee for each calendar year.
- **Data classes:**
  - Fees and payment records are `personal`, but only org admins, the production's manager, and the engaged person can see them.
  - W-9 documents are `sensitive`.
- **Venues:**
  - A register holds each venue's address, capacity, "good for" tags, rates (custom fields), contacts, and notes.
  - Events reference a venue. "Last used" is derived from events.
  - A **VenueBooking** tracks a booking's status for each event (`hold`, `confirmed`, `contracted`, `paid`) and its cost.
- **Repertoire planning** is fluid. A **PlannedPiece** is a work placed either in the org's "someday" backlog or on a production.
  - Its status is `idea`, `proposed`, or `confirmed`.
  - Moving a piece between concerts, or to and from the backlog, is a drag that changes where it's placed. The audit log keeps the moves.
  - A piece can be planned before an edition is chosen.
  - **A production's set list is its confirmed pieces.**
  - The season board shows the backlog plus a column for every production, with total duration and premieres flagged.
- **Importers (ADR-024):**

  | Monday board | Tactus |
  |---|---|
  | Players | Engagements |
  | Rolodex | Contractor OrgPersons |
  | Venues | Venues |
  | Artistic Planning | PlannedPieces |

- **v2 ideas, not at cutover:**
  - Commissions.
  - Production checklists (templated tasks relative to the concert date).
  - Per-production cost roll-up.
  - Call sheets.
  - Stage plots and instrument layouts.
  - Travel and tours.
  - Union rules.
  - Rehearsal-only accompanist bookings.
  - Auto-hire.
  - Contractor logins.

## ADR-028 Public API auth and webhooks (accepted 2026-10-11)
Entities are in [domain-model.md](domain-model.md) §13.

- **Our own apps:**
  - **Web:** the SPA and the API share one host. Cloudflare serves the SPA from the CDN at `/` and routes `/api` to Cloud Run, through an edge Worker (ADR-013). Sessions use Better Auth's HttpOnly, `SameSite=Lax` cookie with the `__Host-` prefix (interview, 2026-11-01), plus CSRF protection.
    - **2026-11 (#25)** The web session uses `__Host-tactus_session` over HTTPS. ADR-021 requires matching Origin or Sec-Fetch-Site on cookie-authenticated writes and login, rejecting any contradictory signal.
    - **2026-11 design, offline implementation 2026-12-29 (#148).** The [edge configuration](../apps/edge/README.md) uses Workers static assets with SPA fallback and the generated `_headers`. Only `/api/*` runs the Worker first. It reserves the browser tunnel (#147) and proxies other API calls. The proxy replaces incoming trust fields with `x-tactus-edge-auth` from a secret binding and `x-tactus-client-ip` from a valid Cloudflare connecting IP. The API supports an optional origin lock that requires this shared credential on every request except `GET /api/v1/health`. Leave the lock off until the trusted edge overwrites that header. Client IP trust remains a separate setting.
  - **Native:** Better Auth bearer session tokens, kept in the OS secure store.
  - Both use the same endpoints and the same permission checks as third parties.
- **Third-party credentials:**

  | Kind | Acts as | Ships |
  |---|---|---|
  | **Service account** | A named org principal with role assignments and scopes, created by an org admin. Audit rows name it as the actor. | Cutover |
  | **Personal access token** | Me, in one org, limited to my permissions intersected with its scopes | Cutover |
  | **OAuth 2.1 app** (auth code + PKCE) | The approving user, limited to the scopes granted | After cutover |

  - Tokens are shown once and stored hashed. Each has a visible prefix, a last-used time, an optional expiry, and can be revoked.
- **Scopes:**
  - Each scope is a resource area plus `read` or `write`. The areas: people, schedule, attendance, rosters, auditions (added in the interview, 2026-11-01), music, mail, comms, production ops, admin.
  - Each credential also has a data-class ceiling. Reading an area's `sensitive` values requires that area's `read_sensitive` scope, and only org admins can grant it.
    - **Interview (2026-11-01):** this replaces a single `sensitive:read` scope. Sensitive reads are granted per area for roles as well as credentials, not only to org admins; e.g., an auditions role can read audition notes. The role matrix is in domain model §5. A credential's data-class ceiling intersects with it once credentials ship.
    - **#159 (2026-12).** The six-role checker evaluates `area:access` on a tenant-visible target at wall time using live group membership (domain model §5). Neither `read` nor `write` implies `read_sensitive`. A scoped section leader can read event attendance across the org. Attendance edits and access to notes and leave reasons require checking the affected person in the group. An org capability list alone cannot authorize those operations. Personal profile fields still require `admin:read` (W6), and sensitive custom fields remain admin-only (C11).
    - **#160 and #161 (2026-12).** Org commands evaluate the affected target inside the transaction. A production manager may create events only in a managed production. Moving an event checks both the existing event and the destination under a transaction lock. The API request checker (#144) caches answers only for the current request.
  - **A credential never exceeds its owner's permissions.**
- **Conventions:**
  - Versioned under `/v1`. Only additive changes within a version. A breaking change means a new version, with at least 12 months of overlap and `Deprecation` / `Sunset` headers.
  - Cursor pagination, ordered by UUIDv7.
  - Every POST accepts an `Idempotency-Key` header, remembered for 24 hours per credential.
  - Errors are RFC 9457 `problem+json`.
  - The OpenAPI spec is published, along with a generated TypeScript SDK under MIT.
- **Rate limits:**
  - Cloudflare rules limit each IP at the edge.
  - In the app, a Postgres-backed token bucket (the `RateLimiter` interface, ADR-006) limits each credential and each org.
    - **Interview (2026-11-01, #142):** the buckets live in a global table, audited like every other.
  - Over the limit, the API returns 429 with `Retry-After` and `RateLimit` headers.
  - **Built (2026-12-28, #142).** Sign-in uses the Postgres `RateLimiter` with pseudonymous bucket keys (ADR-006). A refusal returns the `rate-limited` problem, `Retry-After` in seconds and structured fields `RateLimit-Policy` and `RateLimit` ([IETF draft 12](https://www.ietf.org/archive/id/draft-ietf-httpapi-ratelimit-headers-12.html)). Per-credential and per-org limits remain future work.
  - Limits are generous; patron tiers can raise them once metering exists.
- **Webhooks:**
  - **Source:** the domain event log (ADR-022), through a **curated public event catalog** versioned with the API: `person.created`, `rsvp.changed`, `attendance.recorded`, `roster_state.changed`, `event.changed`, `event.cancelled`, `engagement.stage_changed`, `form.submitted`, `message.sent`, … Internal domain events aren't exposed by default.
  - **Payload: thin, plus a summary.**
    - An envelope (id, type, org, `occurred_at`, actor), the resource ID, and a small summary with no `sensitive` values (e.g., the event title and the RSVP value).
    - Receivers fetch details through the API, which applies the credential's *current* permissions.
  - **Ownership:** each subscription belongs to a service account or a PAT, and events are filtered by that credential's scopes.
  - **Delivery:**
    - Follows the **Standard Webhooks** spec: an HMAC signature, `webhook-id` and `webhook-timestamp` headers, and secret rotation.
    - At-least-once, with no ordering guarantee.
    - HTTPS only, through the guarded client (ADR-021). URLs that resolve to, or redirect to, private addresses are rejected both when subscribing and at delivery.
    - Exponential retries for about 3 days. After that the endpoint is disabled automatically and the org's admins are emailed.
    - Admins get a delivery log and can replay deliveries.
- **Zapier:** an official public Zapier app comes after cutover, built on OAuth 2.1 and REST-hook subscriptions (the webhook subscribe API). Until then, Zapier's generic webhook and API-key steps work.
- **Public, unauthenticated endpoints** (public event feeds and widgets, public form submissions, upload links, unsubscribe):
  - Bot protection goes behind a `HumanCheck` adapter. Our cloud uses Cloudflare Turnstile; the open default for self-hosters is a honeypot plus a time-to-submit check.
  - Rate limits per IP and per form.
  - Responses never reveal whether a person exists.

## ADR-029 Org signup gate and abuse controls (accepted 2026-10-11)

**2027-01-02.** [D26](decisions/2027-01-02-operator-decisions.md#operations-and-environments) ties the SES production-access application to demonstrated anti-abuse controls. Preserve separate signup and live-mail gates.

Entities are in [domain-model.md](domain-model.md) §14.

- **Gate:**
  - Until cutover, only the operator creates orgs.
    - **Built (2026-11, #30):** the operator is a person with a `platform_operator` row, which only the migrator writes (`pnpm --filter @tactus/db db:grant-operator <personId>`, for the deploy pipeline or break-glass use); the app role can only read it. The `operatorOnly` policy in `@tactus/commands` gates `org.create`, `person.create` and linking an account pending consent. Other org writes use target-specific capabilities (#160, #161, C12) or explicit self-service or system rules. See "People and orgs" in [`packages/db/README.md`](../packages/db/README.md#people-and-orgs).
  - After cutover, an **org request form** (name, website, type, size, contact) feeds an operator approval queue. Approval may be automated later, once there are trust signals to base it on.
- **Eligibility:** performing-arts groups (choirs, bands, orchestras, theater, dance) of any legal form, nonprofit or informal.
  - The Acceptable Use Policy bans commercial marketing lists and any use outside an ensemble.
  - Groups for minors are deferred (the beachhead decision).
- **Probation tier for new orgs:**
  - List and notification email is capped per day (e.g., at 3× the org's people count), and the storage quota is lower.
  - Importers remain available.
  - Probation lifts automatically after N weeks of healthy bounce and complaint rates, or by operator action.
  - The per-org SES circuit breakers (ADR-012) apply on top.
- **List consent:**
  - Anyone added by import or by an admin gets a one-time **"You've been added to <Org> on Tactus"** notice, with one-click opt-out, before any list mail reaches them. For Cantori, this notice goes out at go-live.
  - Public list signups (widgets) require double opt-in.
  - During probation, bulk additions above a threshold are held for operator review.
- **Storage abuse:**
  - Per-org storage quotas by tier.
  - No public file links (already decided).
  - Only allowlisted file types can be uploaded.
  - An alert fires when a file's downloads far exceed the org's people count.
  - **DMCA:** a registered agent, plus takedown and counter-notice tooling in the operator console.
- **Reports and enforcement:**
  - Every email footer and every public page has a **"Report abuse"** link, which feeds an operator moderation queue.
  - **Enforcement state per org:**

    | State | Effect |
    |---|---|
    | `active` | Normal |
    | `restricted` | No outbound mail and no public pages |
    | `suspended` | Read-only for admins; export still works |

  - Every enforcement action is audited and the org's admins are notified. They can appeal by email.
- **Operator access to tenant data:**
  - The operator console shows only org metadata, usage, and health.
  - Seeing tenant data requires a **time-limited support grant** from an org admin (72 hours by default), and the org can see what was accessed.
  - Without a grant, only break-glass access works (ADR-021). It is logged, and the org is told afterward unless the law prohibits it.
- **Authentication abuse:**
  - One-time code and magic-link requests are rate-limited per address and per IP, and a HumanCheck (ADR-028) kicks in after repeated requests. The HumanCheck waits for Phase 1 (interview, 2026-11-01).
  - **Built (2026-12-28, #142).** Check the IP and normalized address before looking up the login. Code requests have a capacity of 5 per address and 20 per IP. Verification has 10 per address and 30 per IP. Each bucket refills linearly by its capacity per wall-clock hour. The start and finish passkey policies each have 30 per IP, ready for #141. HumanCheck is deferred to Phase 1.
  - A code is locked out after 5 wrong attempts.
  - Login responses never reveal whether an account exists.
  - People can see their sessions and sign them out remotely.
  - Passkeys are encouraged for admins.
- **Abandoned orgs:**
  - No logins for 12 months: warning emails at 12 and 15 months.
  - `suspended` at 18 months.
  - Purged at 24 months, after a final notice with an export link.
  - Patron orgs are exempt.

## ADR-030 Mobile offline (accepted 2026-10-11)
- **No sync engine.**
  - The native apps persist TanStack Query's cache on the device (SQLite or MMKV).
  - Offline writes go into an **outbox of idempotent API commands**, each with an `Idempotency-Key` (ADR-028), and are replayed when the device is back online.
  - The server stays the source of truth.
  - Rejected: PowerSync, ElectricSQL, and Zero. Each is another always-on service with logical replication and a second permission model alongside RLS.
- **Readable offline:**
  - My schedule: upcoming events in all my orgs, my RSVPs, call times, venues.
  - The directory: names, photos, and sections, plus the `personal` fields people chose to share with the org.
  - Policy documents and the handbook.
  - Learning tracks for productions I chose to download, cached inside the app for its offline player.
- **Writable offline:**
  - RSVPs.
  - Attendance marks (by section leaders and admins).
  - Check-in, both kiosk and self check-in.
  - Recording capture. Recordings upload later through resumable S3 multipart upload with presigned parts.
- **Conflicts:**
  - Each queued write carries the time it was made on the device as its `recorded_at`. On arrival it's clamped so it can't be later than the server's current time, or earlier than the start of the device's offline window.
  - **The write with the latest `recorded_at` wins.** Both versions are kept: the winner in the audit log, and the loser in the domain event log.
    - **Interview (2026-11-01):** a losing write changes no row, so it writes no audit row. Instead it emits a `*.write_superseded` domain event (e.g., `rsvp.write_superseded`) carrying its value and `recorded_at`.
    - **Built (2026-11, #34):** `rsvp.record` and `attendance.record` keep a losing write as `rsvp.write_superseded` or `attendance.write_superseded`, not an audit row. A real mark beats a leave mark whatever the times, and `recordedAt` is clamped to no later than now. See "Attendance" in [`packages/commands/README.md`](../packages/commands/README.md#attendance).
  - Existing rules still apply; for example, a real attendance mark beats a leave mark.
  - If someone's write lost, the app shows them the final value.
- **Kiosk devices:**
  - An admin pairs a tablet by QR code. Pairing creates a `kiosk` credential scoped to check-in for one org.
  - The kiosk can read the expected roster for the day's events (names, photos, sections) and write check-ins. Nothing else.
  - It preloads the day's roster, works fully offline, and queues check-ins.
  - Admins can revoke it remotely.
- **Score and file downloads:**
  - Members download files for chosen productions, usually on a tablet over Wi-Fi.
  - Files can be saved outside the app or opened in apps like forScore, from the share sheet. On iOS that's "Save to Files" or "Open in…"; on Android it's the Downloads folder.
  - **Once a file leaves the app, Tactus doesn't control it.** The org is responsible for licensing, per the Terms of Service.
  - There are still no public links (product requirements, "Risk policies").
- **Device data hygiene:**
  - `sensitive` values are never cached on a device. Member-flow endpoints don't return them, and admin endpoints are excluded from the persisted cache.
  - The cache is keyed by person, so a shared device can't leak data between accounts.
  - Signing out wipes all cached data and the outbox for every org on that device.
  - When a sync shows a person has lost access to an org, that org's cached data is dropped, including cached tracks.
  - Admins can turn on an optional biometric app lock.
- **The web app is online-only.** Web parity (product gap 9) covers flows, not offline use. A service worker caches only the app shell, for fast loads.

## ADR-031 Metering and quotas (accepted 2026-10-11)

**2027-01-02.** [D30](decisions/2027-01-02-operator-decisions.md#operations-and-environments) prioritizes essential services, pins, staging, active previews and then idle or experimental work. Reclaim expired environments first and prefer suspension. Report shortfalls without raising the cap.

- **Two things are metered:**
  - Storage bytes: files, recordings, archives.
  - Outbound email per month: list mail and notification mail together.

  People, logins, API calls, and push notifications are not metered. Rate limits (ADR-028) cover API abuse.
- **Tiers:**

  | Tier | Storage | Email / month | Price |
  |---|---|---|---|
  | Probation (ADR-029) | Lower | Capped per day | Free |
  | **Free** | 25 GB | 25k | Free, fully featured |
  | Patron | 100 GB | 100k | ~$60/yr (roughly cost × 2) |
  | Patron+ | Custom | Custom | Custom, for very large orgs |

  For scale: a 150-person choir sending 50 emails per member per month uses about 7.5k emails, which costs roughly $0.75 at SES rates.
- **Over the limit:**
  - Admins get warnings at 80% and 100%.
  - Over 100%, **only new uploads and new list sends are blocked.**
  - These are never blocked: reads, exports, RSVPs, attendance, login codes, account and security mail, and urgent schedule notifications.
  - Each org gets one automatic 30-day grace period per year.
- **Payments go through Open Collective,** via a fiscal host: donations and recurring patron tiers, with a public ledger.
  - There's no payment processor in the app.
  - The operator applies tier changes by hand at first, and later automates them with Open Collective webhooks.
- **Implementation:**
  - Usage counters live in Postgres, per org, per metric, per day. Each is updated in the same transaction as the send or the completed upload.
  - File sizes are recorded when an upload completes, and a nightly job reconciles them against R2.
  - Quota checks read the counters.
  - Self-hosted instances have quotas off by default.
- **Transparency:**
  - A public page shows monthly platform costs, donations, and aggregate usage, as lichess does.
  - Each org's admins have a usage page.

## ADR-032 Accessibility and internationalization (accepted 2026-10-11)
- **Accessibility target:**
  - **WCAG 2.2 AA for member flows** on web and native at cutover.
  - Admin views aim for AA, best effort, before public signup opens.
  - CI requires axe checks in Playwright and the native accessibility lint checks.
  - Core flows get a manual screen-reader pass (VoiceOver and TalkBack) before each store release.
  - An accessibility statement is published.
- **For older and low-tech members (product gap 8):**
  - Large default type, and layouts that hold up with OS text scaling at 200%.
  - Tap targets of at least 44pt.
  - No icon-only buttons in member flows.
  - Plain-language copy, reviewed against a readability target of about grade 8.
- **i18n:**
  - English only at cutover, but the code is **ready to translate from day 1**:
    - Every UI string goes through ICU MessageFormat, with FormatJS (chosen in the interview, 2026-11-01).
    - Dates, numbers, and currency are formatted for the locale via Intl and Temporal.
    - Sentences are never assembled by concatenation.
    - Layouts are RTL-safe (CSS logical properties).
  - Community translation through Weblate starts after cutover.
- **Locales:**
  - Each org has a locale for the text Tactus generates.
  - Each person can set a UI locale, which overrides the org's.
  - Content the org writes (templates, event titles, the handbook) stays in whatever language it was written in. There's no multi-language org content.
- **Built (2026-11, #70):** CI proves strings go through the catalog by loading each page in a pseudo-locale (`en-XA`) and failing on unaccented text. Axe runs with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, and `wcag22aa`. A source scan refuses physical-direction utilities and properties. Base type is 18px.

## ADR-033 Self-serve support (accepted 2026-10-11)
These ship before public signup opens. They address product gap 8: a solo operator can't offer hand-holding support.
- **In-app contextual help:** every view has a "?" explainer that links to the docs.
- **Docs site,** versioned in the monorepo:
  - Task-oriented guides.
  - Migration guides for ChoirGenius, Chorus Connection, and HarmonySite.
- **Community forum** for org admins (Discourse or GitHub Discussions).
- **Onboarding checklist** for new org admins: import, then sections, then the first production, then inviting members.
- **Public demo org** seeded from a named fictional profile (ADR-024). Identify it as fictional and allow the operator to choose the scenario. Visitors can switch between personas (member, section leader, admin). It's read-only, so no visitor can post content that others see.
- **Member help goes to the member's own org first.**
  - A "Get help" button reaches a position the org chooses (e.g., membership@).
  - The platform forum is for admins.
  - Login problems have a self-service troubleshooter: wrong email, codes not arriving, the spam folder.
- **Outages:**
  - A public status page, hosted outside our own stack.
  - An in-app banner during incidents.
  - A published postmortem for every incident that affects users.
- **Not planned:** an AI help assistant, or email support with an SLA.

## ADR-034 Legal entity, GDPR roles, and analytics (accepted 2026-10-11)
- **Legal party:**
  - **Until cutover, Cantori is the only tenant.** Cantori is the controller of its data. The operator will process that data as a Cantori volunteer, under a short data-handling agreement with Cantori's board that must be signed before the first real import (#78).
  - **Before public signup opens,** Tactus gets a legal home that can sign DPAs: a fiscal sponsor (such as an Open Collective host), an LLC, or a nonprofit. **Signup stays closed until it exists** (ADR-029).
- **Controller and processor split:**

  | Data | Controller | Tactus's role |
  |---|---|---|
  | Global Person profile and login (ADR-009) | Tactus | Controller |
  | Platform security and abuse data: suppression list, abuse reports, auth logs, OrgRequests, enforcement records | Tactus | Controller |
  | Public cost and usage page | Tactus | Controller (aggregates only) |
  | Everything in a tenant: OrgPersons (including the org's copy of shared profile fields), attendance, mail archives, forms, engagements, ledger | The org | Processor, under the Tactus DPA |

  - **Data-subject requests about org data are forwarded to that org.** Tactus answers directly only for the data it controls. For example, account deletion removes the global profile (ADR-009).
  - Choices with privacy weight inside a tenant belong to the org as controller. One example is email open tracking (ADR-026), which is an org setting.
- **EU orgs** can join once signup opens. Transfers are covered by the DPA with Standard Contractual Clauses, plus our sub-processors' EU-US Data Privacy Framework certifications. EU data residency waits for region-pinned deployments (ADR-008).
- **Analytics:**
  - The product has **no third-party analytics or tracking scripts**.
  - Usage is measured server-side as privacy-preserving aggregates only: feature usage counts per org, with no per-person profiles.
  - The marketing site may use cookieless analytics.

## ADR-035 Ledger (accepted 2026-10-11; ships v1.x, after cutover)
Cantori doesn't track dues or balances in ChoirGenius, so the ledger can wait until after cutover. Entities are in [domain-model.md](domain-model.md) §15.

- **Model:**
  - Each person has one account per org, made of **append-only entries**: `charge`, `payment`, `credit` (covering waivers, discounts, and scholarships), and `reversal`.
  - **The balance is the sum of the entries.** A mistake is corrected with a reversal entry that points to the original; entries are never edited.
  - Each org has one currency.
  - **This is not double-entry bookkeeping.** The treasurer's accounting tool remains the books of record.
  - Contractor pay (ADR-027) is a separate payables record, not part of this ledger.
- **Features:**
  - **Fee schedules:** an amount, a frequency (season, term, or year), the audience it applies to, a due date, and grace days. Schedules generate charges.
  - **One-off charges** to an audience (attire, tour fee, music deposit).
  - **Credits** for waivers, discounts, and scholarships. The reason is `sensitive`.
  - **Payment instructions:** the org's Venmo, Zelle, or cheque details, plus a memo code per person.
  - **"I paid" self-reports** by members, which an admin confirms to create the payment entry.
  - **Receipts** by email. Balance and overdue reminders run through reminder rules (ADR-026).
  - **Audience operand** `LedgerStatus(paid | owing | overdue)`.
  - **CSV export** for the treasurer's accounting tool.
- **Access:**
  - Amounts are `personal`, visible to the person, org admins, and a new built-in **`treasurer`** role.
  - The `app` database role has no `UPDATE` or `DELETE` on ledger entries. Only tenant purge and person purge remove them, as with the audit table (ADR-022).
- **Deferred to v2:**
  - A payment processor, behind a `PaymentProvider` adapter whose open default is manual payment.
  - Bank or Venmo CSV import for reconciliation.

---

## Delivery staging toward Sept 2027
**The data model is multi-tenant from day 1, but public org signup stays gated until after Cantori's cutover.** That defers most of the abuse risk (open gap 3) and support load (open gap 8).

| Phase | Target | Scope |
|---|---|---|
| **0** | ~Mar 2027 | Core model; the ChoirGenius and Monday importers in the in-app wizard; time travel; the `cantori-attendance` reports rebuilt as configurable features. Operator-only, on real Cantori data in an `evaluation` org (ADR-024). |
| **1** | Sept 2027 (cutover) | RSVP, attendance, and check-in; outbound lists replacing Gaggle; music library; auditions; production ops; inbound mail and archives; the remaining importers. Native apps reach beta around summer 2027 and are in the stores at cutover. **Big-bang cutover:** a final import in Aug 2027, then members move to Tactus for the fall season, and ChoirGenius, Monday, and Gaggle become read-only. |
| **Deferred past Sept 2027** | | Everything tagged "later" in the product requirements |

Each phase is a GitHub milestone (ADR-020). These target dates do not gate the start of engineering. Keep external deadlines, explicit product gates and operator approvals.

## Operator work
Accounts, grants, and vendor applications are tracked as `type:operator` issues in the Tactus project. Done so far: `jointactus.com`, registered on 2026-10-11 (ADR-012, ADR-013).

**Funding notes:**
- Google for Nonprofits gives Workspace only. On GCP it's just the standard free tier.
- Cantori's nonprofit credits are used only for the testbed and Cantori's own tenant, never to host other orgs. The future Tactus entity (ADR-034) or its fiscal sponsor applies for its own (e.g., NLnet for open-source grants).

## Open questions
New questions are filed as issues in the Tactus project.

- **OQ-71-7 (#71 W4) resolved 2026-12-24.** The operator chose Option A for the question raised in the 2026-11-01 interview. See [ADR-022](#adr-022-time-axis-and-change-history-accepted-2026-10-10) for the exact writes allowed in `withAuthScope()`.
