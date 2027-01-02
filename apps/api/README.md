# @tactus/api

The HTTP API: Hono and `@hono/zod-openapi` on Node, served at `/api/v1/…` ([ADR-003](../../docs/technical-design.md#adr-003-api-hono--zod-openapi-on-node-lts-api-first), [ADR-028](../../docs/technical-design.md#adr-028-public-api-auth-and-webhooks-accepted-2026-10-11)). Each Zod schema drives runtime validation, the OpenAPI spec, and the generated client in [`@tactus/api-client`](../../packages/api-client/README.md).

```sh
pnpm --filter @tactus/api build
PORT=8080 pnpm --filter @tactus/api start   # node --import ./dist/instrument.js dist/main.js
```

| Route | In the spec? | |
|---|---|---|
| `GET /api/v1/health` | Yes (`getHealth`) | Liveness only; no database check |
| `GET /api/v1/openapi.json` | No | The OpenAPI 3.1 document |
| `GET /api/docs` | No | Swagger UI, sandboxed (see below) |
| `POST /api/v1/auth/email-code` | Yes (`requestEmailCode`) | Request an email code |
| `POST /api/v1/auth/email-code/verify` | Yes (`verifyEmailCode`) | Exchange a code for a session |
| `POST /api/v1/passkeys/registration-options` | Yes (`startPasskeyRegistration`) | Get WebAuthn creation options |
| `POST /api/v1/passkeys` | Yes (`finishPasskeyRegistration`) | Verify a passkey and save its optional label |
| `GET /api/v1/passkeys` | Yes (`listPasskeys`) | List the signed-in person's passkeys |
| `DELETE /api/v1/passkeys/{passkeyId}` | Yes (`deletePasskey`) | Remove an owned passkey |
| `POST /api/v1/auth/passkey/options` | Yes (`startPasskeySignIn`) | Get a usernameless WebAuthn challenge |
| `POST /api/v1/auth/passkey/verify` | Yes (`finishPasskeySignIn`) | Verify an assertion and issue the session |
| `GET /api/v1/session` | Yes (`getSession`) | Read the person and session |
| `DELETE /api/v1/session` | Yes (`signOut`) | Sign out and clear the cookie |
| `GET /api/v1/me/orgs` | Yes (`listMyOrgs`) | List my accessible orgs by name |
| `GET /api/v1/orgs/{orgId}/me` | Yes (`getMyOrgMembership`) | My OrgPerson ID, display name, org summary and sorted org-wide capabilities |
| `GET /api/v1/orgs/{orgId}/people` | Yes (`listPeople`) | Directory with active sections |
| `GET /api/v1/orgs/{orgId}/people/{orgPersonId}` | Yes (`getPerson`) | Profile, section history, current groups and positions |
| `GET /api/v1/orgs/{orgId}/seasons` | Yes (`listSeasons`) | Seasons with inclusive local dates |
| `GET /api/v1/orgs/{orgId}/productions` | Yes (`listProductions`) | Production summaries, optionally filtered by `seasonId` |
| `GET /api/v1/orgs/{orgId}/productions/{productionId}` | Yes (`getProduction`) | Production with events ordered by start and ID |
| `GET /api/v1/orgs/{orgId}/events` | Yes (`listEvents`) | Events overlapping a time window |
| `GET /api/v1/orgs/{orgId}/events/{eventId}` | Yes (`getEvent`) | Event, parent production and last schedule change |
| `/api/v1/orgs/{orgId}/mail-allowlist/…` | Yes | Manage permitted addresses during evaluation |
| `/api/v1/orgs/{orgId}/captured-mail/…` | Yes | List and read captured mail |
| `GET /api/v1/orgs/{orgId}/report-kinds` | Yes (`listReportKinds`) | Registered reports and their parameter schemas |
| `/api/v1/orgs/{orgId}/report-schedules/…` | Yes | Manage report schedules and list runs |
| `GET /api/v1/orgs/{orgId}/reports/pre-rehearsal` | Yes (`getPreRehearsalDashboard`) | [Pre-rehearsal dashboard](#pre-rehearsal-dashboard) |
| `/api/v1/orgs/{orgId}/reports/pipeline/…` | Yes | [Next-production pipeline](#next-production-pipeline) |
| `/api/v1/orgs/{orgId}/reminder-rules/…` | Yes | Install presets, manage rules and list runs |
| `GET /api/v1/orgs/{orgId}/message-templates` | Yes (`listMessageTemplates`) | Up to 500 templates by name |
| `GET /api/v1/orgs/{orgId}/message-templates/{templateId}` | Yes (`getMessageTemplate`) | Read one template |
| `POST /api/v1/orgs/{orgId}/message-templates` | Yes (`createMessageTemplate`) | Create a template |
| `PUT /api/v1/orgs/{orgId}/message-templates/{templateId}` | Yes (`updateMessageTemplate`) | Replace the name, subject and body |
| `DELETE /api/v1/orgs/{orgId}/message-templates/{templateId}` | Yes (`deleteMessageTemplate`) | Delete a template |
| `GET /api/v1/orgs/{orgId}/message-template-catalogs` | Yes (`listMergeFieldCatalogs`) | Sorted merge fields for autocomplete |
| `POST /api/v1/orgs/{orgId}/message-templates/preview` | Yes (`previewMessageTemplate`) | Render a saved template or draft |
| `POST /api/v1/orgs/{orgId}/message-templates/test-send` | Yes (`testSendMessageTemplate`) | Test by email to yourself |
| `/api/v1/orgs/{orgId}/imports/…` | Yes | [Import wizard](#import-wizard) |
| Anything else | No | A 404 `not-found` problem, for any method. There's no 405. |

The app serves the full `/api/v1` path itself, so local, self-host, preview, and production URLs match. The spec has no `servers` entry; a client's `baseUrl` is just the origin.

## Composition root and `createApp`

[`src/main.ts`](src/main.ts) is the place that creates the API's real dependencies ([`src/instrument.ts`](#sentry) runs before it) (the [worker](#the-worker) has its own composition root):

- It creates the `SystemClock` and the redacting logger from `@tactus/observability`, in the [Cloud Logging format](../../packages/observability/README.md#cloud-logging-format) with trace fields when `GOOGLE_CLOUD_PROJECT` is set.
- When Sentry was started, it gives the app an `ErrorReporter` that sends to it.
- It reads `PORT`, an integer from 1 to 65535 that defaults to 8080, and exits 1 with a clear message if `PORT` is invalid.
- It serves the app with `@hono/node-server`. On `SIGTERM` or `SIGINT` it stops accepting connections, lets in-flight requests finish, and exits 0.

`createApp` in [`src/app.ts`](src/app.ts) builds the `OpenAPIHono` app from [`AppDeps`](src/context.ts). The composition root supplies separate platform and org mailers, the report registry, import schemas and flags, and the credential writer when configured. Nothing in `src/` holds a module-level clock, logger, server, or app, and a test enforces it. Tests build as many apps as they like with a `FixedClock` and call them in process with `app.request()` or `app.fetch()`. The socket test uses the guarded test client on the server’s loopback port. `startServer()` and `parsePort()` in [`src/server.ts`](src/server.ts) are exported for tests.

## Configuration

Set `DATABASE_URL` to a PostgreSQL URL for `tactus_app`. The API checks the role before listening. Set `TACTUS_APP_ORIGIN` to the HTTPS origin. Local HTTP is available on localhost and 127.0.0.1. Supply at least 32 random bytes in hex or canonical Base64 as `TACTUS_AUTH_SECRET`. The 48-byte Base64URL secret generated by Compose also works. Configure [mail delivery](../../packages/mail/README.md) and set `TACTUS_AUTH_MAIL_FROM` to a sender on an allowed domain. Invalid configuration stops startup. Diagnostics name the variable and omit its value.

`TACTUS_ENV` accepts `local`, `preview`, `staging` or `production`. Existing SMTP and SES callers that omit it keep the local default. An empty or unknown value fails startup. Previews require the `dev` capture provider and refuse SES and SMTP. In staging the API and worker require `TACTUS_STAGING_MAIL_POLICY_FILE` for [external delivery](../../packages/mail/README.md#staging-delivery), including login codes. The operator must supply a private read-only policy before activation.

### Preview mail (inactive)

The API has an opt-in transport for disposable PR previews. There is no deployment or preview workflow enabling it. Anyone who can reach the page can read sign-in codes and sign in as a synthetic user. Before activation, require the [external preview gateway](../edge/README.md#preview-access) to authorize every preview request outside PR code, including inbox and sign-in. Verify independent direct-origin denial including health checks (#385). The API origin lock below cannot substitute for preview authorization. Keep all real identities, credentials and member data out of these databases and never include a code in logs or screenshots.

- The separate `apps/api/dist/bin/dev-mail-setup.js` job expects `TACTUS_ENV=preview` and an explicit preview admin `DATABASE_URL` after migration. Only this job creates `tactus_dev.dev_mail_message`. The admin owns it. Only `tactus_app` receives schema usage and table select, insert and delete. Public migrations never create this schema.
- Seed the disposable database normally. Before starting the API, use the separate [preview administrator login step](../../packages/synthetic/README.md#preview-administrator-logins) with the app role. It derives reserved `example.test` logins only for freshly seeded administrators and leaves verification to the email code flow.
- Only the API with both `TACTUS_ENV=preview` and `TACTUS_MAIL_PROVIDER=dev` loads this transport. It still needs allowed sender domains and a matching auth sender. Use `mail.example.test` and a sender such as `login@mail.example.test`. SMTP and SES settings are unused. Compose continues to use SMTP.
- Setup, startup, every send and every page read require full visibility of the global org and platform operator tables. Every org must be in evaluation with a slug starting with `synthetic-`. Any platform operator blocks preview mail, even one with an `example.test` login. The API also checks the storage structure, ownership and permissions. A failed check stops setup or startup, refuses capture or returns 404 for the page.
- `GET /dev/mail` is an uncached, script-free HTML page outside OpenAPI. It shows up to ten provisioned admin login addresses per org. Contact addresses never confer sign-in access. Request an email code for a listed account and read its message on this page. Only addresses at `example.test` or its subdomains are accepted.
- Only platform mail reaches the preview transport. An org allowlist cannot override the fixture domain check on senders, recipients, copies or reply addresses. It retains the newest 200 plain-text messages and shows the newest 50. The org mail gate and its separate evaluation outbox are unchanged.

### Optional origin lock

Leave `TACTUS_EDGE_SECRET` unset in Compose, previews and any environment without a trusted edge. Enable the [origin lock](src/edge-auth.ts) only after the edge replaces any incoming `x-tactus-edge-auth` with its own secret. Use a separate random secret for each environment. The API requires at least 32 visible ASCII bytes, excluding commas and whitespace, and compares the literal header value using `timingSafeEqual` on SHA-256 digests. An empty or invalid setting stops startup.

With the lock enabled, only `GET /api/v1/health` can omit the credential. That probe ignores session cookies. Missing or incorrect credentials on any other request, including docs and unknown paths, return a 403 `forbidden` problem before CSRF, session lookup or body parsing. The usual session and permission checks still apply after the origin check.

### Client IP

Enabling the lock leaves client IP handling unchanged. Leave `TACTUS_CLIENT_IP_HEADER` unset to use the socket address. Set it to one field name such as `x-tactus-client-ip` only when the origin accepts requests exclusively from a trusted proxy that overwrites that field. Otherwise clients can choose their own buckets. IPv6 clients share a /64. Missing, malformed or multi-address values share the unknown bucket.

## Authentication

The auth and session operations wrap Better Auth. Send JSON with `email` to request a code. Within the rate limits, the response is an empty 202 for known and unknown addresses and for mail delivery failures. Only a provisioned login receives mail. Inline mail can still affect timing. Set `TACTUS_BOOTSTRAP_EMAILS` on the long-running worker to a comma-separated list. Every five minutes, `auth.bootstrap_people` provisions missing people through `person.create`. An absent or blank list disables provisioning. Remove an address from the list before deprovisioning its login.

The [passkey routes](src/routes/passkeys.ts) use Better Auth's passkey plugin for registration, verification and session creation. Return the signed HttpOnly challenge cookie with the response within five minutes. Verification consumes the challenge even on ordinary failures. Send the browser's WebAuthn JSON as `response` with an optional registration `name` of up to 60 characters. The request body limit is 16 KiB. Registration requires a session created within the last 24 hours. The API decodes the attestation with `@simplewebauthn/server` before plugin verification and accepts only `fmt: none` with an empty statement. This keeps verification offline. Rejected attestation objects also consume their signed challenge. On a 401, sign in again before requesting new options. No email or credential list is needed to start sign-in. Both sign-in operations have separate 30-per-hour IP budgets.

Expired challenges cannot be used. A bounded cleanup job for abandoned challenges remains follow-up work.

[Sign-in policies](src/auth/limits.ts) charge the IP and normalized email before account lookup. Requests allow a burst of 20 per IP and 5 per email. Verification allows 30 per IP and 10 per email. Each refills continuously at that many tokens per hour. All instances share Postgres buckets. Rotating `TACTUS_AUTH_SECRET` changes their HMAC keys and starts fresh budgets.

Verify with `email` and a six-digit `code`. A new code replaces the old one. The code expires after ten minutes or five wrong attempts. Success and session lookup return the person and session. The signed `__Host-tactus_session` cookie lasts 30 days, uses Secure, HttpOnly and SameSite=Lax, and has path `/` and no Domain. Local HTTP uses `tactus_session` without Secure. Sign-out returns 204 even without a session.

The adapter stores email codes under a keyed identifier derived from the normalized login. Apply migration `0089_first_verification_audit` before switching all API instances to this format. Avoid running mixed versions or secrets. Users with an outstanding code must request another after the switch or after rotating `TACTUS_AUTH_SECRET`. The new adapter ignores legacy identifiers. Updating or deleting those rows would copy the original address into a new audit snapshot, so this change leaves them and existing audit history untouched. Keep the migration in place and fix forward. Reverting the adapter would resume writing plaintext identifiers and could accept an unexpired legacy code.

For in-process tests, call `setupWithDb(freshDb)`, provision a synthetic person with a login and pass the app and person ID to [`sessionCookieFor(app, personId)`](src/fixtures/auth.ts). Use its return value as the Cookie header. The fixture never registers an HTTP sign-in shortcut.

## Import wizard

All paths below start at `/api/v1/orgs/{orgId}/imports`. Reads require the org-wide `admin:read` grant. Writes require `admin:write` and run as the session actor. Time travel permits reads and blocks changes. Poll a running import every two seconds. During mapping, `GET /runs/{runId}` returns a fresh `progress.mappingId` for each pass, including after decisions are recorded or reset.

**Import jobs are off by default.** Checks and runs stay queued until a worker with [local imports](#local-imports) enabled picks them up. Configuring the API's file store or the Monday allowlist alone leaves the worker disabled. Hosted import processing remains unavailable.

| Method and path | Operation | Result |
|---|---|---|
| `GET /profile` | `getImportProfile` | Profile ID and preset, or 404 |
| `PUT /profile` | `putImportProfile` | Saved profile |
| `GET /connectors` | `listImportConnectors` | Connector flags for the current org |
| `GET /sources` | `listImportSources` | Configuration, connection status and `hasCredentials` |
| `POST /sources` | `createImportSource` | 201 with the configured source |
| `PATCH /sources/{sourceId}` | `updateImportSource` | Source after editing its label or configuration |
| `PUT /sources/{sourceId}/credentials` | `putImportSourceCredentials` | 204 after replacing credentials and queuing a check |
| `POST /sources/{sourceId}/check` | `checkImportSource` | 202 for another check |
| `DELETE /sources/{sourceId}` | `deleteImportSource` | 204 after removing the source |
| `GET /runs` | `listImportRuns` | Newest first, up to 50 per page |
| `POST /runs` | `startImportRun` | 201 with the new evaluation run |
| `GET /runs/{runId}` | `getImportRun` | Status, progress, counts and error code |
| `GET /runs/{runId}/review-items` | `listImportReviewItems` | Up to 200 proposals in sort order, filterable by `kind` and `status` |
| `GET /runs/{runId}/review-clusters` | `listImportReviewClusters` | Up to 200 identity targets by UUID, using the same cursor convention |
| `POST /runs/{runId}/decisions` | `recordImportDecisions` | 202 for 1–500 answers and a new mapping pass |
| `POST /runs/{runId}/decisions/reset` | `resetImportDecisions` | 202 for resetting 1–500 choices and mapping again |
| `POST /runs/{runId}/commit` | `commitImportRun` | 202 for a review with no pending items |
| `POST /runs/{runId}/cancel` | `cancelImportRun` | 202 before commit begins |

To [wipe and re-import](../../packages/import/README.md#wipe-and-re-import), send `mode: "replay"`, `wipe: true`, the exact org slug as `confirmSlug` and the usual `autoCommit` flag. A missing or incorrect slug returns `confirm_mismatch` (422). A live org returns `org_not_in_evaluation` (409). A wipe without a committed run or a failed run that committed batches returns `nothing_to_replay` (409); starting without a wipe when either exists returns `wipe_required` (409). Run details and summaries include `wipe` and `wipedAt`. The `requiresWipe` flag identifies the runs that require a wipe before retrying. A non-null `wipedAt` means the purge has committed, even if remapping requires another review.

**Credentials are write-only.** Send `{ username, password, expectedBaseUrl }` for ChoirGenius or `{ token }` for Monday. The wizard sends the ChoirGenius site shown on the credential form as `expectedBaseUrl`. Older callers can omit that field. If the source now points to a different origin, the API returns `source_changed` (409) before writing a secret or queuing a check. Reload the source and verify its site before retrying.

Only the credentials go to the [secret writer](../../packages/secrets/README.md). The command locks the source and checks that its ChoirGenius origin and prior credential reference still match the values observed before storage. A concurrent change to either rejects the save with `invalid_config` (422). Reload the source before retrying. No response contains a credential or reference. Only the worker receives a reader.

Source deletion checks the prior credential reference under the same lock. If an admin added or replaced credentials in the meantime, deletion returns `invalid_config` (422) and keeps the source. Reload before retrying.

After a confirmed commit the API destroys the replaced or deleted secret. If the database connection fails during a credential save or source deletion, the database may already have committed. The API checks the source under lock in a new transaction and destroys only detached references. If verification fails, it retains the candidate secrets. Verification and cleanup failures produce a fixed warning.

For local storage configure `TACTUS_SECRET_STORE=file`, `TACTUS_SECRETS_DIR` and `TACTUS_SECRETS_KEY` as described in the secret store guide. With no store configured, credential writes fail closed. For the hosted storage contract, see [hosted import storage](#hosted-import-storage).

Set `TACTUS_MONDAY_IMPORT_ORGS` to the same comma-separated org UUIDs in the API and worker. Monday is disabled by default. A [Monday configuration](../../packages/import-monday/README.md) needs only a `workspaceId` string of 1–20 digits. Board patterns and column titles have defaults. Removing an org from the list blocks new credentials and runs with Monday sources. Admins can still list and delete those sources.

Source labels and configuration text must use well-formed Unicode and exclude NUL. Invalid text returns 422 with a pointer under `/body/label` or `/body/config`. The command checks configuration text again after applying connector defaults and transformations.

Use `limit` and the previous page's `nextCursor` UUID as `cursor`. A null cursor ends the list. A proposal, default or answer is tagged with its kind, for example `{ "kind": "identity.unmatched", "value": "skip" }` for a decision value. Send that value alongside `reviewItemId` in the `decisions` array. A changed fingerprint sets `changedSinceDecision` without applying the old answer. An invalid answer rejects the whole batch with `command-rejected`, code `invalid_value` and a zero-based `details.index`.

Each `review-items` page includes a `reviewRevision` UUID for the current pass in `awaiting_review`, or `null` outside review. Only combine pages with the same non-null revision. Send that UUID as the top-level `expectedReviewRevision` in both `decisions` and `decisions/reset` requests. If another mapping pass has replaced the review, a stale revision rejects the entire batch with 409 `command-rejected`, code `review_changed`. Reload the proposals and check the choices again before resubmitting. Older clients can omit `expectedReviewRevision` but lose this check. Update the API before the web app because the editor needs `reviewRevision` to enable writes.

The default [review kinds](../../packages/import/README.md#map-and-review) cover identity, contact addresses, structure, taxonomy, schedule, auditions, rosters, RSVPs and attendance. In `identity.partition`, `proposal.value.memberKeys` follows the displayed member order. Each optional `proposal.value.linked` group lists zero-based member indices that already belong to one person. Each external key in a partition or `attendance.unresolved_row` assignment must reference a source in the run’s org.

For `identity.unmatched`, choose `create`, `skip` or `{ action: "link", clusterKey, clusterRevision }`. Page through `review-clusters` and search locally so names and addresses never enter request URLs. A target exposes only its elected external key, revision, display name, normalized addresses and short source context, plus a pagination ID. Use the target’s key and revision together. The ID cannot receive a decision. Refetch after mapping. Missing or stale targets return 404. Duplicate answers, self-links, cycles and links to a person skipped or linked elsewhere in the batch return `invalid_value`. Different existing OrgPersons stay separate.

The picker describes each base cluster before manual links and season edits. It orders addresses by source precedence. Reordering seasons can change which name or email goes into the final profile. Check `blocking` on each identity review, including `identity.email_match`. An automatic match that would replace a saved manual link requires an explicit choice.

The `schedule.production` proposal shows its original title and dates, reviewed season, source connector and assigned events in local schedule order. Each event has `date`, `title`, approved `type` and exact decimal `weight`. Excluded productions have an empty event list. Older previews can omit the new fields.

Omit the three read-only proposals from decision submissions. The `people.emails` proposal shows addresses missing from identity reviews in contact order. Its `first` default identifies the address that will be imported. The `schedule.unplaced_events` proposal counts events left outside production windows. The `attendance.skipped` proposal counts marks on cancelled or untracked events.

Submit related `structure.season` edits together so the final names are unique and dates do not overlap. A ChoirGenius label or subgroup with `proposal.value.invalidName` requires an explicit rename or drop. When present, `counts.dropped` reports source records with no product equivalent, including ChoirGenius roles.

During `awaiting_review`, `getImportRun` reports planned writes by entity type in `counts.planned`. Pending decisions use their defaults until the next mapping pass. An empty object means the plan has no writes. Older previews can omit this field. After commit, `counts.entities` reports created, updated and unchanged totals by entity type.

## The worker

The same image runs the job worker with a different entrypoint ([ADR-005](../../docs/technical-design.md#adr-005-jobs-graphile-worker-postgres-backed)):

```sh
node dist/worker.js          # long-running: queued jobs and cron items
node dist/worker.js --once   # processes the due jobs, then exits
```

| Variable | |
|---|---|
| `DATABASE_URL_WORKER` | A `postgres://` URL logging in as `tactus_worker`, for graphile-worker |
| `DATABASE_URL` | A `postgres://` URL logging in as `tactus_app`, for commands |
| `TACTUS_WORKER_CONCURRENCY` | Jobs run at once, 1 to 32; default 5 |
| `TACTUS_IMPORT_WORKER` | Omit or set to `off` to leave import jobs queued. Only `local` enables the [import handlers](#local-imports). |
| `TACTUS_MONDAY_IMPORT_ORGS` | Comma-separated org UUIDs for the [Monday connector](../../packages/import-monday/README.md). An absent or blank value disables it. This setting alone does not register jobs. |

- It exits 1, with a literal message, on a bad startup setting, a connection whose role fails `checkRolePosture()`, or a queue schema that isn't up to date. It never migrates, so deploy migrates first.
- `notify.deliver_email` reads the [mail settings](../../packages/mail/README.md#environment-variables) when the evaluation gate first permits a send. Missing or invalid settings fail that delivery with `provider_rejected` and code `config`. Captured deliveries need no provider settings.
- On `SIGTERM` or `SIGINT` it lets running jobs finish, starts no other, and exits 0.
- `--once` is for the testbed and Cloud Run jobs. It schedules **no cron items**: graphile-worker does that only in a long-running worker. It also doesn't free a job that a killed worker left locked; a long-running worker does, after 4 hours.
- graphile-worker's log lines reach the output with their level and scope only, never their text.
- At 03:15 UTC daily, `worker.dead_jobs` logs a `job permanently failed` warning with the task and job ID for each unlocked job that exhausted its attempts. It removes failed worker jobs once `run_at` is more than 30 days old. Graphile advances `run_at` to the final failure time plus the retry delay or to the time it clears a stale lock after an interrupted attempt. Reusing a key leaves this deadline unchanged. Jobs with an error other than the worker’s fixed `job failed` message must also have an `updated_at` over 30 days old. The worker backfills a missed run within 24 hours. A retry can repeat a warning.
- [`src/worker.ts`](src/worker.ts) creates the clock, logger and notification sender. [`src/run-worker.ts`](src/run-worker.ts) starts the job runner. Only they may import `@tactus/commands/jobs`.

### On-demand worker policy (#383)

[The planner](src/jobs/wakeup.ts) runs on an injected wall clock and makes no database or provider calls. Hosted activation belongs to #123. The two existing worker entrypoints retain their queue and cron behavior.

1. For one environment and compatible worker pool, call `scheduleWake` separately for each pending occurrence. Supply only its org ID (null for platform work), urgency, first eligible instant, latest safe wake and optional advanced tolerance. Use the queue's current `run_at`, including retry backoff, or the scheduled fire instant of an eligible periodic occurrence. Preserve the original instant through reconciliation. Keep locks, backfill eligibility, deduplication and authorization with the queue and task owners. Exclude exhausted, cancelled and already claimed jobs.
2. Reserve time for startup and processing when setting `wakeBy`. The planner shortens the default delay to meet that limit. It rejects explicit tolerances outside either bound. Classify interactive imports and any queued login or urgent deliveries as urgent. Inline login mail stays inline.
3. Recompute `planWorkerWake` on admission, change, last completion, timer expiry and recovery from a missed wake. Replace the previous alarm with `checkAt`. A null result needs no timer. Sleeping pools wake at the earliest deadline. Active pools accept work as soon as eligible. Stop only after ten idle seconds with no eligible work. Keep the original idle start until activity resumes.
4. Admit the whole returned batch. Its indices refer only to this snapshot. Dispatch one job per org per round, in deadline order with urgency breaking ties. Overdue work keeps its place ahead of newer deadlines. Recheck the authoritative queue and all delivery gates at execution. Never persist a snapshot across requests.

| Urgency | Default delay | Maximum explicit delay |
| --- | ---: | ---: |
| Urgent | 0 s | 0 s |
| Normal | 15 s | 60 s |
| Low | 60 s | 300 s |

These initial values are for synthetic evaluation. The limits bound intentional batching delay. Capacity exhaustion, missed signals and cold starts require separate monitoring. Before activation, #123 must prove durable queue signals, replacement alarms, periodic discovery without an idle database poll, recovery and fair dispatch under load. Starting `--once` alone cannot supply periodic scheduling or enforce this order.

[The deterministic trace](src/jobs/wakeup.test.ts) compares seven jobs across two orgs and the platform. It assumes immediate startup, one second of service per job, database suspension 30 seconds after disconnect, 20 micro-USD per worker second and 100 micro-USD per database wake. These synthetic rates measure sensitivity only. Verify actual rates and the combined budget separately.

| Policy | Jobs per consecutive worker wake | Database wakes | Worker idle | Maximum admission delay | Estimated cost before credits |
| --- | --- | ---: | ---: | ---: | ---: |
| Zero tolerance | 1, 1, 2, 1, 1, 1 | 4 | 65 s | 0 s | 1,840 micro-USD |
| Defaults | 2, 2, 2, 1 | 3 | 45 s | 60 s | 1,340 micro-USD |

### Local activation and queue recovery (#123, #126)

[The in-process adapter](src/run-worker.ts) requires explicit local imports and an isolated local development environment. It supplies the registered tasks and crons to [the activation driver](src/jobs/activation.ts). The driver also recognizes `worker.dead_jobs` and, when the bootstrap email list is nonempty, `auth.bootstrap_people`. The adapter can process these queued occurrences without scheduling any new ones. No CLI command or hosted service starts it by default. It supplies no mail sender. Use only synthetic fixtures and an isolated queue. Local connector traffic still needs the guarded client.

- Reconcile serially on changes, alarms and recovery. Supply a fresh trusted snapshot of committed work for the pool. Include task name, org ID, current queue eligibility time, attempt count and limit, claim and cancellation flags, urgency, latest safe wake for this attempt and any explicit tolerance. Scheduled jobs also carry their original fire instant and a null org ID. These are directory metadata. Never pass payloads, addresses, credentials or URLs. The driver retains only lifecycle state between snapshots.
- Skip unregistered, claimed, cancelled and exhausted occurrences. Reject a cron with a queue time before its scheduled instant. A shared drain could otherwise claim it early. A delayed retry keeps its new queue time. Source checks, fetches, mapping and commits bypass batching. Cleanup and scheduled work use the urgency and timing supplied by their owners.
- Replace the alarm with the returned `checkAt`. A successful drain asks for immediate reconciliation because jobs may have spawned follow-up work. A failed claim or result write rejects that drain with `worker drain failed`, even when the CLI would report the failure and exit zero. Reconcile again from authoritative state after failure. A handler error with a recorded retry leaves Graphile in charge of backoff. Coalesce changes during a drain and supply them on the next call. The driver rejects overlapping calls.
- One admitted cohort runs the existing `--once` path, including separate role checks, queue claims, guarded connectors and command authorization. Graphile controls dispatch order and may claim additional eligible jobs. The worker opens and closes the local pools on each drain. The logical idle grace controls admission only. Durable discovery, periodic enqueueing, fair physical dispatch, connection reuse and hosted cost remain unverified.

For a local event loop, construct `createLocalWorkerController(options, sources)` and call `notify()` once on startup and on each committed queue change. [The controller](src/jobs/wake-controller.ts) uses the worker clock and the supplied `snapshot()` and `schedule(instant, fire)` functions. Register an asynchronous one-shot alarm and return its cancellation function. Bursts share one reconciliation. Changes during a read or drain trigger another read. Late callbacks from cancelled alarms do nothing. Call `check()` from an independent recovery signal to catch a missed deadline, including after a timer registration failure. It reads no queue while idle or before the deadline. Recovery of an unknown arrival still needs a fresh `notify()`.

Supply positive integer `retryDelaysMs` values and a `maxPasses` limit of at least two for immediate reads per turn, including the read following a drain. Failed reads, failed activations and exhausted turns share this retry budget. Queue changes during backoff are picked up on retry. Inspect `status()` for the next deadline, alarm registration and retry count. If the controller pauses after exhausting retries, repair the source and call `resume()`. Await `stop()` to cancel the alarm and join outstanding work. This in-memory controller provides neither durable signaling nor a hosted timer.

[The Postgres exercise](src/jobs/activation-queue.test.ts) uses a prequeued notification tick and synthetic import. The interactive request wakes both, then a failed fetch triggers real Graphile backoff. Advancing the synthetic clock past a missed wake completes mapping without rewriting the retry row. Cancellation cleans up only the affected tenant’s snapshots. [The local worker test](src/worker-imports.test.ts) exercises the adapter through the normal startup checks.

[The eight-job simulation](src/jobs/activation.test.ts) uses the same service time, suspension and synthetic rates as the planner trace above. It includes a source check arriving two seconds after a scheduled tick. Both interactive jobs have zero admission delay. The modeled cost counts busy and idle worker seconds plus database wakeups. It excludes provider startup time, queue discovery, storage and network charges.

| Policy | Jobs per worker wake | Database wakes | Worker idle | Maximum admission delay | Estimated cost before credits |
| --- | --- | ---: | ---: | ---: | ---: |
| Zero tolerance | 1, 1, 2, 1, 1, 2 | 4 | 66 s | 0 s | 1,880 micro-USD |
| Planner defaults | 2, 2, 2, 2 | 3 | 45 s | 60 s | 1,360 micro-USD |

### Local imports

The [worker](src/run-worker.ts) registers all five [import handlers](src/jobs/imports.ts) alongside its existing tasks only when `TACTUS_IMPORT_WORKER=local` and `TACTUS_ENV=local` are explicit. Both worker modes use the normal `tactus_app` pool for commands. Invalid local settings stop startup before either pool opens. Leave this feature off in Compose, previews and hosted environments.

Use a dedicated local development process, isolated Postgres and Garage instances, and synthetic data only. Check for pending jobs before opting in. The worker can immediately process previously queued work, including commits and cleanup. **Local storage does not isolate connector traffic.** Connectors use the production [guarded HTTPS client](../../packages/http-guard/README.md) and can reach external services. Use the [worker test](src/worker-imports.test.ts) for an offline exercise with a synthetic ChoirGenius site.

| Input | Required local setting |
|---|---|
| Process | Leave `NODE_ENV` unset or set it to `development` or `test`. The worker rejects Cloud Run environments (`K_SERVICE` or `CLOUD_RUN_JOB`) and any `PG*` or `AWS_*` overrides. |
| `DATABASE_URL`, `DATABASE_URL_WORKER` | Use the [bootstrap URL format](../../packages/db/README.md#database-bootstrap-49) with the corresponding roles above, passwords, literal host `127.0.0.1`, the same port and database, and no query parameters. |
| `TACTUS_SECRET_STORE`, `TACTUS_SECRETS_DIR`, `TACTUS_SECRETS_KEY` | Share the API's [file store](../../packages/secrets/README.md#file). Set `file`, an absolute path to a private directory (mode 0700, no symlink) and a 32-byte key encoded as base64 or base64url. The worker receives only a reader. |
| `TACTUS_S3_ENDPOINT`, `TACTUS_S3_REGION` | Use the literal Garage S3 origin `http://127.0.0.1:<port>` and region `garage`. Use the S3 port, typically 3900. |
| `TACTUS_S3_BUCKET_IMPORTS` | Use the dedicated bucket `tactus-imports`. The [object store](../../packages/object-store/README.md#configuration) also accepts `TACTUS_S3_IMPORTS_BUCKET` with that value. |
| `TACTUS_S3_ACCESS_KEY_ID`, `TACTUS_S3_SECRET_ACCESS_KEY` | Use a local Garage key with read/write access to the imports bucket. Supply `GK` followed by 24 lowercase hex digits and a separate 64-digit lowercase hex secret. |

Keep configuration outside the repository. After changing the Monday allowlist, restart both the API and worker. To stop receiving import jobs, restart the worker with `TACTUS_IMPORT_WORKER=off`. Pending jobs remain in the queue.

### Hosted import storage

**Offline only (#47, #126, #127).** The [API factory](src/main.ts) accepts an injected Secret Manager writer client. The [worker factory](src/jobs/imports.ts) constructs a credential reader and a single imports object store. Supply a reviewed deployment target independently of runtime settings. Both factories require matching `TACTUS_ENV` (staging or production), `GOOGLE_CLOUD_PROJECT`, `TACTUS_SECRET_REGION` and `TACTUS_SECRET_STORE=gcp`. Both reject a combined read/write client and local key or directory settings. The API must receive neither imports bucket variable. If present, the shared media bucket setting must be `TACTUS_S3_BUCKET_MEDIA=tactus-<environment>-media`.

Only the worker receives the independently verified R2 account ID and the [object store settings](../../packages/object-store/README.md#configuration) for imports. Use the exact HTTPS account endpoint, region `auto`, and `TACTUS_S3_BUCKET_IMPORTS=tactus-<environment>-imports`. The worker rejects alternate imports bucket names and ambient `AWS_*` settings. It passes only the validated object store configuration to the factory. Connector requests still require the guarded client.

[Storage tests](src/import-storage.test.ts) cover mismatched settings and separate clients. [HTTP tests](src/imports.test.ts) exercise replacement races, failed version cleanup, foreign denial, connection checks, review, commit and confirmed wipe/replay with synthetic credentials and a separate tenant's control object. No cloud client or external connector runs.

The shipped entrypoints still receive no hosted clients. Keep hosted imports off pending reviewed SDK and deployment integration, effective IAM tests, bucket-scoped worker credentials (#153), verified database TLS and role isolation, and durable on-demand wakeups (#123). The storage factory cannot prove cloud permissions. The operator must approve all R2 provisioning through production, including staging. Phase 1 mappings (#87) still need their domain contracts and independent replay checks before cutover.

### Clock exceptions

Our code reads time only from the injected clock. These reads happen inside a library:

- **graphile-worker** schedules cron items and retry backoff on its own timer, and compares a job's `run_at` with the database clock.

## Security headers and CSRF

`GET`, `HEAD` and `OPTIONS` must never change state. For other methods, a Cookie header or an `/api/v1/auth/` path requires an exact match on `Origin` against `TACTUS_APP_ORIGIN` or `Sec-Fetch-Site: same-origin`. At least one signal must be present and every supplied signal must match. The guard rejects failures before session lookup, logging or body parsing. Outside login, requests without cookies (including bearer-only requests) are exempt.

All responses, including problems, carry the [security headers](src/security-headers.ts) in ADR-021. The default CSP denies all sources and the default cache policy is `no-store`. A route can supply its own CSP or cache policy. The docs page retains its sandbox. Login uses a host-only HttpOnly session cookie with `SameSite=Lax` and `Path=/`. HTTPS adds Secure and the `__Host-` prefix.

## `RequestContext`

The first middleware builds one per request, so every response has a request ID, including 404s and 413s. Handlers read it as `c.var.ctx`:

```ts
interface RequestContext extends TimeContext {
  // Inherited from TimeContext
  readonly clock: Clock;
  readonly wallClock: Clock;
  readonly timeTravel: TimeTravel | null;
  readonly requestId: string; // lowercase UUIDv7
  readonly actor:
    | { readonly kind: 'anonymous' }
    | { readonly kind: 'person'; readonly personId: string; readonly sessionId: string };
  readonly org?: OrgContext;
  readonly orgPersonId?: string;
  readonly permissions?: Permissions;
  readonly log: Logger; // bound to requestId and, when authorized, asOf
}
```

## Attendance policy

Administrators with org-wide attendance read access can POST `{ "thresholds": ["2", "3"] }` to `/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/threshold-preview`. The result contains directory-class person IDs entering and leaving each position in the anchor's existing scope. Each person reaches all steps through their current position. The preview uses one snapshot, ignores projected points and never saves or initiates actions. This endpoint covers current threshold changes only. Historical comparisons need version selection.

Event choices include the production’s directory-class `ensembleId`. Pass `expectedScope` with the chosen `ensembleId`, `scope` and `windowDays` to guard against a move or edit after loading the picker. The server checks them in the evaluation snapshot. An ensemble mismatch returns 404. A changed scope or rolling window returns 409 `policy_scope_changed`. The `people` array contains directory display names for changed IDs only, and is empty unless the caller has both `people:read` and `admin:read` on the org. Keep results private to the authorized viewer.

[D16–17](../../docs/decisions/2027-01-02-operator-decisions.md#attendance-and-delivery-priorities) distinguish read-only comparison from adoption. A threshold preview never changes an existing production or authorizes communications.

Both operations use `/api/v1/orgs/{orgId}/ensembles/{ensembleId}/attendance-policy`. Unknown and foreign ensembles return the same 404.

| Operation | Current org permission | Result |
|---|---|---|
| `GET` (`getAttendancePolicy`) | `attendance:read` | `{ policy }` with ordered steps, or `{ policy: null }` for an ensemble without a ladder |
| `PUT` (`putAttendancePolicy`) | `admin:write` | Configures the whole ladder with `attendance_policy.configure` and returns `{ policy }` |

`PUT` accepts `AttendancePolicyInput`. Thresholds are exact decimal strings. Both operations return normalized thresholds, so `"0003.50"` reads back as `"3.5"`. Use a null at-risk threshold to disable the at-risk list. Only rolling windows take a day count. The body may contain zero to ten steps. Shape errors return 422 `validation-failed`. Rule violations return 422 `command-rejected` with a stable code and a zero-based `details.stepIndex` for a non-increasing threshold. A write with `Tactus-As-Of` returns 409.

The policy GET returns the version effective at the selected instant (#377). Before the first configuration it returns null. A rehearsal debrief also respects [production adoption](../../docs/domain-model.md#escalation). For a ladder preserved on upgrade, reads before the known baseline return 409 `policy_history_unavailable`. No read reconstructs steps from the audit log. This PUT configures immediately and leaves existing productions grandfathered for production-scoped edits. Scheduling and explicit adoption are command options pending the #379 impact preview.

`GET /api/v1/orgs/{orgId}/ensembles` (`listAttendancePolicyEnsembles`) requires `admin:write` and returns [ID-ordered pages](#read-conventions) of `id`, `name` and `isDefault`, including ensembles without productions. The editor loads all pages and places the default ensemble first.

## Attendance reports

`GET /api/v1/orgs/{orgId}/reports/attendance-events` (`listAttendanceReportEvents`) returns [ID-ordered pages](#read-conventions) of counted events. The default `period=past` includes events ending at or before the requested instant. `period=upcoming` includes events still in progress. The picker loads all pages before sorting past events by `endsAt` descending or upcoming events by `startsAt` ascending. An org attendance reader sees all eligible productions. A production manager sees only authorized productions. Membership includes the optional `productionAttendance` navigation hint for a production-only reader, leaving the list of org capabilities unchanged. Each report still checks the selected event.

`GET /api/v1/orgs/{orgId}/reports/rehearsal-debrief` (`getRehearsalDebrief`) shows attendance by section, absences, flagged and unexpected marks, policy guidance and production risk. The optional `isHighest` flag on each step identifies the final step in the configured ladder. An expected absence without a policy score appears only in the counts. The localized `absenceNotice` explains this when applicable and is otherwise `null`. Supply an `eventId` UUID or default to the latest counted event ending by the read instant. The optional positive decimal `atRiskThreshold` and `countProjected` (`true` or `false`) override risk settings. `Tactus-As-Of` applies to event selection and visible marks and responses. Current `attendance:read` access to the event allows the whole report, including for group-scoped section leaders. It omits addresses, notes and leave reasons.

`GET /api/v1/orgs/{orgId}/reports/pre-rehearsal` (`getPreRehearsalDashboard`) returns expected attendance by section and named response lists. Pass an optional `eventId` UUID to select an event. By default it shows the earliest eligible event that has not ended. It honors `Tactus-As-Of` for event selection, RSVPs and marks, with current `attendance:read` access checked on that event. Group-scoped section leaders see all sections. No notes, leave reasons or addresses are returned.

A missing or foreign event, or no default event, returns 404. A cancelled, standalone or non-tracking event returns 422 at `/query/eventId`.

## Next-production pipeline

All three operations under `/api/v1/orgs/{orgId}/reports/pipeline` return
a `PipelineView` with nullable current and next production summaries
and all configured groups in order, including empty groups. Each group's
live members follow the section tree depth first, with direct members
before child sections and unassigned members last. Within a section,
members sort by family name, given name and person ID.

- `GET` (`getPipelineView`) accepts optional `ensembleId` and honors
  `Tactus-As-Of`. It requires current org-wide `rosters:read` and
  `auditions:read`. Member section IDs use the next production when
  available, falling back to the current production.
- `POST /presets` (`installPipelinePresets`) accepts `{}` for all five
  presets or `{"keys":["returners"]}` to select specific presets. Installed
  keys are skipped.
- `PUT /sections` (`setPipelineSections`) replaces the list with up to 20
  entries in `sections`, each containing a `groupId` and an `emphasis` of
  `action` or `info`. An empty array clears the list.

Both writes require `admin:write` and return 409 during time travel.
Missing and foreign ensemble or group IDs return 404. Schedule creation
and replacement also return 404 for unknown or foreign pipeline ensemble
IDs and pre-rehearsal event type IDs.

If a selected audience cannot be evaluated, `PUT /sections` returns
422 `invalid_audience` and preserves the previous list. A group can also
become invalid later, for example when a field option is retired. In
that case `GET` and `POST /presets` return 409 `invalid_audience` without
returning a partial view or installing groups. Remove the affected group
with `PUT /sections` or fix its definition with `group.set_expression`.

## Time travel

A signed-in person with current org-wide `admin:read` can send `Tactus-As-Of: 2026-03-03T19:00:00-05:00` on an org operation. The client keeps the instant per tab. [`parseAsOf()`](src/time-travel.ts) accepts RFC 3339 with seconds and a UTC designator or numeric offset, up to 64 characters, from 1970 through now. It truncates to microseconds. The authorized response echoes `encodeInstant()` UTC text such as `2026-03-04 00:00:00.000000+00` and sets `Cache-Control: private, no-store`. Keep sending the RFC 3339 value on subsequent requests. The response uses PostgreSQL timestamp syntax and cannot be sent back verbatim. Every API response varies on this header.

Session and org checks still run first. A header on a non-org operation or a bad instant yields 422 at `/headers/tactus-as-of`. A member lacking the grant gets 403. Session lookup skips refresh and expired-session cleanup while the header is present. Sign-in routes reject the header before consuming rate limits or sending email.

Read and render with `ctx.clock`. Every request or report reading RSVPs or attendance applies `timeTravelFilter(table, ctx.timeTravel)` from `@tactus/db`. Imported RSVPs remain visible. Use `ctx.wallClock` for authorization, expiry, rate limits, IDs, log time and `tactus.now`.

GET and HEAD proceed to validation. POST reads must explicitly opt in with `'x-tactus-time-travel-read': true` in `createOrgRoute()`. HTTP write attempts, commands and writes inside read-only transactions return 409 `time-travel-read-only`. Pass the complete request time context through `commandContext()` and use `orgRead()` for tenant reads.

### Replay one scheduled run

With current `admin:write`, call `POST /api/v1/orgs/{orgId}/replays` (`replayScheduledRun`) without `Tactus-As-Of`. The header makes this command return 409. For example, to replay an event reminder, send

```json
{
  "target": {
    "kind": "reminder_rule",
    "id": "01920000-0000-7000-8000-000000007f01",
    "subject": { "type": "event", "id": "01920000-0000-7000-8000-000000007f02" }
  },
  "asOf": "2026-03-03T23:30:00Z"
}
```

Use a `production` subject for a production-start rule. Omit the subject for recurring rules and for `report_schedule` targets. The instant follows the time travel input rules above. It overrides cadence and offset, even on inactive targets. Planning uses the current definition and the requested instant. The API needs the notification sender domain for rendering.

The result gives the canonical UTC `asOf`, ordered `capturedMailIds`, recipient count, missing address count and leave and cap suppressions. Replays skip recipients whose required event list is empty. Only scheduled reminder runs expose the `suppressedEmpty` count. If there is no email to capture, the outcome is `nothing_to_send`. Otherwise it is `captured`. The captured outbox includes these messages immediately, even during time travel. Neither live status nor an allowlist entry can cause delivery.

## Org routes

Use [`createOrgRoute()`](src/openapi.ts) with a full path starting with `ORG_PATH_PREFIX` and `request: { params: OrgParams }`. Extend `OrgParams` for more path parameters. The helper marks the operation `x-tactus-org-scoped: true`. The spec conventions check that mark, the UUID parameter and the prefix `/api/v1/orgs/{orgId}/`. Slugs belong in web URLs.

After session lookup, [`orgContext`](src/org.ts) requires a signed-in person (401), then validates the UUID (422 at `/path/orgId`). In one tenant transaction it looks up the org and the caller's linked OrgPerson and checks the `login_access` audience live for that person at the wall clock. A missing org, absent link, missing binding, unresolvable audience or exclusion yields the same 404. A permission grant alone cannot admit someone. `listMyOrgs` looks up only the caller's links in `person_org_link` and applies that same gate separately in each tenant.

Use `requireOrg(c)` for a context with `org`, `orgPersonId` and `permissions` present. [`ctx.permissions`](src/permissions.ts) implements `can`, `assert`, `orgCapabilities` and `isSelf`. Each uncached check uses a short tenant transaction, the wall clock and the live scope resolver. Only this request shares answers. A missing or foreign target raises 404 on assertion. A visible target without the grant raises 403.

For a read, `orgRead(c, capability, fn)` checks the org-wide capability and runs the callback in a tenant read transaction using the request's domain clock. For a scoped read, pass the target as the fourth argument. Its wall-clock permission check shares the callback's database snapshot so a concurrent event move cannot change the production between authorization and lookup. Pass `null` for a read open to anyone with login access. Include explicit org filters in queries. For a write, call `runCommand` with the session actor and org from the request. The command's `authorize` step checks permissions independently inside its own transaction.

```ts
// Read handler
const settings = await orgRead(c, 'admin:read', getOrgSettings);

// Write handler
const ctx = requireOrg(c);
const result = await runCommand(
  c.var.pool,
  { ...commandContext(ctx, ctx.org.id), source: 'admin' },
  updateOrgSettingsCommand,
  c.req.valid('json'),
);
```

For an in-process org test, call `seedOrgLogins(freshDb)` and `setupWithDb(freshDb)`. The [`orgRequest` fixture](src/fixtures/org.ts) calls `sessionCookieFor(app, personId)` once and supplies its Cookie header to each request. Keep Better Auth's clock aligned with `SYNTHETIC_NOW` as in [the membership tests](src/org.test.ts).

```ts
const request = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
const response = await request('me');
```

Use the target rules in [domain model §5](../../docs/domain-model.md#5-groups-positions-roles-audiences). A scoped section leader can read event attendance across the choir. Check the affected person before allowing edits or revealing notes or leave reasons. Personal profile fields still require `admin:read` (W6), and sensitive custom fields remain admin-only (C11).

## Read conventions

1. Take one `asOf = ctx.clock.now()` for a browsing response. Include its RFC 3339 string in the body. Select current facts with `activeAt(validDuring, asOf)` and apply `timeTravelFilter(table, ctx.timeTravel)` to RSVP and attendance reads. Definitions retain their current names and colors. Authorization always uses wall time.
2. Omit history starting after `asOf`. An end after that instant appears as `to: null`. A fact ending exactly at the instant is historical, and one starting there is current.
3. Use [PageQuery, pageSchema and page](src/pagination.ts) for `?cursor=&limit=`. The limit defaults to 100 and accepts 1–500. In the current org, read up to `limit + 1` rows in ascending UUIDv7 ID order strictly after the decoded cursor. Return `{ items, nextCursor, asOf }`. The opaque cursor encodes the last returned UUID in base64url, or is null on the last page. An invalid cursor yields 422 at `/query/cursor`. Clients load each page sequentially and sort locally.
4. Select explicit columns. Declare their sources beside the [response schema](src/routes/people.ts) and check every mapping against `dataClassOf` in the [schema test](src/fields.test.ts). Exclude sensitive columns. Until per-field visibility exists, only `admin:read` holders receive personal columns, grouped under `personal`. Everyone else receives `personal: null`.
5. Return the uniform 404 for foreign resource IDs in paths and queries. Missing capabilities yield 403 `forbidden`.
6. Register each resource parameter in [PARAM_RESOURCES](src/cross-tenant/resources.ts) and each query or body builder in [REQUEST_BUILDERS](src/cross-tenant/requests.ts).

Both people reads require `people:read`. Callers with `admin:read` can browse everyone. For other callers, compile the org’s current `directory_listing` audience inside the read transaction and apply it before pagination and profile lookup. A missing or unresolvable binding lists nobody. An unlisted person returns the uniform 404. A group-scoped grant covers the directory, while an individual profile also requires the grant on that person (invariant 52). A listed person outside that scope returns 403.

The first directory page also includes `sectionOptions` so a parent with no direct assignments remains selectable. Each option carries `matchingSectionIds` from the canonical `sectionSubtree()` query. These are directory-visible definitions, ordered by default ensemble first, then ensemble name and section sort order. The web client nests children under their parents. Profiles use the org’s copy of the fields and never expose the linked account ID.

All [schedule reads](src/routes/schedule.ts) require `schedule:read`. The production span includes cancelled events. The performance anchor excludes them. A production without events has no span or anchor. Schedule definitions stay current during time travel.

`listEvents` requires RFC 3339 `from` and `to` instants. Its half-open window must be positive and at most 400 days long. An event ending at `from` or starting at `to` falls outside the window. Use `standalone=true` to exclude events that belong to a production.

## Message templates

[Template operations](src/routes/message-templates.ts) require org-wide
`comms:read` for GET and `comms:write` for every other method. A saved
template has a name, kind, subject, Markdown body, catalog version and last
update instant. Create and update return the saved template. Kind is fixed
at creation. On 422 `command-rejected` with code `invalid_template`,
`details.issues` gives the part, issue code and one-based line and column
for each error. Localize by code. Public errors omit compiler paths because
they can contain author-supplied text. Test sends validate the rendered
message before capture or delivery. Encoded header words, empty text and
combined text and HTML over 1 MiB return a part-level error at line 1,
column 1.

Preview and test send take the same JSON. Set `template` to `{ id }` or
`{ kind, subject, body }` and `orgPersonId` to the member to render for.
Pass a top-level `subject` with `type` and `id` for event and production
templates. Recurring templates accept an optional `contextProductionId`
instead. Preview opts into POST reads with `x-tactus-time-travel-read`.
The read transaction renders with the requested instant and visible RSVP.
Display the returned HTML in a sandboxed iframe with scripts disabled.

Test sends refuse time travel. They go through the org mail gate to the
signed-in author's OrgPerson email only. Set `TACTUS_NOTIFY_MAIL_DOMAIN`
to the same base domain as the worker. Allow the resulting sender domain
`<org-slug>.<TACTUS_NOTIFY_MAIL_DOMAIN>` in `TACTUS_MAIL_FROM_DOMAINS`.
If the base domain is unset, the API still starts and previews work,
but test sends fail before capture or delivery. In evaluation a missing
allowlist entry captures the message. The API returns `sent` or `captured`
with a nullable capture ID. An absent author address yields 422
`no_email_address`.

Two limits apply per author per org. Preview uses neither budget.

- The attempt bucket starts with ten tokens and refills continuously at
  ten per hour. An authorized attempt consumes a token before rendering,
  even when the template is invalid or delivery fails.
- At most ten successful test sends may occur in a rolling hour. Evaluation
  captures count too. A slot reopens exactly one hour after its send.

`Retry-After` on a 429 response gives the wait in seconds until both limits
permit another send. A request refused by the rolling limit still spends
an attempt token. If ten attempts fail together, the first token refills
after 360 seconds. If all ten succeed together, the next send must wait
3600 seconds.

## Request IDs

- Each request gets `uuidv7(clock)` from the app's clock.
- Any inbound `X-Request-Id` is ignored, so a client can't plant a value that later lands in audit rows (`tactus.request_id`).
- Every response has an `X-Request-Id` header, and every problem's `instance` is `urn:uuid:<requestId>`.

## Adding a route

```ts
const getThing = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}things/{thingId}`,
  operationId: 'getThing', // unique, camelCase
  tags: ['things'],
  summary: 'Get a thing',
  request: { params: OrgParams.extend({ thingId: z.uuid() }) },
  responses: okResponses(ThingSchema, 'The thing.'),
});
app.openapi(getThing, (c) => c.json(thing, 200));
```

- Build org operations with `createOrgRoute()`, `ORG_PATH_PREFIX` and `OrgParams` from [`src/openapi.ts`](src/openapi.ts). Import `z` from `@hono/zod-openapi`.
- Register resource parameters in [`PARAM_RESOURCES`](src/cross-tenant/resources.ts). Use one name per resource across the API, ending in `Id` for a UUID or `Ids` for a UUID array. Declare each path placeholder as a required parameter. The harness supplies `orgId` in the path. It cannot also be a query parameter.
- Add a [`REQUEST_BUILDERS`](src/cross-tenant/requests.ts) entry for each operation with a body or a required non-resource query parameter. Call the supplied ID function for each reference so the harness can substitute another org's IDs. Never add to [`CROSS_TENANT_EXEMPT`](src/cross-tenant/exemptions.ts) without operator approval.
- Use `okResponses(schema, description)` for a JSON 200 and the standard 4XX and 5XX problems. For other status codes, use `content: jsonContent(schema)` on JSON responses and spread `problemResponses` into the response map.
- Use `body: jsonBody(schema)` to set the media type and `required: true` on JSON request bodies.
- Don't pass a per-route validation hook. The app's default hook produces the 415 and 422 problems.
- The spec-conventions test in [`src/openapi.test.ts`](src/openapi.test.ts) fails an operation whose path doesn't start with `/api/v1/`, whose `operationId` is missing, duplicated, or not camelCase, that has no tag or summary, whose request body isn't required, or that doesn't declare 4XX and 5XX `application/problem+json` responses referencing `#/components/schemas/Problem`. The cross-tenant test generator (#22) relies on these conventions.
- Then regenerate the client (below).

### Cross-tenant checks

[Invariant 2](src/cross-tenant/cross-tenant.test.ts) walks the production OpenAPI document. Reads and negative cases share one file-scoped database seeded with two tiny synthetic orgs. Each positive write runs in a separate `freshDb` clone with its own pair of orgs, so it cannot change the fixtures for another case. The test harness closes all connections and drops each clone at the end of its scope. The app connects as `tactus_app` and uses a real session for org A's admin.

The suite checks a successful request for A, a request for B, all foreign path and query IDs, each foreign ID in isolation when there are several, and foreign references supplied by the request builder. Rejections must match the unknown-route 404 apart from request IDs. The suite checks responses for leaks, logs for errors and both tenants' audit counts for writes on rejected mutations. [Route coverage](src/structure.test.ts) catches handlers omitted from the spec.

## Problems

Every error is an RFC 9457 `application/problem+json` body matching the `Problem` schema:

```ts
{ type, title, status, detail?, instance, errors?: [{ pointer, code, message }] }
```

`problemTypes` in [`src/problems.ts`](src/problems.ts) is the single source of each slug, status, and title:

| Slug | Status | When |
|---|---|---|
| `invalid-code` | 400 | The code is wrong, expired, exhausted, unknown or already used |
| `passkey-failed` | 400 | The passkey or challenge could not be verified |
| `unauthenticated` | 401 | The request needs a valid session |
| `cross-site-request` | 403 | An unsafe request with cookies or to a login endpoint lacks a valid same-origin signal or supplies a conflicting one |
| `malformed-request` | 400 | The body can't be parsed as JSON |
| `not-found` | 404 | No matching route, inaccessible org or missing or foreign resource |
| `forbidden` | 403 | Failed origin check or insufficient permission for a visible resource |
| `time-travel-read-only` | 409 | A write was attempted during time travel |
| `payload-too-large` | 413 | The body is over 1 MiB (1,048,576 bytes), checked before parsing |
| `unsupported-media-type` | 415 | A JSON operation's `Content-Type` is missing or isn't `application/json` |
| `validation-failed` | 422 | A Zod schema failed on the body, query, path, or headers |
| `rate-limited` | 429 | Too many requests. Wait `Retry-After` seconds. `RateLimit-Policy` and `RateLimit` describe the quota and availability. |
| `internal-error` | 500 | Any unhandled error. The `detail` is generic. |

Rules for adding a problem type:

- Add the slug, status, and fixed English title to `problemTypes`. The `type` URI is `https://jointactus.com/problems/<slug>`.
- Never change an existing slug. Clients localize from `type` and `errors[].code`, never from `title`, `detail`, or `message` (ADR-032), so a slug is part of the public API.
- `detail` and `message` are English and never echo input values.

**400 versus 422:** a body that can't be parsed at all is 400. A body, query, path parameter, or header that parses but fails its schema is 422.

On a 422, `errors[]` has one entry per Zod issue:

- `pointer` is an RFC 6901 JSON Pointer under the location: `/body/a/b`, `/body/items/0`, `/query/limit`, `/path/id`, or `/headers/x-thing`. `~` and `/` in a key are escaped as `~0` and `~1`.
- `code` is the Zod 4 issue code, such as `invalid_type` or `too_small`.
- `message` is built from the schema side of the issue, such as `Expected number` or `Must be at most 20 characters`. It's never Zod's own message, which can quote input such as an unrecognized key or a refinement's text.

The API sends no CORS headers. Unknown routes are 404, never 405.

## Logging

The app logs through the injected `@tactus/observability` logger, which redacts `sensitive` values (ADR-017, ADR-018).

**Access log.** An origin rejection writes one `warn` record with the message `edge auth rejected` and only the route pattern or `"unmatched"`. Requests that pass the origin and CSRF checks write one `info` record unless they are successful `GET /api/v1/health` probes.

```json
{ "level": "info", "time": "…", "msg": "request", "requestId": "…", "method": "GET", "route": "/api/v1/things/:id", "status": 200, "durationMs": 4 }
```

`route` is the matched route pattern, or `"unmatched"`, never the path or query.

**Errors.** Each 500 also writes exactly one record:

```json
{ "level": "error", "time": "…", "msg": "unhandled error", "requestId": "…", "method": "GET", "route": "/api/v1/things/:id", "status": 500, "errorName": "TypeError" }
```

Here `route` is the pattern, or `null`. The error's message, stack, and cause, and the request's headers and body, are never logged. An error message can carry member data that key-based redaction can't see. A 4xx writes no error record.

**`ErrorReporter`.** The thrown value also goes to `deps.errorReporter`, once, with `{ requestId, method, route }`; the default does nothing, and a reporter that throws changes nothing. A 4xx isn't reported.

## Sentry

[`src/instrument.ts`](src/instrument.ts) starts the Sentry SDK, and with it OpenTelemetry, before the app's modules load. The API runs with `node --import ./dist/instrument.js dist/main.js`. The worker imports the same module before loading jobs. In previews both processes validate settings and keep the local fatal handlers, but skip SDK startup even if a DSN is present. It reports caught failures with fixed messages and includes the job ID for failed attempts.

With or without a DSN, an uncaught exception or unhandled rejection writes a fixed fatal record to stdout and exits 1. With Sentry enabled, the process also gives the SDK up to two seconds to flush the scrubbed event.

| Variable | |
|---|---|
| `SENTRY_DSN` | Sentry or any compatible endpoint, such as GlitchTip. Unset or empty: nothing starts. A malformed one logs a fatal record, without the DSN, and exits 1 |
| `SENTRY_TRACES_SAMPLE_RATE` | 0 to 1. Unset or empty defaults to 0, which traces nothing, whatever a caller's headers ask. Other values log a fatal record and exit 1 |
| `TACTUS_ENV` | Sentry's environment; default `local` |
| `TACTUS_RELEASE` | Sentry's release; default `unknown` |
| `GOOGLE_CLOUD_PROJECT` | Turns on the Cloud Logging format |

Every event passes through [the scrubbers](../../packages/observability/README.md#sentry). The SDK's own timestamps are wall-clock, outside the injected clock (ADR-024).

## Docs UI

`GET /api/docs` serves Swagger UI from `swagger-ui-dist`, with the spec inlined in the page:

- `Content-Security-Policy: sandbox allow-scripts; …` gives the page an opaque origin. Even a compromised bundle can't read a member's cookies or make credentialed same-origin calls.
- `connect-src 'none'` and `script-src 'self'` block calling out and third-party code. Nothing loads from another origin.
- The page has no inline script. The spec sits in a `<script type="application/json">` with every `<` escaped, so a description can't close the element, and `init.js` starts Swagger UI with the validator and "Try it out" turned off.
- Assets come from an exact allowlist: `swagger-ui-bundle.js`, `swagger-ui.css`, and `init.js`, each with `nosniff`. Anything else is a 404.

## Regenerating the client

After changing a route or schema, run:

```sh
pnpm --filter @tactus/api generate:openapi
```

It rewrites `packages/api-client/openapi.json` and `packages/api-client/src/generated/schema.ts` from `createApp(…)`, formatted with Prettier. A drift test fails, naming this command, if either committed file is stale. Because `@tactus/api` depends on `@tactus/api-client`, editing those files also changes the Turborepo hash for `@tactus/api#test`.

## Container image

The root [`Dockerfile`](../../Dockerfile) builds one minimal image, `app`, which holds Node, our built code, and its production dependencies ([ADR-002](../../docs/technical-design.md#adr-002-monorepo), [ADR-021](../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise)). It keeps the monorepo layout under `/app`. The entrypoint is Node, and the container's args choose the program:

| Program | Path | Added by |
|---|---|---|
| API (default) | `--import ./apps/api/dist/instrument.js apps/api/dist/main.js` | #24, #50 |
| Worker | `apps/api/dist/worker.js` | #156 |
| Migrator | `apps/api/dist/bin/migrate.js` | #45 |
| DB bootstrap | `apps/api/dist/bin/db-bootstrap.js` | #49 |
| Local restore verifier | `apps/api/dist/bin/verify-restore.js` | #48 |
| Synthetic seed | `packages/synthetic/dist/bin/seed.js` | #122 (ships in the production image, behind its own guard) |
| Preview mail setup | `apps/api/dist/bin/dev-mail-setup.js` | #124 (preview only) |
| Preview administrator logins | `packages/synthetic/dist/bin/preview-logins.js` | #124 (explicit post-seed step for previews only) |

### Deployment migrations

The [migration job](src/bin/migrate.ts) runs once per deployment, before a new revision receives traffic. From a built workspace run `node apps/api/dist/bin/migrate.js`. The image already supplies Node and starts in `/app`, so its argument is `apps/api/dist/bin/migrate.js`. Run one migration job at a time.

Set `DATABASE_URL` to the direct `tactus_migrator` PostgreSQL URL for the database created by [bootstrap](../../packages/db/README.md#database-bootstrap-49). Use the same role URL format as bootstrap. For a hosted database require verified TLS and inject the URL from Secret Manager inside the job. Keep it off the CI runner and command line.

[`runMigrate({ env, clock, logger, connect })`](src/bin/migrate.ts) checks the connected role with `checkRolePosture()` before applying any migration. It runs the `migrate()` function from `@tactus/db`, then checks forced row-level security and audit coverage against the resulting catalog, even on a rerun with nothing pending. Success exits 0 and logs `migrations applied`, the number of new Drizzle journal entries in `applied`, and `durationMs`. Graphile Worker maintains a separate migration history.

Missing or invalid configuration, connection errors, failed migrations and failed checks exit 1. Stop the deployment. Review the reported phase or catalog problems without logging the URL or raw database errors. A coverage failure occurs after commit. Repair it with a forward migration before retrying. The local `db:migrate` command and `packages/db/dist/bin/migrate.js` remain available for development and omit these deployment checks.

To test the image argument from a built checkout with disposable Postgres, run `pnpm --filter '@tactus/api...' build` followed by `TACTUS_TEST_COMPILED_CLI=1 pnpm --filter @tactus/api exec vitest run src/bin/migrate.test.ts`.

### Local restore verification

Run `node apps/api/dist/bin/verify-restore.js` against **synthetic, disposable databases**. Keep writes frozen from before the dump through verification. The verifier opens a separate read-only, repeatable-read transaction on each database. It cannot recover the source snapshot from an earlier export.

- Set `SOURCE_DATABASE_URL` and `DATABASE_URL` (the restored copy) to direct `tactus_migrator` URLs for different databases on the same `127.0.0.1` server. Use the [bootstrap URL format](../../packages/db/README.md#database-bootstrap-49) without query parameters. Unset `PG*` connection settings. Keep credentials in the environment and out of command arguments.
- Pin the intended destination independently with `RESTORE_DRILL_TARGET` in the exact form `127.0.0.1:5432/drill_copy`, including the port even when using the default. The CLI rejects non-loopback hosts, sockets, missing pins and mismatches before connecting.
- [`runVerifyRestore`](src/bin/verify-restore.ts) takes two idle migrator clients and checks both roles, forced RLS and audit coverage. The caller retains both clients. Both Drizzle journals must be ordinary tables with RLS off and matching `hash` and `created_at` entries. The verifier rejects partitioning and inheritance on the journals or public tables, foreign public tables and restrictive read policies.
- Full verification counts global rows and compares tenant counts separately for each UUID listed in `public.org`. The two org lists must be identical, nonempty and free of duplicates. An empty org table cannot prove that tenant tables are empty under FORCE. Only when `org` is absent on both sides (before #30) does a full run skip tenant tables. The sole flag, `--schema-only`, skips org enumeration and all row counts.
- Exit 1 indicates a configuration, connection, check or comparison failure. Exit 0 logs `restore verified` with counts of tables checked, rows counted and tables skipped.

Any skip leaves completeness unproved. Compare the expected synthetic org list independently before treating counts as evidence. Forced RLS hides orphan rows for IDs absent from both org lists. Matching counts also cannot detect substitutions within a table and org. This local check does not run an export, restore or PITR drill. Hosted verification remains disabled pending a staging-only allowlist, verified TLS and an isolated restore job.

### Build and run

From the repo root, on a clean checkout:

```sh
docker build -t tactus-app:dev .
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1:8080:8080 tactus-app:dev
docker run --rm -e DATABASE_URL tactus-app:dev packages/db/dist/bin/migrate.js
```

The build needs BuildKit (the default since Docker 23).

### Adding a program or a root

- A program in a package the image already ships needs nothing: build it into that package's `dist/`, and run it by path.
- A new root is a workspace package whose program ships, along with its runtime workspace dependencies. Add it to `ARG IMAGE_ROOTS` at the top of the Dockerfile (space-separated). #122 adds `@tactus/synthetic`.
- Every new workspace package, root or not, needs a `COPY …/package.json` line in both the `build` and `prod` stages. `scripts/dockerfile.test.ts` fails until it has one.
- Only each package's `package.json`, `dist/`, `node_modules/`, and `migrations/` ship. A program that reads another folder at run time needs the `prod` stage to copy it.
- The `prod` stage deletes `src/**/*.ts`, `*.test.*`, `*.tsbuildinfo`, and `.env*` files that third-party packages publish.

### Hardening

The `image` job in [`ci.yml`](../../.github/workflows/ci.yml) proves each property on the built image:

| Smoke test | What it proves |
|---|---|
| Runs locked down | The API serves `/api/v1/health` with a read-only filesystem and no tmpfs, no capabilities, and no new privileges |
| Graceful stop | `docker stop` ends with exit code 0 |
| Non-root by default | The image's user, and the process's UID, are 65532 |
| Can't modify itself on a writable filesystem | The code is root-owned, so writing it, or creating a file in `/app`, fails with `EACCES` even without `--read-only` |
| Read-only means read-only | With `--read-only`, writing fails with `EROFS` |
| No shell | Neither `/bin/sh` nor `/busybox/sh` exists |
| Bad config fails fast | `PORT=0` exits 1 and names `PORT` |
| Other programs run by path | The migrator runs, and every migration ships next to `dist/` |
| Node version | The runtime's major is `.nvmrc`'s |
| Contents, and the SBOM | No tests, sources, `.env` files, or development packages ship |

Cloud Run can't enforce a read-only root filesystem, so there the file ownership protects the code.

### What CI produces

The composite action [`build-image`](../../.github/actions/build-image/action.yml) takes a `revision` (the commit SHA), builds once, and loads the image as `tactus-app:ci`. The calling job sets the digest-pinned `BUILDKIT_IMAGE` and `SYFT_IMAGE`. Its outputs:

- `oci-archive`: the path to `app.oci.tar`.
- `digest`: `sha256:…` of the image manifest in the archive, also written to `digest.txt`.
- `sbom`: the path to `sbom.spdx.json` (SPDX 2.3, from Syft).

A run that passes the gate uploads all three files as the artifact `app-image`, kept 30 days. #45 promotes that archive by digest, and #46 deploys previews from it. The image is dated by its commit, so rebuilding the same commit with a warm cache gives the same digest.

### Vulnerability policy

Grype scans the SBOM and fails on **every** High or Critical finding, whether or not a fix exists. By operator decision (2026-12-24, #24), there's one standing exception: `deb` findings below Critical that Grype calls `wont-fix`. That's Grype's name for Debian's `no-dsa`, `postponed` and `ignored`, so it means there's no fix in this Debian release yet, not that there never will be. Once there is one, the finding fails the gate again. A Critical, and any `npm` or other package type, still fails. The gate is the composite action [`gate-image`](../../.github/actions/gate-image/action.yml): Grype with [`.grype.yaml`](../../.grype.yaml), then [`scripts/grype-policy.ts`](../../scripts/grype-policy.ts) for the Critical limit and the exceptions' dates. PR findings appear under code scanning, category `image`.

[`image-rescan.yml`](../../.github/workflows/image-rescan.yml) runs nightly on `main` and when a release is published. It uploads a full report, with no ignore rules, under code scanning category `image-rescan`, then runs the same gate. A release scans the `app-image` archive that CI built on `main` for that commit, so publish within the 30 days it's kept. The release gets an OpenVEX document (`openvex.json`, from [`scripts/grype-vex.ts`](../../scripts/grype-vex.ts)) that lists the ignored `deb` findings as `under_investigation`, because nobody has assessed them one by one.

Fix a finding by updating the dependency or the base image's digest. If neither can fix it, propose an entry under `ignore` in [`.grype.yaml`](../../.grype.yaml) in a PR, for the operator to approve. Each entry is exactly this shape, for one vulnerability and one package:

```yaml
ignore:
  # reason: <why it's unexploitable here, or why there's no fix>
  # approved-by: operator
  # review-by: YYYY-MM-DD
  - vulnerability: CVE-0000-0000
    package:
      name: libexample\+\+
      type: deb
```

Grype reads `name` as a regular expression that must match the whole name, so escape `.` and `+`. Unescaped, `libstdc++6` matches nothing. The gate fails from the day after `review-by`, until the entry is renewed or removed. An entry like this can also cover a Critical.

### Third-party credential checks (offline, #84)

[Credential admission](src/credentials/access.ts) intersects a freshly resolved PAT or service account with the current owner's target permissions, credential scopes and data-class ceiling. Admission checks wall-clock expiry before and after each charge. Expiry stops further debits and suppresses quota details. A completed debit stands. The trusted caller supplies each bucket's capacity and hourly refill rate. There are no default quotas.

An authorized attempt charges the credential first, then the org. Both Postgres bucket keys include the tenant and are pseudonymous. A credential refusal leaves the org budget untouched. An org refusal retains the credential charge. For a limited result, [the HTTP adapter](src/credentials/http.ts) returns a 429 problem with `RateLimit-Policy` and `RateLimit` naming the rejecting bucket (`api.credential` or `api.org`). The policy's `q` gives the hourly refill rate. Capacity controls the available burst separately. `Retry-After` gives the wait in whole seconds, rounded up. An org refusal after spending the last credential token uses the longer of the two known waits. Another request may consume the next token first. Authorization and lookup failures disclose no quota details.

The initial webhook projection accepts only subscribed RSVP changes and attendance marks in the credential's org. Each attempt rechecks the credential and owner. The summary contains only directory fields. Notes, internal events, imports and arbitrary payload extensions stay out.

Run `pnpm --filter @tactus/api test -- src/credentials/access.test.ts src/rate-limit/index.test.ts` in the devcontainer for synthetic evidence. The tests race for each last slot against real Postgres, isolate tenants, check the response headers and refill boundaries in process, and exercise scope loss, owner denial and revocation on replay. The credentials and permission lookups are synthetic.

This boundary has no public authentication route or transport. Before activation, review credential storage, issuance and revocation, administrator-only sensitive grants, role resolution, endpoint consent, signed delivery through the guarded client, replay controls, rate settings and abuse response. Never treat a request body as a trusted credential, endpoint, resource classification or source event.
