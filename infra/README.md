# Tactus infrastructure

The [bootstrap](https://github.com/tactus-project/tactus/issues/43) and [environment](https://github.com/tactus-project/tactus/issues/44) configurations support offline review only. No deployment workflow is enabled here. The operator still needs to supply the GCP project numbers, Cloudflare identifiers and bootstrap outputs, verify effective IAM, and authorize rollout. Never `tofu apply` from a laptop except bootstrap.

## Layout and non-secret inventory

Reusable components live in `modules/`. Each directory in `roots/` is an independent configuration with its own lockfile. Only the default workspace is supported.

| Root | Project | State prefix | Who applies |
| --- | --- | --- | --- |
| bootstrap-staging | tactus-staging-518404 | bootstrap | Operator |
| bootstrap-production | tactus-518404 | bootstrap | Operator |
| staging | tactus-staging-518404 | env | CI after bootstrap |
| production | tactus-518404 | env | CI after bootstrap and approval |
| cloudflare | tactus-518404 | cloudflare | Production CI after approval |

Each project uses a private `<projectId>-tfstate` GCS bucket in `us-east1` with versioning and a 90-day noncurrent lifecycle. `environments.json` contains the repository name, immutable numeric repository and owner IDs, zone name, project IDs from #76 and region. Keep IDs as strings. Before enabling deployment, the operator must add `cloudflare.accountId`, `cloudflare.zoneId`, and each project's `projectNumber`, `wifProvider`, `tofuServiceAccount` and `tofuPlanServiceAccount`. The mock numbers in tests must never be used as inventory. No personal email, credential, Neon owner URL or management token belongs in configuration, state or plans.

The Zod contract in `scripts/infra-inventory.ts` checks this file in the root test suite. The deployment check, `node scripts/infra-inventory.ts`, also rejects incomplete inventory. The current pre-bootstrap inventory deliberately fails that check. Record each project number as a positive decimal string before or alongside all three bootstrap outputs. The provider name must identify that project's `github-actions` pool and `github` provider. The Plan and Apply emails must match their respective service accounts in that project. Record the two Cloudflare IDs together. New inventory keys require a schema change. These offline comparisons cannot confirm live ownership or effective permissions.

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

Every grant must appear in the [golden list](modules/gcp-env/tests/iam.tftest.hcl) and its declaration must appear in the [source check](modules/gcp-bootstrap/tests/contract.tftest.hcl). Keep both environments covered. The negative control adds an API project-wide accessor to the comparison only. The two bootstrap accounts retain #43's project roles for Secret Manager administration (Apply) and metadata viewing (Plan). All runtime access is per secret. The policy fixture for #47 reserves the exact worker import prefix without granting access.

After authorized rollout, link the successful staging and production deployment runs and a second no-change plan in the PR. Review effective IAM for basic roles and verify `gcloud iam service-accounts keys list --managed-by=user --iam-account="$email" --project="$project_id"` is empty for each Tactus identity. Use an operator-approved temporary manual job on `main` to confirm staging can impersonate only its own deployer, production impersonation returns `PERMISSION_DENIED`, and a job without an environment cannot exchange its token. Keep tokens and credentials out of the record.

## Offline checks

Use Linux, Node from `.nvmrc` and the OpenTofu version in `.opentofu-version`. Run `pnpm infra:check` from the repository root. It requires `tofu` on PATH. It checks recursive formatting, reviewed locks, backend-disabled initialization, validation and plan-only provider mocks. No cloud credentials are required. Registry downloads still need a network unless `INFRA_PROVIDER_MIRROR` points to an absolute path containing verified provider packages. The checker discards ambient cloud environment variables and gives the CLI a temporary home and data directory. Use a network-disabled guest with a verified local mirror for untrusted changes.

Run `pnpm exec vitest run scripts/infra-` for the inventory, source policy, workflow and command tests. The deployment tests use Bash and jq with synthetic metadata and fake curl and OpenTofu executables. They need no cloud access.

Use the repository checker for bootstrap mocks. It runs the plans in a temporary copy, substituting the recorded project number into each static root mock when available. The checked-in tests use a synthetic fallback before bootstrap. The source inventory and deployment inputs stay unchanged.

Every root and module has a lock. For an approved update, follow the seven-day release delay, verify publisher signatures and regenerate each affected lock from the registry, for example

```sh
tofu -chdir=infra/roots/production providers lock \
  -platform=linux_amd64 -platform=darwin_arm64 -platform=windows_amd64
sha256sum infra/roots/production/.terraform.lock.hcl
```

Review the package set, fingerprints, platforms and manifest before updating the corresponding digest in `scripts/infra-check.ts`. The digest covers the complete LF-normalized file because the individual hash lines carry no platform labels. The provider registry verifies signatures during lock generation. A filesystem mirror does not establish publisher identity, so populate it only from separately verified packages.

For a new module pin its provider minor and exact CLI version, include it in the lock review and add mock tests under `tests/`. Every run must use `command = plan`. Review Plan viewer roles separately from Apply admin roles. Extend both golden IAM comparisons and their declaration controls for any new grants. Use only additive IAM members and document the reason in the PR.

## Operator runbook for a future rollout

### Bootstrap and migrate

1. Start with staging. Check the project ID against its number, verify no existing state or deployment and review the proposed APIs and IAM. Use `gcloud auth application-default login` as the project Owner with hardware-key or passkey MFA. Never create a service-account key.
2. Set `dir=infra/roots/bootstrap-staging` and supply the real number as `TF_VAR_project_number` if it has not yet been recorded. In a private clean checkout, use `tofu -chdir="$dir" init -lockfile=readonly` then `tofu -chdir="$dir" apply`. Review the interactive plan. Stop for unexpected grants, deletions, replacements or mismatched projects.
3. Back up local state securely. Confirm the bucket and project. For this operator-only copy add a private `backend.tf` to that bootstrap root with the following contents. Supplying a flag alone cannot change the backend type.

```hcl
terraform {
  backend "gcs" {
    prefix = "bootstrap"
  }
}
```

4. Set `bucket` to the verified `state_bucket` output. In the same checkout run `tofu -chdir="$dir" init -migrate-state -lockfile=readonly -backend-config="bucket=$bucket"`. Confirm migration only into the expected empty destination. Compare remote resources and outputs with the backup. Retain the private backend configuration outside Git and restore it before any later operator-only bootstrap work. Never start from fresh local state on an existing project.
5. Record the WIF provider name and the two service account emails in a reviewed inventory PR. Confirm the project number in the provider name and project ID in both emails. Repeat in a separate working directory for production after approval.

### Initialize deployment state exactly once

The [pinned GCS backend](https://github.com/opentofu/opentofu/blob/v1.13.13/internal/backend/remote-state/gcs/backend_state.go) locks and initializes an empty state when it first requests a state manager for a missing object. Plan deliberately lacks that write permission.

For each deployment root in the table, the operator must first verify the bucket, prefix and all object generations. Proceed only for a documented initial rollout into a new, unused prefix. Preserve existing state. Unexpected missing state, any unexplained generation, lock or access failure requires investigation before continuing.

Set `dir` afresh for each deployment root, in turn `infra/roots/staging`, `infra/roots/production` and `infra/roots/cloudflare`. In the intended private checkout ensure the default workspace, no local state and no backend overrides. As the operator run `tofu -chdir="$dir" init -lockfile=readonly` for the selected deployment directory and `tofu -chdir="$dir" state list` to request the state manager without applying resources. Confirm creation of the expected empty `default.tfstate` and release of its lock. Verify the object again before enabling CI. Subsequent CI plans must first confirm the existing state object, stop on absence and keep locking enabled. Never initialize through Plan, recreate unexpected missing state or use a deployment apply for initialization.

### Review effective permissions

Before enabling CI, inspect effective access for both projects, including inherited roles, group membership, custom permissions and bucket policies, without destructive probes. Compare it with both sets of golden tests.

- Plan may read `env/default.tfstate`, plus `cloudflare/default.tfstate` only in production.
- Only the corresponding `default.tflock` objects permit get, create and delete. No other workspace, lookalike path or bootstrap object permits access to its contents. State writes, deletion and restoration are forbidden.
- A separate list permission supports workspace discovery. [GCS listing is bucket-wide](https://docs.cloud.google.com/storage/docs/access-control/iam#conditions) and can expose names, generations, sizes and other metadata, including bootstrap metadata.
- Apply is a different identity with broad IAM powers. Never add those permissions to Plan. Gate production changes on operator approval.

### GitHub Environments and future delivery

All six environments are restricted to `main`. WIF checks numeric repository and owner IDs and the branch, then maps the subject, environment and workflow reference. A job without an environment must fail token exchange. Never use the Cloudflare Global API Key.

| Environment | Access and secrets |
| --- | --- |
| infra-plan | Both Plan accounts. `CLOUDFLARE_API_TOKEN` for zone, DNS and settings read. |
| infra-staging | Staging Apply. No zone token. |
| infra-production | Production Apply with operator approval. `CLOUDFLARE_API_TOKEN` for zone read and DNS, settings and DNSSEC edit. |
| staging | Application deployment. The separate Workers token is for scripts and routes. |
| production | Application deployment after approval, with a separate Workers token. |
| preview | Reserved for previews. No additional secrets here. |

Scope both infrastructure zone tokens to `jointactus.com` only (#151). #47 adds an account-scoped `CLOUDFLARE_R2_TOKEN` with read in Plan and administration in the two Apply environments. Keep the Workers and R2 capabilities separate.

### Proposed deployment workflow (inactive)

`infra/infra-apply.yml` is a template outside GitHub's workflows directory. The tests check the proposed jobs and action pins and reject activation until reviewed. No repository setting, credential or IAM grant is created by this template. Never plan or apply bootstrap in CI.

After activation, pushes to `main` affecting `infra/**` and manual runs from `main` enter one concurrency group. Every job requires the [first attempt](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context). Before inventory validation, before each WIF exchange and again between production and Cloudflare applies, the workflow compares both the checkout and the triggering SHA with [GitHub's current main ref](https://docs.github.com/en/rest/git/refs#get-a-reference) using read-only repository access. A stale queued push, a newer commit during approval or a failed lookup stops the run. These checks cannot prevent a concurrent merge after a check or undo an operation already in progress.

An unprivileged job validates the entire inventory before any environment-bound job requests WIF credentials. The three Plan jobs use their respective Plan accounts. Each Plan and Apply checks [GCS object metadata](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/get) for the exact live default state before initializing the same bucket and prefix. Stop on missing, empty, inaccessible or mismatched state. Investigate with the operator. Never work around this by widening Plan access or disabling locks. The metadata check precedes OpenTofu's own locking and cannot prevent an operator changing state concurrently. Keep manual state maintenance separate from workflow runs.

Staging applies its saved plan after all three plans succeed. The production job waits for staging and operator approval, then applies production followed by Cloudflare. Lock waits are limited to five minutes. A failed, expired, partially applied or stale run requires investigation and a **new workflow dispatch from current `main`** with fresh plans and review. Re-running all jobs or individual jobs of an existing run is blocked. Never substitute a new plan after approval.

**Operator decision required before activation.** [GitHub artifacts are available to readers](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), and [saved plans can include unredacted data](https://opentofu.org/docs/cli/commands/plan/). Review the following proposal before allowing any upload.

- Use [OpenTofu plan encryption](https://opentofu.org/docs/language/state/encryption/) with two distinct random 32-byte keys encoded as 64 lowercase hex characters. If approved, store `STAGING_PLAN_KEY` only in `infra-plan` and `infra-staging`, and `PRODUCTION_PLAN_KEY` only in `infra-plan` and `infra-production`. Rotate matching copies together between runs. The keys never enter inventory or HCL files. State encryption stays unchanged.
- Bind each encrypted plan to its root, commit, run and attempt. Upload only that encrypted file for one day. Public readers can retain ciphertext indefinitely. Never put credentials, owner URLs, tokens or member data into inputs, plans or state.
- Publish a text summary of resource types, imports and actions only. Keep raw plan values, resource instance keys and provider diagnostics out of logs and summaries. The operator must decide whether to accept that summary and how to inspect exact changes privately before approval. Do not proceed without sufficient review.

**Activation is a separate operator-reviewed change.** Confirm effective permissions, existing deployment state, project and zone IDs, token scopes, key handling and the six environment protections above. Verify independent review of workflow and infrastructure changes and make `infra` a required check (#74). After approval, move the template to `.github/workflows/infra-apply.yml` in a reviewed PR and update the inactive-path test to check the live path while retaining all job assertions. Keep the repository variable `INFRA_ENABLED` unset until the operator authorizes rollout. Only then set it to `true` and dispatch from reviewed `main`. Link the initial deployment and the second no-change run in the PR. If either fails, stop further dispatches and investigate. Disabling the variable does not stop already running jobs.

### DNS and mail

Inventory the existing zone and records first. Require import of `module.zone.cloudflare_zone.this` using the reviewed zone ID. Stop if the plan would create, replace or delete the zone, or conflict with existing DNS records. Reconcile existing resources by reviewed imports where needed.

Strict origin TLS, HTTPS redirects and rewrites, TLS 1.2 minimum and TLS 1.3 cover the zone. #25's HSTS `includeSubDomains` commits all subdomains to HTTPS. Confirm DNSSEC delegation at the registrar, the `ad` flag with a validating resolver and all three CAA issuers. Verify the apex null MX, SPF denial and strict DMARC rejection. #155 owns changes to these records and the separate SES sending subdomain. After approval and rollout, require a second plan with no changes.
