# Tactus infrastructure

The [bootstrap](https://github.com/tactus-project/tactus/issues/43) and [environment](https://github.com/tactus-project/tactus/issues/44) configurations support offline review only. No deployment workflow is enabled here. The operator still needs to supply the GCP project numbers, Cloudflare identifiers and bootstrap outputs, verify effective IAM, and authorize rollout. Never `tofu apply` from a laptop except bootstrap.

## Layout and non-secret inventory

Reusable components live in `modules/`. Each directory in `roots/` is an independent configuration. The staging CI root uses the built-in provider. Roots with external providers use their own lockfile. Only the default workspace is supported.

| Root | Project | State prefix | Who applies |
| --- | --- | --- | --- |
| bootstrap-staging | tactus-staging-518404 | bootstrap | Operator |
| bootstrap-production | tactus-518404 | bootstrap | Operator |
| staging | tactus-staging-518404 | env | Operator, in the private foundation checkout |
| staging-ci | tactus-staging-518404 | ci | Staging CI after operator approval and bootstrap |
| production | tactus-518404 | env | CI after bootstrap and approval |
| cloudflare | tactus-518404 | cloudflare | Production CI after approval |

Each project uses a private `<projectId>-tfstate` GCS bucket in `us-east1` with versioning and a 90-day noncurrent lifecycle. Staging CI uses a separate versioned `<projectId>-tfstate-ci` bucket with the same noncurrent lifecycle. `environments.json` contains the repository name, immutable numeric repository and owner IDs, zone name, project IDs from #76 and region. Keep IDs as strings. Before enabling deployment, the operator must add `cloudflare.accountId`, `cloudflare.zoneId`, and each project's `projectNumber`, `wifProvider`, `tofuServiceAccount` and `tofuPlanServiceAccount`. The mock numbers in tests must never be used as inventory. No personal email, credential, Neon owner URL or management token belongs in configuration, state or plans.

The Zod contract in `scripts/infra-inventory.ts` checks this file in the root test suite. For the isolated first staging run, `node scripts/infra-inventory.ts staging` requires the staging bootstrap outputs. The full check requires both projects and both Cloudflare IDs. The current pre-bootstrap inventory deliberately fails that check. Record each project number as a positive decimal string before or alongside all three bootstrap outputs. The provider name must identify that project's `github-actions` pool and `github` provider. The Plan and Apply emails must match their respective service accounts in that project. Record the two Cloudflare IDs together. New inventory keys require a schema change. These offline comparisons cannot confirm live ownership or effective permissions.

## Service accounts and secrets

The staging and production roots each call `modules/gcp-env` with their own project and region. The inventory records **expected** account emails and the Docker repository prefix before deployment. Compare them with the root outputs during rollout. Append `/app@sha256:<digest>` to `artifactRepository` for the image. The regional `tactus` repository has immutable tags. Cleanup preserves the 20 newest versions and deletes untagged versions older than 30 days.

| Account | Intended use | Database secret access |
| --- | --- | --- |
| `tactus-api` | API service | `db-app-url` |
| `tactus-worker` | Worker pool | `db-worker-url`, `db-app-url` |
| `tactus-migrator` | Deploy-time migration job | `db-migrator-url` |
| `tactus-db-admin` | Manually triggered bootstrap and verification jobs | All four URLs |
| `tactus-media` | Future media processor, no grants | None |
| `tactus-deployer` | Application deployment | No direct access |

| Secret container | Future value source | Accounts with access |
| --- | --- | --- |
| `db-admin-url` | Operator, direct Neon owner URL (#123) | `tactus-db-admin` |
| `db-migrator-url` | Migration URL (#123) | `tactus-migrator`, `tactus-db-admin` |
| `db-app-url` | Application URL (#123) | `tactus-api`, `tactus-worker`, `tactus-db-admin` |
| `db-worker-url` | Worker URL (#123) | `tactus-worker`, `tactus-db-admin` |
| `auth-secret` | Runtime setup (#123) | `tactus-api` |
| `sentry-dsn` | Operator (#82) | `tactus-api`, `tactus-worker` |
| `ses-access-key-id` | Operator after send-only IAM setup (#155) | `tactus-api`, `tactus-worker` |
| `ses-secret-access-key` | Operator after send-only IAM setup (#155) | `tactus-api`, `tactus-worker` |

Each container has a single `us-east1` replica. Its labels identify the environment and purpose. Database values are full connection URLs for separate Neon projects. The worker uses `DATABASE_URL_WORKER` for its pool and `DATABASE_URL` for application commands. No hosted database, secret version or Neon management token is needed here.

Only after operator approval, verify the target project, secret ID and input source. To add a version, pipe the exact bytes from a secure source to the following command on standard input. Disable shell tracing and avoid trailing newlines. Never put a value in a command argument, log, Git, OpenTofu configuration, plan or state.

```sh
gcloud secrets versions add "$secret_id" --project="$project_id" --data-file=-
```

The deployer can write only to this repository and act as the first four service accounts above. Treat that capability as database-equivalent. Its WIF principal uses the project's own numeric ID and the matching GitHub Environment on `main`. Production requires approval. Cloud Run resources and their deployment grants belong to #123.

Every environment grant must appear in the [golden list](modules/gcp-env/tests/iam.tftest.hcl) and its declaration must appear in the [source check](modules/gcp-bootstrap/tests/contract.tftest.hcl). Keep both environments covered. The negative control adds an API project-wide accessor to the comparison only. The production proposal still gives its infrastructure accounts project-level Secret Manager roles. The operator manages staging foundation IAM, secret containers, registries and runtime through the existing staging root. All runtime access in the roots is per secret. The [offline import IAM proposal](#offline-import-iam) has its own golden comparison and no callers.

After authorized rollout, link the successful staging and production deployment runs and a second no-change plan in the PR. Review effective IAM for basic roles and verify `gcloud iam service-accounts keys list --managed-by=user --iam-account="$email" --project="$project_id"` is empty for each Tactus identity. Use an operator-approved temporary manual job on `main` to confirm staging can impersonate only its own deployer, production impersonation returns `PERMISSION_DENIED`, and a job without an environment cannot exchange its token. Keep tokens and credentials out of the record.

## Runtime

**Required before rollout (#382–#384).** Verify the [combined budget, worker and capacity policy](../docs/decisions/2027-01-02-operator-decisions.md#operations-and-environments). Exercise a wake from zero for urgent jobs and due timers, fair bounded batching, recovery from missed wakeups and idle grace under bursts. Show before-credit costs including preview and pinned workloads. Document Neon control gaps and compare alternatives before any provider change.


Both environment roots keep [gcp-runtime](modules/gcp-runtime) at `count = 0`. They require no hosted database, management token or application credentials. The [plan matrix](modules/gcp-runtime/tests/contract.tftest.hcl) uses synthetic inputs. Each environment needs a separate reviewed change to activate it. Pair with the operator on the first apply. Keep CI disconnected from the hosted database.

| Resource | Identity | Node arguments under `/app` | Limits |
| --- | --- | --- | --- |
| `tactus-api` | `tactus-api` | `--import ./apps/api/dist/instrument.js apps/api/dist/main.js` | 0–2 staging, 0–4 production, 80 concurrent, 60 s |
| `tactus-worker` | `tactus-worker` | `apps/api/dist/worker.js` | Manual, zero instances |
| `tactus-migrate` | `tactus-migrator` | `apps/api/dist/bin/migrate.js` | One task, no retries, 600 s |
| `tactus-db-bootstrap` | `tactus-db-admin` | `apps/api/dist/bin/db-bootstrap.js` | One task, no retries, 300 s |

The [image](../Dockerfile) retains the workspace paths and includes #50's instrumentation. The [deployment migrator](../apps/api/README.md#deployment-migrations) checks the connected role before migration and RLS and audit coverage afterward. Any failure must stop promotion. The API and worker each get one CPU and 512 Mi. API startup and liveness use `GET /api/v1/health` on 8080. Verify that zero worker instances actually stop billing and that the service can suspend. A stopped worker processes neither queued nor periodic jobs.

**Placeholder rule.** Never give the public hello image application secrets or runtime identities. Its digest, health response, job behavior and suitability for a separate, credential-free smoke test remain unverified. Decide the first deployment sequence with the operator and #45. The proposed credential-bearing resources accept only the environment's own `app@sha256:…` image. Verify its provenance before use. #45 owns later image and service traffic changes. After rollout compare `runtime` outputs (`apiService`, `apiUrl`, `workerPool`, `migrateJob`, `bootstrapJob`) with the deployed resources and review a matching inventory schema update. Never publish a mock URL.

**Trust review.** The [proposal](modules/gcp-runtime/iam.tf) includes public invocation of the API alone and per-resource developer access for that project's deployer on all four resources. These are database-equivalent deployment powers. Review effective access, including the ability to modify and execute the admin job, before approval. Confirm the #148 origin lock on the public `run.app` URL with only the health exception. Treat Cloud Run request URLs including query strings as logged. Keep tokens out of URLs or verify log exclusions before introducing tokenized links.

### Environment contract

Secret IDs below refer to version `latest` in this environment's Secret Manager. All required versions must exist and access must be tested before creating a revision.

| Consumers | Variables and sources |
| --- | --- |
| All four | `TACTUS_ENV` matches the environment and `NODE_ENV=production`. |
| API and worker | `DATABASE_URL` from `db-app-url`, `GOOGLE_CLOUD_PROJECT` from inventory, `TACTUS_APP_ORIGIN` is `https://staging.jointactus.com` or `https://jointactus.com`, `TACTUS_MONDAY_IMPORT_ORGS` is a comma-separated list of org UUIDs (empty by default), `SENTRY_TRACES_SAMPLE_RATE=0`. |
| API | `TACTUS_AUTH_SECRET` from `auth-secret`, `TACTUS_AUTH_MAIL_FROM` is `Tactus <login@…>` using inventory `mailDomain`. |
| Worker | `DATABASE_URL_WORKER` from `db-worker-url`. `TACTUS_BOOTSTRAP_EMAILS` stays empty. |
| Migration | `DATABASE_URL` from `db-migrator-url`. |
| Bootstrap | `DATABASE_URL` from `db-admin-url`. `TACTUS_APP_DATABASE_URL`, `TACTUS_MIGRATOR_DATABASE_URL` and `TACTUS_WORKER_DATABASE_URL` reference the three matching role URLs. |
| API and worker, `mail_enabled` | `TACTUS_MAIL_PROVIDER=ses`, `TACTUS_MAIL_FROM_DOMAINS` from `mailDomain`, `TACTUS_SES_REGION` from `var.ses_region` (the roots must pass inventory `aws.region` at rollout), `TACTUS_SES_NAME_PREFIX=tactus-<env>`, `TACTUS_SES_ACCESS_KEY_ID` and `TACTUS_SES_SECRET_ACCESS_KEY` from the matching `ses-*` IDs. |
| API and worker, `sentry_enabled` | `SENTRY_DSN` from `sentry-dsn`. |
| API and worker, `r2_enabled` | `TACTUS_S3_ENDPOINT=https://<accountId>.r2.cloudflarestorage.com`, `TACTUS_S3_REGION=auto`, `TACTUS_S3_BUCKET_MEDIA=tactus-<env>-media`, `TACTUS_SECRET_STORE=gcp`, `TACTUS_SECRET_REGION=us-east1`. Each gets `TACTUS_S3_ACCESS_KEY_ID` and `TACTUS_S3_SECRET_ACCESS_KEY` from its [own pair](#r2-and-import-credentials). |
| Worker only, `r2_enabled` | `TACTUS_S3_BUCKET_IMPORTS=tactus-<env>-imports`. |

Mail, Sentry and R2 default off. Wait for #155's verified SES identity and send-only key, and #82's DSN respectively. The current [API parser](../apps/api/src/config.ts) requires mail configuration even with the gate off. Resolve that before deploying the API. Never enable external mail as a workaround. A sensitive variable would still persist operator addresses in plans and state. Decide how to deliver `BOOTSTRAP_EMAILS` privately before enabling provisioning. #148 and #45 own future edge and release variables.

### Rotating credentials

Use Compose until a shared database is necessary. After approval use a separate Neon Free Postgres 17 project per environment, isolated from previews and unrelated applications. Generate independent random role passwords and at least 32 random bytes for the auth secret (hex encoded) outside OpenTofu and CI. Add full URLs through the [secure version procedure](#service-accounts-and-secrets). Require verified TLS, direct owner and migrator endpoints and direct worker sessions until listener and queue behavior through a pooler is proven.

Coordinate a maintenance window for role rotation. Drain callers, update the matching secret versions together, execute #49's bootstrap with the direct owner URL, then verify the role posture, migrator ownership and forced RLS. Redeploy and test every consumer before restoring traffic. Revoke obsolete access and retire old secret versions. On failure keep traffic stopped and reconcile the database passwords and matching versions together. Rotating the auth secret signs users out.

### Before rollout and real imports

- Record a monthly projection before credits across staging and production. Include requests, job executions, backups, storage, retained container images and egress. Verify the combined $10 alert and Cloud Run caps ($3 staging, $7 production). The alert cannot stop spending. Defer paid upgrades, always-on capacity and excess costs for operator review.
- Use synthetic data only. Record the paired apply and an empty second plan, plus connectivity, role isolation, suspend and wake-up tests with idle pools, health checks and scheduled jobs. Keep credentials, SQL and tenant values out of evidence.
- Before #83, demonstrate restricted emergency access, audited approval and revocation and provider alerts (#125). Test synthetic canaries against provider and server logs for credentials, parameters, statements and failed row values. Provider coverage and retention remain unverified.
- Prove locked nightly dump retention and a successful isolated restore including per-tenant counts (#48). Record available PITR and test within its window if supported. Resolve control gaps with the operator before importing real data.

### Capacity and candidate pins (#384, #387)

[The offline planner](../scripts/capacity.ts) and [synthetic cases](../scripts/capacity.test.ts) return recommendations only. They have no provider access, create no resources and send no notifications.

Call `planCapacity(clock, estimate, request, verifiedImages)` against one trusted, complete inventory for the current UTC month. Pass `null` for the request to check expiry and existing pressure alone. Refresh before the estimator's exclusive `validUntil` instant, at month rollover and after every change. Serialize decisions and recheck actual costs and resource identities before any future activation.

- Round each estimate up to integer thousandths of USD before credits. Count incurred spend and irrevocable commitments once in `fixed`, split between production Cloud Run, staging Cloud Run and all other services. Include security, backup, recovery, storage, transfer, images, database, logging and mail costs.
- Each workload reserves remaining avoidable Cloud Run cost in `run` and remaining non-reclaimable expenses in `other`. Count pins, previews and experiments in staging. Charge essential controls to their actual project. Preserve sunk costs and retained data even when compute stops.
- Reclaim expired compute first. If needed suspend lower-priority workloads, starting with idle previews and experiments, then active previews, then shared staging. Protect active pins, production and essential controls. A proposal cannot displace a peer or higher priority. Denial returns `notifyOperator` and a fixed reason. Escalate without an automatic upgrade or budget increase.

For each pin use a fresh, never reused UUIDv7 and explicit expiry. Supply independently verified release SHA and image digest pairs from the trusted #45 checks, separate from the proposed pin. The resulting target fixes the exact pair, a unique synthetic database name, capture-only mail and zero minimum capacity. A newer staging build leaves prior reservations intact. Pin output carries no staging verification record and cannot replace the [release checks](../scripts/deploy-release.ts).

Renew before expiry by submitting the same ID and verified pair with a later expiry. Recheck the entire budget using the replacement reservation, which must cover at least the previous estimate. On expiry match the complete returned pin identity and expiry against current ownership before reclaiming compute. This model never deletes a database. Future rollout must separately prove isolated credentials, database and mail boundaries, expiry enforcement, suspension and cleanup against disposable resources. Pinning never authorizes deployment or access to real data.

## Backup and recovery

**Offline only (#48).** The [proposed bucket](modules/backups/main.tf) remains disconnected. The [synthetic drill](../apps/api/src/bin/recovery-drill.test.ts) copies a fixed inventory of global and tenant fixture rows, including empty parts, to a second disposable Postgres database. It uses one read-only source snapshot, create-only in-memory objects, checksums and a final completion marker. It compares the restored contents and runs the [full verifier](../apps/api/src/bin/verify-restore.ts) for posture, forced RLS, audit coverage, migrations and per-tenant counts. It exercises missing and substituted parts, interruption, retry, nonempty targets and lost rows under the second tenant. Both databases start from migrated test templates. Audit triggers regenerate audit rows. This leaves full schema, sequence and audit-history portability, hosted delivery and provider PITR unproved.

Run `pnpm --filter @tactus/api exec vitest run src/bin/recovery-drill.test.ts --maxWorkers=1` with Docker, then `pnpm exec vitest run scripts/recovery-evidence.test.ts`. The [evidence checks](../scripts/recovery-evidence.ts) take fresh, independently collected observations. Keep IDs opaque and internal. Report only statuses, timing, counts and pre-credit recovery cost per environment in cents to #382. The synthetic amounts are test inputs. Actual archive storage, request, egress, restore compute, retention and alert costs remain unknown. Reserve recovery and alerts ahead of previews, pins and shared staging. Escalate capacity gaps to the operator within the combined $10 budget.

### Before activation

1. Require operator approval for recovery, access, spending and retention changes. Dormant environments need no schedules. For enabled environments, use dedicated projects and verified direct TLS. Restrict the export identity to its own credential, read-only tenant-scoped database access and creation of unique objects. Deny read, overwrite, deletion, role administration and RLS bypass. Exclude runtime identities from backups. Keep the backup invoker limited to starting and observing fixed jobs.
2. Schedule the UTC 08:00 export with two retries and wait for verified completion. Record a success only after verifying the complete archive with the marker published last. Include every table, tenant and empty part, schema and sequences at one consistent snapshot. Exclude role passwords. Alert on any failed execution and after 26 hours without success. Investigate retries and missed nights, protect the last known good archive and quantify possible loss from the last successful snapshot. Losing the database can also lose its audit log.
3. Check seven consecutive daily recovery points in staging and fourteen in production. Use the 08:00 UTC day boundary and allow until 10:00 for the latest scheduled point. Monitor actual expiry. Require exactly 35 days of locked retention, deletion scheduled at age 36 days, no versioning and no soft delete. Lock only after a successful isolated drill and separate approval of the irreversible change. Verify denied overwrite and deletion using a disposable object.
4. In staging only, use a fixed isolated restore job with exclusive staging dump reads. Keep database and provider credentials outside CI. Verify monthly and on demand with two synthetic tenants on a new empty target, using the matching snapshot manifest. Treat `full` as requiring all verifier checks with zero skipped tables and exact expected tenants. A mismatch blocks retention locking and real imports.
5. For supplemental PITR, commit two distinct synthetic markers bracketing a recovery instant and check fresh provider history. Verify a separate isolated target for the selected instant, including the earlier marker and excluding the later one. Record actual history limits. A documented unavailable window yields `dump_only` after a good dump drill. A failed or missing attempt inside the window fails the drill. Clean up only drill-created resources and credentials on every exit, alert on failure and keep PITR separate from dump verification.

### Production recovery

The operator must keep production backups, recovery jobs and new targets inside the production project. Never restore to previews, staging or a runner. Freeze writes, preserve the original target, and select a verified dump or verified point within available history. Restore into a fresh isolated target. Compare the expected tenant inventory, contents, sequence state, migrations, roles, RLS and audit coverage before changing secrets. Reconcile any data loss with the operator. After approval switch credentials and traffic together and verify reads and writes. If verification fails, stop traffic, reconcile any intervening writes and restore the prior target and matching secret versions before reopening. Revoke obsolete credentials and review cleanup after confirming recovery.

## Edge

The [Worker and SPA configuration](../apps/edge/README.md) is for offline review (#148). No infrastructure root provisions the edge routes, DNS records, secret or grants. The Cloud Run environment leaves the optional origin lock and client IP trust unset. Deployment and activation need separate review. Verify the trusted Worker before enabling the API lock, then verify direct access is blocked before trusting its client IP header.

## Alerts

**Offline proposal (#125).** No root calls [alerts](modules/alerts). All three GCP policies are disabled. The [mock plans](modules/alerts/tests/contract.tftest.hcl) compare the complete filters for both projects. They use a synthetic channel per project, a 300-second notification rate limit and 1,800-second auto-close. The [synthetic cases](modules/alerts/tests/matches.tftest.hcl) check patterns only. Cloud Logging evaluation, the #48 channel, Secret Manager audit coverage and all four Neon alerts remain unverified. No email is sent.

The operator approved one offline [audit declaration](modules/alerts/audit.tf). It grants no access. Both mock plans check the selected project's `secretmanager.googleapis.com` settings for exactly `DATA_READ` and `ADMIN_READ` with no exempt principals. The [source check](../scripts/infra-policy.test.ts) permits this exact declaration only in that file and rejects calls to the module. Applying the module would manage the service's audit settings even with all alert policies disabled.

| Policy | Expected activity after rollout | First response |
| --- | --- | --- |
| `iam-policy-changed` | Manual policy and role changes. The project's `tactus-tofu` Apply account is excluded. | Compare actor, target and grant or revocation against the reviewed PR and approved plan. Investigate unexplained access immediately. |
| `identity-or-key-changed` | Key creation or upload and WIF pool changes always alert, including Apply. Creating, deleting or enabling an account alerts outside Apply. | Inspect key ownership, pool trust, impersonation and recent uses. Contain unauthorized access and review downstream credentials. |
| `secret-accessed-unexpectedly` | Manual reads, missing attribution and any reader or target outside the reviewed pairs. | Verify the workload and target version privately. Check associated sessions, contain the caller and coordinate [rotation](#rotating-credentials) if exposed. |
| `db-connect-unexpected-principal` (pending) | Unverified workload or source, wrong environment and emergency sessions. | Match the connection to the approved workload or temporary access record. Verify revocation and session termination. |
| `db-login-unexpected-role` (pending) | Unknown and privileged logins, including bootstrap and owner access. | Check who authorized the session, role scope and expiry. Review subsequent actions. |
| `db-auth-failed` (pending) | Every failed authentication, including stale credentials. | Check recent rotations and source. Investigate repeated failures and any subsequent success. |
| `neon-admin-changed` (pending) | Project, branch, restore, role, credential, membership and access changes including emergency grants and revocations. | Compare against approval and the intended project and branch. Check affected identities and restored copies. |

The secret alert filter suppresses notifications only for the 15 [reviewed reader and secret pairs](modules/gcp-env/tests/iam.tftest.hcl) in the selected project. These reads remain in scope for auditing. Both the account email and the full version path must match. The proposal recognizes the project's ID or number and a positive version number or `latest`. Unfamiliar paths can cause extra alerts. No exceptions cover backup or drill jobs (#48), deployer reads of `edge-secret` (#148), import credentials or R2. Review exact workloads, targets and environments before adding any. A compromised approved identity can still perform expected operations silently. Review every Apply plan and correlate approvals with audit history.

### Database alert rehearsal

Exercise the [offline classifier](../scripts/database-alerts.ts) with
`pnpm exec vitest run scripts/database-alerts.test.ts`. The [synthetic cases](../scripts/database-alerts.test.ts)
cover the four pending database alerts in both environments. No source adapter,
email channel or audit permission is installed. Keep all production data blocked.

- Bind each environment to an independently verified project, branch and three distinct workload identities. Use opaque UUID references from restricted records. Require direct, verified TLS and a nonprivileged role. The API may use `tactus_app`, the worker may use `tactus_app` and `tactus_worker`, and the migrator may use `tactus_migrator`. Include the worker's application connection as well as its queue connection. These are synthetic expectations for review.
- `databaseAlerts` returns the matching policy names. An empty array means a recognized workload and role. Null means an audit gap requiring investigation. Alert on pooled or unverified access, bootstrap and emergency sessions, privileged roles, every failed authentication and all administrative changes. The proposal has no exceptions for drills, backups or maintenance. A service account name, application-supplied identifier, role name or secret read cannot establish identity.
- Normalize at the source before any export. Store actor, temporary subject, event, branch and project references only in restricted evidence. Keep the mapping to actual identities private. Reject unexpected fields, including statements and provider messages. Test every sink with synthetic canaries.
- For #382, use `databaseAlertEvidence` per environment on isolated probes outside the 300-second rate limit. Match one receipt per expected alert. Require successful pooled access, a successful direct bootstrap owner login and a successful branch change with its administrative alert. Correlate grant, successful emergency login, revocation and denied login for the same temporary subject. Verify existing session termination separately. Include source, collection and receipt times in UTC with millisecond precision.
- Retain only aggregate latency, count, observed retention days, fixed gap names and monthly monitoring cost in integer thousandths of a US dollar before credits. Include audit ingestion, collector, export, storage and notification charges. Replace the example monitoring reservation in #382 with the combined measured amount, counting shared costs once. Protect alerting under capacity pressure. Unknown costs, coverage or delivery require operator review.

A clean rehearsal still needs an operator assessment of actual attribution, retention, privacy, response latency, rate-limited events, access termination and delivery. Synthetic results never authorize an import, provider change or budget increase.

### Evidence required before real imports

See the [hosted database comparison](../docs/research/hosted-postgres.md) for documented gaps, synthetic costs and the outstanding operator exercises.

1. Before authorizing rollout, compare the authoritative declaration with existing and inherited audit settings in both projects. Preserve other coverage, including any additional log levels. Stop for operator review if the proposal would reduce coverage. Verify effective Secret Manager data and admin read logging with no exempt principals, log routing, exclusions, retention and viewer permissions.
2. Verify Neon authentication and administration sources independently on the selected plan. A secret read cannot prove a connection. Require attribution for direct sessions, failures and emergency grants through revocation. Confirm project, branch, workload, actor, role, operation, result and time. Verify each mapping for `tactus_app`, `tactus_worker` and `tactus_migrator`. Require evidence and separate review for maintenance, backup or staging drill exclusions. Owner and emergency use must always alert.
3. Measure source latency, retention, permissions and costs, including log ingestion, storage, export and notification costs against the combined $10 monthly development budget. Escalate missing coverage and any upgrade to the operator before #83. Keep real data out until gaps are resolved.
4. Review a separate change for the verified sources, both environment roots, policy enablement and each project's #48 email channel. Keep the address out of Git. With authorization, test only synthetic staging data and temporary identities. Exercise manual IAM grants and revocations, identity and WIF alerts, an operator secret read, direct verified-TLS access, a failed login, owner access, temporary emergency access through expiry or revocation and a disposable branch change. Verify delivery within minutes and reconstruct each event from the audit trail even when emails are rate limited. Check approved deploys and nightly backups for noise.
5. Test redaction at the source and destination with synthetic canaries. Record policy, environment, event and arrival timestamps and any gaps on the rollout PR. Keep attribution in restricted evidence. Never forward raw logs, statements, parameters, row values, credentials or connection strings. For suspected exposure, start the [ADR-017 breach-notification process](../docs/technical-design.md#adr-017-data-classification-and-gdpr-baseline-revised-2026-10-10) and preserve the incident timeline. Confirm the operator's 72-hour runbook is available before rollout.

## R2 and import credentials

The [R2 module](modules/r2) is for offline review only (#47). No root calls it. Both `gcp-env.r2_secret_containers` and `gcp-runtime.r2_enabled` default to false. The [container tests](modules/gcp-env/tests/iam.tftest.hcl) plan four empty secrets with one `us-east1` replica and labels `tactus-env=<env>` and `tactus-purpose=r2`. All existing grants stay unchanged. No root provisions R2 access, import roles or secret versions. Deployment remains disabled.

For each of `staging` and `production`, the [mock plans](modules/r2/tests/contract.tftest.hcl) cover private `tactus-<env>-imports` (fetched sources and previews) and `tactus-<env>-media` (member files). Cloudflare 5.28.1 spells the ENAM location hint `enam`. It applies at first creation and does not guarantee placement. Verify the actual locations before use. Disable `r2.dev` on both. Keep custom domains and CORS absent. Abort incomplete multipart uploads after seven days. Tenant purge owns deletion of completed objects. Both production buckets have `prevent_destroy`.

### Proposed access for operator review

**D19.** Only the production-approved workflow may provision R2, including staging buckets. Keep the read-only plan path separate from account-wide administration. Never give the edit token to autonomous staging. Verify denial from staging and separation from zone and Workers credentials. The current template has no R2 token path.

After approval the operator mints two application tokens per environment by hand (#153). Select **Object Read & Write** for only the listed buckets. R2 application tokens are bucket-scoped. Never use an account-wide token for an application.

| Token | Buckets in this environment | Secret Manager IDs for the key pair | Proposed sole reader |
| --- | --- | --- | --- |
| `tactus-<env>-api` | `tactus-<env>-media` | `r2-api-access-key-id`, `r2-api-secret-access-key` | `tactus-api` |
| `tactus-<env>-worker` | `tactus-<env>-media`, `tactus-<env>-imports` | `r2-worker-access-key-id`, `r2-worker-secret-access-key` | `tactus-worker` |

### Offline import IAM

The [import IAM proposal](modules/import-iam/iam.tf) covers import credentials separately from R2 keys. No root or intermediate module calls it. The [source policy](../scripts/infra-policy.test.ts) pins the exact declarations and rejects calls. The [mock plans](modules/import-iam/tests/contract.tftest.hcl) compare both custom roles and every rendered grant for staging and production.

| Principal | Role | Intended access |
| --- | --- | --- |
| `tactus-worker` | `roles/secretmanager.secretAccessor` | Read import credential versions |
| `tactus-api` | `tactusImportSecretWriter` | `secretmanager.versions.add`, `secretmanager.secrets.get`, `secretmanager.secrets.delete` |
| `tactus-api` | `tactusSecretCreator` | `secretmanager.secrets.create` |

All three grants require `resource.name.startsWith("projects/<projectNumber>/secrets/tactus-import-")`. The selected project's verified number must be recorded in `environments.json` and match the lookup for its project ID. Neither number is recorded yet. The API can get metadata only through the writer's get permission. It must never read credential values. The worker must never create or delete credentials.

**Creation remains unverified.** Mocks check the rendered condition only. Before any rollout, obtain operator approval for separate verification of how Google evaluates creation. Prove the API can create a synthetic secret under the prefix and cannot create one outside it. If the new name is unavailable during authorization or the check fails, keep the proposal disconnected and return to the operator. There is no unconditional create fallback.

### Future provisioning and rotation

1. Obtain approval for provider bindings, token handling and IAM. Review both environment roots and locks, mock bindings, source policy and golden IAM lists together. Use inventory `cloudflare.accountId` for the R2 `account_id` and runtime `r2_account_id`. Keep runtime off while preparing buckets and empty containers. Verify bucket names, privacy and lifecycle settings, and require a second empty plan.
2. Confirm the target project and each token's bucket scopes. Transfer the access key ID and secret access key directly to their respective containers via the [secure version procedure](#service-accounts-and-secrets). Keep values out of plans, logs, files and CLI arguments.
3. Verify the [Secret Manager client and writer/reader wiring](../packages/secrets/README.md) before enabling runtime. Test with synthetic data under each approved identity. Verify access to each service's own key pair and denial on the other pair and `db-migrator-url`. Prove API create, add-version and delete with read denied, worker read with create and delete denied, and denial outside the import prefix. Verify the API cannot access imports and neither application token can access the other environment. Remove temporary access and record only outcomes in the rollout PR.
4. For rotation, mint a replacement with identical scopes. Drain affected consumers to avoid mixing `latest` versions. Update both halves together, restart all affected revisions, verify access and then revoke the old token and retire both obsolete versions. On failure keep consumers stopped until a matching pair is restored. Rotate infrastructure tokens separately in their own GitHub Environments and check that Plan stays read-only.

## SES

**D25–26 (#388, #389).** Before sending from staging, prove the operator recipient restriction also covers platform, login, retry and live-org mail. Test rejection even with a permissive organization. Keep preview capture unconditional. Request production access only after demonstrating the [anti-abuse controls](../docs/decisions/2027-01-02-operator-decisions.md#operations-and-environments).


[The SES module](modules/ses) is for offline review only (#155). No root calls it. Its transactional sets explicitly disable sending. No IAM access, topic policy, credentials, account changes or CI deployment are included. Leave the runtime mail gate off.

The inventory pins the shared account and region. Staging uses `mail.staging.jointactus.com`, production uses `mail.jointactus.com`. Each platform gets a transactional set and no tenant. To propose an org for real sending, submit a PR adding its directory UUID and slug to that environment’s `sesOrgs`. Check the pair against the intended org. Each ID names a tenant and a transactional set using the [shared names fixture](modules/ses/tests/names.golden.json). The slug names its identity under the mail domain for strict DKIM alignment. Reserve `bounce` for the platform return path. Review removal or renaming carefully. The offline tests compare planned resource addresses only. Verify actual replacements and deletions against state before approval. Inventory membership alone never authorizes sending or bypasses the application allowlist.

For each identity domain D, plan these unproxied DNS records at TTL 3600. The apex’s strict DMARC policy covers the managed domains.

| Owner | Type | Value |
| --- | --- | --- |
| `<token>._domainkey.D` (three selectors) | CNAME | `<token>.dkim.amazonses.com` |
| `bounce.D` | MX | `10 feedback-smtp.us-east-1.amazonses.com` |
| `bounce.D` | TXT | `"v=spf1 include:amazonses.com -all"` |
| D | MX | `0 .` |
| D | TXT | `"v=spf1 -all"` |

List only operator-controlled personal-project domains outside the managed zone in `sesTestbedDomains`. Keep the domains disjoint across both environments. After authorized rollout the operator publishes `testbed_records` in the corresponding external zones and checks their DMARC policies separately. Never publish mock selectors.

CloudWatch groups events by the [SES configuration set auto-tag](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-add-event-destination-cloudwatch.html), with the set name as the fixed fallback. A separate `origin` tag cannot supply a dynamic default for that dimension. Confirm this interpretation of #155 before activation.

### Before activation

1. Review and authorize a separate one-time AWS bootstrap, GitHub OIDC trust for the current repository and protected environments, read-only Plan and restricted Apply roles, and storage of their non-secret outputs. No long-lived CI key. Review the shared root, account suppression and per-environment send-only IAM policies. Require an account-bound SES publish policy for each SNS topic. Keep topics unsubscribed until #89. Events may contain personal addresses.
2. Review cost, approvals and a second empty plan. Verify Easy DKIM and MAIL FROM success for each identity. Review the sending flag change separately. In the SES sandbox use verified recipients only.
3. Only after authorization, have the operator mint the sender key outside OpenTofu. Deliver both values directly into the environment’s `ses-access-key-id` and `ses-secret-access-key` secret versions, keeping values out of files, output, arguments, logs and state. For rotation, mint a replacement, update both versions together, redeploy and verify consumers, then revoke the old key.
4. Before enabling runtime mail, require an operator check using the operator’s mailbox and a synthetic staging org. Verify platform and org DKIM, SPF, DMARC, tenant and configuration set selection, the minimal SendEmail permissions for raw messages, and rejection of a foreign From domain. Keep addresses and message content out of evidence.

## Deploys

**Approved target (#45, #386).** Use [tag-driven releases](../docs/decisions/2027-01-02-operator-decisions.md#infrastructure-and-releases). Run privileged automation from reviewed main, independently of the selected release commit. Validate tag authority, provenance, scale results, current scan, schema compatibility and staging proof against the exact candidate. Reuse the verified digest for promotion. Run the full pipeline for direct stable tags. Require operator approval for production. Preserve previous stable compatibility.


**Offline proposal for #45.** No application deployment or database bootstrap workflow is enabled. The [release checks](../scripts/deploy-release.ts) read local files and supplied observations only. They cannot verify GitHub approvals, attestations, project ownership or live state themselves. The checked-in inventory blocks both deployment targets. `infra/deploy.sh` is for OpenTofu only.

The [release candidate preflight](../.github/workflows/release-preflight.yml) can run from reviewed main with a full candidate SHA. It checks that GitHub reports the candidate on main’s history, the required CI and CodeQL jobs at that exact revision, and the CLA status. Its isolated scale job checks out the same SHA with a read-only repository token. Select `scan_ci_image` when the CI archive is still retained. This checks the archive and SBOM outside the control checkout and runs the current vulnerability policy. Source and scale preflight can run for older candidates after their CI artifacts expire. The protected release controller still needs to verify tag authority, provenance, compatibility and staging evidence.

### First release

1. Complete the [runtime review](#runtime), verify the bootstrap outputs, account permissions, health endpoint and the environment's `runtime.apiUrl` with the operator. Resolve the first trusted image and initial traffic sequence before activation. Never send application secrets to a placeholder. Provide the verified HTTPS origin as `APPROVED_API_URL` in the matching protected Environment. Keep database URLs in Secret Manager.
2. Require an exact `true` in the repository variable `TACTUS_STAGING_ENABLED` or `TACTUS_PRODUCTION_ENABLED` before entering the corresponding deployment or bootstrap job. Both default off. Limit jobs to reviewed `main`, serialize changes per environment and require operator approval in production. Production deployment also needs successful staging of this exact build. Keep disabled jobs out of environments and away from credentials.
3. Once the operator has provisioned the database and seeded verified-TLS URLs, use the future manual `db-bootstrap` in that environment for initial setup and after role credential rotation. Wait for `tactus-db-bootstrap` and verify posture before retrying a blocked migration. Only the in-environment jobs connect to Neon. A missing database stops deployment. Never create or upgrade one during a release.

### Selecting application releases

A protected tag should trigger a trusted dispatch on reviewed main. Keep the workflow and validation tools on that main revision. Build the candidate in an isolated unprivileged job without credentials, even when it is an older commit. A later merge does not invalidate its ancestry or checks. A change to the workflow checkout requires a fresh run. Never execute candidate actions in a privileged job.

A separate trusted collector must load `RELEASE_EVIDENCE` for each gate. Verify tag protection against edits and deletion, creator authority, the current tag target and ancestry in main. Bind the required checks and scale suite to the exact commit and the current vulnerability scan to the digest. An authorized agent may initiate only a prerelease for staging. Stable tags and production approval belong to the operator. Require fresh production approval of this run, attempt, tag, revision and digest.

For stable releases look up a verified prerelease of the same source first. If one exists, fetch its preserved artifact and verify provenance, SBOM and staging evidence again. Run the build validation gate on that archive without rebuilding. An authoritative empty lookup permits the full direct build. A failed lookup must stop. Both paths pass through attestation, compatibility, migration and staging checks before production. Never take these claims from a dispatch input or an artifact. Activation requires operator-approved tag classification and protection, the independent collector, job isolation and integration with #386. The offline checks cannot establish those facts.

### Schema compatibility before any traffic change

The [offline compatibility gate](../scripts/release-compatibility.ts) runs at both `target` and `promote` for shared staging and production. Direct stable releases take the same path. It refuses missing evidence, including an unknown predecessor. Bootstrap of the first baseline needs separate review before activation. Keep the deployment lock while reading the live journal and throughout migration and promotion.

- Supply `COMPATIBILITY_RECORD` as trusted JSON from the reviewed controller. Bind environment, run, attempt and target source SHA and image digest. Retrieve the preceding stable release and complete support list from protected release history. Verify every listed build's provenance and verify any retirement review against the operator decision for that precise build before including its reference. The gate checks consistency only. Never accept these assertions or the release list from the candidate.
- Supply `OBSERVED_SCHEMA` independently at each gate. Read it inside the environment from a posture-checked database. Use the [migrator with `--journal`](../apps/api/src/bin/migrate.ts) from an independently verified control image under the environment’s migrator identity. Pin the observer to the reviewed control revision. It uses a read-only snapshot and returns separate ordered fingerprint arrays for application and worker migrations. Application entries bind their SQL hash and bundled timestamp. Worker entries bind their migration ID and breaking flag. The deployment controller compares both histories. Require exact agreement with the rehearsal starting schema before migration and its result before traffic moves. Changed history and down migrations fail.
- Rehearse on a disposable copy with synthetic data. Record the exact migrator and successful application probes for the target, preceding stable and each retained release on the resulting schema. The [Postgres test](../packages/test-db/src/migrate.test.ts) uses the import client SQL contract at migration 0109 to prove writes on both sides of an expansion. Actual image probes and trusted history collection remain required in #45. No live release is implied by the fixture.
- Before rollback, use the same environment, run and evidence inputs with `ROLLBACK_SOURCE` and `ROLLBACK_DIGEST` from the chosen verified revision. Require `node scripts/release-compatibility.ts` to exit successfully. Any compatible older image can pass. Rehearse against the unchanged live schema with a null migrator and no retirements. Stop on failure and keep current traffic. This command performs no deployment.

### Validating the release

Run `pnpm exec vitest run scripts/deploy-release.test.ts` with synthetic archives and service observations. The proposed caller runs `node scripts/deploy-release.ts <gate> <app-image-directory>` from a trusted checkout. Use the GitHub job context, `CHECKOUT_SHA` from that checkout, a fresh `MAIN_SHA` from the repository and `IMAGE_DIGEST` from the build job. Stop on any nonzero exit. Never use artifact-supplied metadata for those values.

| Gate | Inputs and handoff |
| --- | --- |
| `build` | After the unprivileged build, Syft and Grype policy gate, retain the compact JSON output independently as `BUILD_RECORD`. It binds the run, attempt, full SHA, manifest digest, archive and SBOM hashes. Upload only the three [build files](../.github/actions/build-image/action.yml) as `app-image`. |
| `attest` | Download this run's artifact and compare it with `BUILD_RECORD`. Attest provenance and SBOM for the checked manifest digest. Pass the record as `ATTEST_RECORD` only on success. |
| `target` | Recheck the artifact and records before WIF. Take `ATTEST_RESULT` from the job result. For production also require `STAGING_RESULT` and the successful staging job's `STAGING_RECORD`. Use the returned environment, project, region, deployer and digest-qualified image. |
| `promote` | Recheck current `main`. Pass `MIGRATE_EXECUTION` and `DEPLOYED_REVISION` from this job's operations and `SMOKE_STARTED_MS` from the runner just before the probe. Supply the [allowlisted observations](../scripts/deploy-release.test.ts) on stdin. Never include raw provider output, environment variables or credentials. |

Copy the archive preserving digests. Verify the exact registry image, update the migration and bootstrap jobs, then wait for `tactus-migrate`. Posture, migration and both coverage checks must succeed. Deploy the API with no traffic, the full SHA as `TACTUS_RELEASE` and the returned tag. Verify that the tag points to the created revision. Probe its exact health URL without redirects, up to five tries five seconds apart. Require HTTP 200, only `{"status":"ok"}` and one lowercase UUIDv7 `X-Request-Id`. The [API](../apps/api/src/app.ts) generates a fresh [timestamped ID](../packages/db/src/uuid.ts) for each request. The check assumes synchronized API and runner clocks. If its timestamp falls outside the interval from probe start through validation, investigate clock skew and repeat the probe. Re-read the service, revision and traffic after the probe. A failed or stale check leaves traffic unchanged.

After validation, move traffic to the checked tag and verify the live revision. Retain the newest three release tags. Update the worker to the same image and release even at zero instances. Preserve API scale-to-zero and the configured worker count. Only then report staging success and forward `BUILD_RECORD` as `STAGING_RECORD`. Compare the digest in both job summaries. The revision identifies the API deployment and the migration execution ID identifies the corresponding database check. Keep provider diagnostics and settings out of the summary.

### Rollback

Pause further releases and check for operations in progress. With operator approval, identify the last healthy revision from this environment's successful run, verify its digest and compatibility with the current schema, and confirm project, region and current traffic. In the authorized deployment job, restore traffic by immutable revision ID using `gcloud run services update-traffic tactus-api --project="$project_id" --region="$region" --to-revisions="$previous=100"`. Verify the live split and health again. A tag may have moved. If there is no compatible revision, stop and agree on recovery with the operator.

Traffic rollback leaves jobs and workers unchanged. Check which versions actually ran. Restore a changed worker to the compatible digest and release through the reviewed process while preserving its instance count. Review the job images before any further execution. **Do not reverse migrations.** Use expand/contract compatibility and ship a reviewed fix or revert through current `main` and staging. Never reuse stale approvals or replay an older artifact as a new build.

## PR previews

**Approved target (#46, #385).** Automatically select eligible user-facing changes and accept other same-repo requests. Coalesce rapid updates and suspend idle previews. Before rollout, enforce authorization outside PR code covering direct origins, API and inbox. Test revocation, closure and expiry for single-PR reviewer links (default 72 hours). Keep pins (#387) isolated and separately renewable under the shared budget.


**Offline proposal (#46).** No root calls [preview](modules/preview). The [mock plans](modules/preview/tests/contract.tftest.hcl) use the staging inventory, a synthetic project number and a synthetic image digest. No preview workflow, database, credential, deployment or public endpoint is enabled. Activation requires a separate operator decision.

The superseded public ingress prototype for `tactus-preview` runs in `tactus-staging-518404/us-east1`. It scales from zero to three instances across revisions, with one CPU, 512 Mi and idle CPU throttling. An independently reviewed placeholder image pinned by digest in the separate `tactus-preview` repository gets all untagged traffic on a named revision. There are no environment variables, mounts, secret references or VPC attachment. A future release process would own the image, client metadata and traffic.

| Principal | Proposed access |
| --- | --- |
| Preview invoker | None. The [external access model](../apps/edge/README.md#preview-access) requires separate review before any grant. The API proposal remains unchanged. |
| `tactus-preview-runtime` | No roles. Assume untrusted code can obtain its own identity token. Check inherited and effective access before rollout. |
| GitHub Environment `preview` | Impersonate only `tactus-preview-deployer` through staging's GitHub Actions pool, subject to the existing repository, owner and `main` checks. |
| `tactus-preview-deployer` | Write only to the preview repository, act as the preview runtime and use the [conditional developer role](modules/preview/iam.tf) in staging. |

The Cloud Run condition uses equality for the single service. The broader service prefix in #46 would also match sibling names. Jobs must start with `tactus-preview-` in the same project and region. **Creation remains unverified.** Confirm how Cloud Run evaluates resource names for job creation and subsequent operations. Stop if it cannot enforce the boundary. There is no unconditional grant or fallback job. Verify the initial placeholder deployment sequence, tagged traffic isolation, service cap and later reconciliation without exposing revision credentials in plans or state. The immutable Docker repository requests deletion after 14 days. Verify actual cleanup of tagged versions and retention of the placeholder before rollout.

Use synthetic data only. A future trusted workflow on `main` would accept successful same-repository PR builds, deploy a tagged revision and reset its own isolated Neon branch on every update. Exclude forks and keep external mail disabled. Review the proposed eight-preview cap against the Neon branch limit and cleanup every six hours before enabling any automation.

## Offline checks

Use Linux, Node from `.nvmrc` and the OpenTofu version in `.opentofu-version`. Run `pnpm infra:check` from the repository root. It requires `tofu` on PATH. It checks recursive formatting, reviewed locks, backend-disabled initialization, validation and plan-only provider mocks. No cloud credentials are required. Registry downloads still need a network unless `INFRA_PROVIDER_MIRROR` points to an absolute path containing verified provider packages. The checker discards ambient cloud environment variables and gives the CLI a temporary home and data directory. Use a network-disabled guest with a verified local mirror for untrusted changes.

Run `pnpm exec vitest run scripts/infra-` for the inventory, source policy, workflow and command tests. The deployment tests use Bash and jq with synthetic metadata and fake curl and OpenTofu executables. They need no cloud access.

The source policy checks each deployment root’s GCS bucket against its project ID in `environments.json` and requires the exact prefix in the layout table. The operator’s first initialization uses these settings directly. Keep `bucket` and `prefix` as the only backend arguments. Review new roots and any change to the state locations alongside the Plan grants and deployment checks.

Use the repository checker for bootstrap mocks. It runs the plans in a temporary copy, substituting the recorded project number into each static root mock when available. The checked-in tests use a synthetic fallback before bootstrap. For import IAM only, the checker supplies a separate temporary inventory with two distinct synthetic numbers and matching mock lookups. Each plan also rejects the other project's number. The source inventory and deployment inputs stay unchanged.

Every root and module with external providers has a lock. For an approved update, follow the seven-day release delay, verify publisher signatures and regenerate each affected lock from the registry, for example

```sh
tofu -chdir=infra/roots/production providers lock \
  -platform=linux_amd64 -platform=darwin_arm64 -platform=windows_amd64
sha256sum infra/roots/production/.terraform.lock.hcl
```

Review the package set, fingerprints, platforms and manifest before updating the corresponding digest in `scripts/infra-check.ts`. The digest covers the complete LF-normalized file because the individual hash lines carry no platform labels. The provider registry verifies signatures during lock generation. A filesystem mirror does not establish publisher identity, so populate it only from separately verified packages.

For a new module pin its provider minor and exact CLI version, include it in the lock review and add mock tests under `tests/`. Every run must use `command = plan`. Review the effective Plan and Apply permissions separately in each project. Extend both golden IAM comparisons and their declaration controls for any new grants. Use only additive IAM members and document the reason in the PR.

## Operator runbook for a future rollout

### Bootstrap and migrate

1. Start with staging. Check the project ID against its number, reconcile any existing state and deployment, and review the proposed APIs and IAM. Use `gcloud auth application-default login` as the project Owner with hardware-key or passkey MFA. Never create a service-account key.
2. Set `dir=infra/roots/bootstrap-staging` and supply the real number as `TF_VAR_project_number` if it has not yet been recorded. Set `TF_VAR_staging_plan_reviewer` to the approved review group or dedicated review account. The principal is recorded in private bootstrap state. Use the existing private backend when the project has already been bootstrapped. In a private clean checkout, use `tofu -chdir="$dir" init -lockfile=readonly` then `tofu -chdir="$dir" apply`. Review the interactive plan. Expect removal of broad staging Plan and Apply grants and of their access to the old state bucket. Stop for unexpected grants, object deletions, replacements or mismatched projects.
3. Back up local state securely. Confirm the bucket and project. For this operator-only copy add a private `backend.tf` to that bootstrap root with the following contents. Supplying a flag alone cannot change the backend type.

```hcl
terraform {
  backend "gcs" {
    prefix = "bootstrap"
  }
}
```

4. Set `bucket` to the verified `state_bucket` output. In the same checkout run `tofu -chdir="$dir" init -migrate-state -lockfile=readonly -backend-config="bucket=$bucket"`. Confirm migration only into the expected empty destination. Compare remote resources and outputs with the backup. Retain the private backend configuration outside Git and restore it before any later operator-only bootstrap work. Never start from fresh local state on an existing project.
5. Record the WIF provider name and the two service account emails in a reviewed inventory PR. Confirm the project number in the provider name and project ID in both emails. Compare the two new bucket outputs to the staging configuration. Reconcile and apply the staging foundation from the operator checkout, using the original `env` state and existing module addresses. Production has its own review and approval.

### Initialize deployment state exactly once

The [pinned GCS backend](https://github.com/opentofu/opentofu/blob/v1.13.13/internal/backend/remote-state/gcs/backend_state.go) locks and initializes an empty state when it first requests a state manager for a missing object. Plan deliberately lacks that write permission.

For each deployment root in the table, the operator must first verify the bucket, prefix and all object generations. Proceed only for a documented initial rollout into a new, unused prefix. Preserve existing state. Unexpected missing state, any unexplained generation, lock or access failure requires investigation before continuing.

For the first CI rehearsal select `infra/roots/staging-ci`. Initialize the operator-managed `infra/roots/staging` and future production roots separately only when their documented state is new. In the intended private checkout ensure the default workspace, no local state and no backend overrides. As the operator run `tofu -chdir="$dir" init -lockfile=readonly` for the selected deployment directory and `tofu -chdir="$dir" state list` to request the state manager without applying resources. Confirm creation of the expected empty `default.tfstate` and release of its lock. Verify the object again before enabling CI. Subsequent CI plans must first confirm the existing state object, stop on absence and keep locking enabled. Never initialize through Plan, recreate unexpected missing state or use a deployment apply for initialization.

### Review effective permissions

Inspect effective staging access, including inherited roles, group membership, custom permissions and bucket policies. Compare it to the [bootstrap golden plan](modules/gcp-bootstrap/tests/contract.tftest.hcl). Verify each identity through an operator-approved non-destructive check against synthetic objects.

| Principal | Staging CI state bucket | Staging saved-plan bucket |
| --- | --- | --- |
| Plan | List metadata in the dedicated CI bucket. Get `ci/default.tfstate`. Get, create and delete `ci/default.tflock`. | Create and read staging plan, report and receipt objects. |
| Apply | List metadata in the dedicated CI bucket. Get, create and delete the default state and its lock for backend writes. | Read staging plan, report and receipt objects. |
| Reviewer | No state access. | Read staging reports and receipts. |

Check that both automation identities lack project roles, inherited administration, bootstrap and foundation bucket access, and access to other environments, secrets and R2. Confirm Plan cannot replace or delete a saved object and Apply cannot create, replace, delete or list them. Confirm the reviewer cannot read encrypted plans or list the bucket. The IAM conditions identify staging objects and allowed suffixes. The workflow binds each operation to the exact run, attempt and generation. [GCS listing is bucket-wide](https://docs.cloud.google.com/storage/docs/access-control/iam#conditions), so only the separate CI state bucket grants it.

### Saved-plan access checks (#44)

The staging proposal places the IAM grants and buckets in the operator’s bootstrap root. The CI root manages one built-in state marker for the first apply and no-change follow-up. Before enabling it, confirm the live WIF claims, effective permissions and reviewer access.

The [offline comparison](../scripts/infra-plan-scope.ts) checks independently observed operations against the inventory, run and approval evidence. The [code fixtures](../scripts/infra-inventory.test.ts) exercise wrong roots, foreign projects, stale receipts and forbidden operations. Verify actual effective IAM independently from the job’s recorded operations.

Production still needs a separate solution for its broad Apply access and shared Plan identity for the production and Cloudflare roots. Keep `INFRA_PRODUCTION_ENABLED` unset until that work has operator approval. R2 provisioning for either environment still goes through production approval.

### GitHub Environments and future delivery

Restrict the environments below to `main`. WIF checks the numeric repository and owner IDs, branch, environment, event and workflow path. A job without an environment must fail token exchange. Never use the Cloudflare Global API Key.

| Environment | Access and secrets |
| --- | --- |
| infra-plan-staging | Staging Plan account. |
| infra-plan-production | Production Plan account. `CLOUDFLARE_API_TOKEN` for zone, DNS and settings read. |
| infra-staging | Narrow staging Apply. |
| infra-staging-review | Operator approval for the first apply and any uncertain staging plan. Require reviewers and restrict to `main`. The job has no cloud credentials. |
| infra-production | Production Apply with operator approval. `CLOUDFLARE_API_TOKEN` for zone read and DNS, settings and DNSSEC edit. |
| staging | Application deployment. The separate Workers token is for scripts and routes. |
| production | Application deployment after approval, with a separate Workers token. |
| preview | Reserved for previews. No additional secrets here. |

Scope both infrastructure zone tokens to `jointactus.com` only (#151). Review [R2 token handling](#r2-and-import-credentials) separately before any activation.

### PR previews (inactive)

The [API preview mail page](../apps/api/README.md#preview-mail-inactive) is available only to a separately configured disposable preview. No workflow here provisions the preview table or enables the transport. Any future activation needs a dedicated synthetic database and preview-only setup after migration. The API rechecks evaluation status, synthetic slugs and restricted storage on startup, sends and reads. The API’s mail page exposes synthetic login codes to anyone who can reach it. Before activation, enforce the [external preview access checks](../apps/edge/README.md#preview-access) on every request, including the inbox and direct origins. Keep this workflow separate from staging and production.

### Proposed deployment workflow (inactive)

`infra/infra-apply.yml` is a template outside GitHub's workflows directory. The tests check the proposed jobs and action pins and reject activation until reviewed. No repository setting, credential or IAM grant is created by this template. Never plan or apply bootstrap in CI.

After activation, pushes to `main` affecting `infra/**` and manual runs from `main` enter one concurrency group. Every job requires the [first attempt](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context). Before inventory validation, before each WIF exchange and again between production and Cloudflare applies, the workflow compares both the checkout and the triggering SHA with [GitHub's current main ref](https://docs.github.com/en/rest/git/refs#get-a-reference) using read-only repository access. A stale queued push, a newer commit during approval or a failed lookup stops the run. These checks cannot prevent a concurrent merge after a check or undo an operation already in progress.

Pushes and the default manual dispatch select staging only. The inventory job verifies the staging inputs and emits a matrix with one entry before any job requests WIF credentials. An explicit `all` dispatch also requires `INFRA_PRODUCTION_ENABLED=true` and the complete inventory. Each Plan and Apply checks [GCS object metadata](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/get) for the exact live default state before initializing the same bucket and prefix. Stop on missing, empty, inaccessible or mismatched state. Investigate with the operator. Never work around this by widening Plan access or disabling locks. The metadata check precedes OpenTofu's own locking and cannot prevent an operator changing state concurrently. Keep manual state maintenance separate from workflow runs.

### Private saved plans and operator review

Inspect from reviewed main with an authenticated reviewer identity. In Cloud Storage, use the private bucket and the receipt object named `ROOT-MAIN_SHA-RUN_ID-1.receipt`. Record its generation. The receipt names the report generation and the exact plan generation. Open that report generation in the authenticated console, then check the same report and its checksum with the CLI.

```sh
bash infra/inspect-plan.sh ROOT MAIN_SHA RUN_ID RECEIPT_GENERATION
```

The CLI uses the active Google Cloud identity and refuses an expired, mismatched or changed receipt or report. Compare its reported generations with the browser view before approving the bound workflow run. The review identity needs access to the receipt and report only.

Under [D01–02 and D18](../docs/decisions/2027-01-02-operator-decisions.md), the inactive workflow exchanges generation numbers and a report checksum through job outputs. It never uploads saved plans or reports to GitHub. Store the encrypted plan and its redacted report in the private `<projectId>-tfplans` bucket managed by the staging bootstrap. The bucket expires objects after one day. The script independently refuses receipts aged 24 hours or more.

Before activation, require public access prevention and uniform access. Scope the plan identity to create and read its own environment's objects without overwrite or deletion. The apply identity needs read access only. Restrict reviewer access to private reports and receipts. Enforce immutable objects throughout the review window and deny other writers. Deny other environments and bootstrap access. Test these denials and verify effective permissions independently from state. Require lifecycle cleanup after one day. The script independently refuses receipts aged 24 hours or more. Keep distinct random 32-byte hex encryption keys for staging and production. Store matching copies only in the corresponding plan and apply environments. Rotate between runs. Verify private storage, access, costs and retention with the operator before enabling.

1. Locate the run on current main. Derive the object stem `<root>-<commit>-<run>-<attempt>` from that run. Plan uses [create-only GCS writes](https://cloud.google.com/storage/docs/request-preconditions) for both objects, then reads both back by generation and compares their bytes. A separate create-only receipt, also read back and checked, records the stem, plan generation, report generation, report SHA-256 and creation time. The same receipt and its generation go to Apply through protected job outputs. The report names the plan, generation, creation time, encrypted file hash, risk and actions. Values, instance keys, credentials and diagnostics stay out of both views.
2. In an authenticated browser open `https://storage.cloud.google.com/<projectId>-tfplans/<stem>.receipt` using the [private browser endpoint](https://cloud.google.com/storage/docs/request-endpoints). Require the expected stem and the plan job's write-once receipt. Use its report generation to select the corresponding version of `<stem>.txt` in the private bucket's object history. For CLI inspection, use `gcloud storage cat "gs://<projectId>-tfplans/<stem>.txt#<report-generation>"` from an authorized private terminal. Compare the report SHA-256 against the receipt and verify the plan generation and stem in the report before approval. Never share signed URLs. Stop for private inspection under separately approved access if the report cannot establish the effects of a change.
3. Only a zero exit status from the pinned `tofu plan -detailed-exitcode` and the expected built-in marker with no changes, drift or output changes can skip operator review. Any other result, including the first marker creation, goes to `infra-staging-review`. Keep privileged infrastructure changes in the operator-managed roots. Staging apply retains its own identity. Production and Cloudflare always wait for staging and production approval. Keep R2 provisioning under production approval even for staging buckets. This template has no R2 credentials.
4. Apply fetches the current objects conditionally on the saved generations. It checks the report checksum and regenerates the report from the downloaded encrypted plan before applying that same file with locking. Lock waits are limited to five minutes. Missing, stale, changed, partially applied or ambiguous plans require investigation and a **new workflow dispatch from current `main`** with fresh review. Never regenerate under an existing approval.

**Activation is a separate operator-reviewed change.** For staging, confirm the effective permissions, the private CI state and the protected review environment. Keep production disabled during the first rehearsal. Verify independent review of workflow and infrastructure changes and make `infra` a required check (#74). After approval, move the template to `.github/workflows/infra-apply.yml` in a reviewed PR and update the inactive-path test to check the live path while retaining all job assertions. Keep the repository variable `INFRA_ENABLED` unset until the operator authorizes rollout. Only then set it to `true` and dispatch `staging` from reviewed `main`. Record the reviewed marker apply and a second no-change run before enabling any application deployment. If either fails, stop further dispatches and investigate. Disabling the variable does not stop already running jobs.

### DNS and mail

Inventory the existing zone and records first. Require import of `module.zone.cloudflare_zone.this` using the reviewed zone ID. Stop if the plan would create, replace or delete the zone, or conflict with existing DNS records. Reconcile existing resources by reviewed imports where needed.

Strict origin TLS, HTTPS redirects and rewrites, TLS 1.2 minimum and TLS 1.3 cover the zone. #25's HSTS `includeSubDomains` commits all subdomains to HTTPS. Confirm DNSSEC delegation at the registrar, the `ad` flag with a validating resolver and all three CAA issuers. Verify the apex null MX, SPF denial and strict DMARC rejection. SES uses separate sending subdomains and requires no apex change. #155 owns any changes to the apex mail records. After approval and rollout, require a second plan with no changes.
