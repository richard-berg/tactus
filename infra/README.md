# Tactus infrastructure proposal (#43)

This offline draft describes five OpenTofu roots and two modules. No resources have been created or imported. Provider locks, external configuration, policy checks, CI and live rollout need separate approval. **Never `tofu apply` from a laptop except bootstrap.**

Start locally. The 2026-12-24 hosting decision (#123) selects Neon Postgres for staging and production when hosting is needed. Keep total development costs across both environments within **$10/month**. Review paid upgrades or a provider change with the operator first. These roots provision no database. Exclude Cloud SQL resources, SQL Admin API enablement and Cloud SQL permissions. Keep Neon owner URLs, management tokens, passwords and other secrets out of OpenTofu inputs, outputs, state and plan artifacts.

## Layout and state

`.opentofu-version` and every configuration pin OpenTofu 1.13.13. Google 8.9.x manages bootstrap, Cloudflare 5.28.x manages the zone and the two empty runtime roots reserve Random 3.9.x alongside Google.

| Root under `infra/roots/` | Contents | Project owning state | GCS prefix |
| --- | --- | --- | --- |
| `bootstrap-staging` | `modules/gcp-bootstrap` | staging | `bootstrap` after migration |
| `bootstrap-production` | `modules/gcp-bootstrap` | production | `bootstrap` after migration |
| `staging` | Empty runtime shell | staging | `env` |
| `production` | Empty runtime shell | production | `env` |
| `cloudflare` | Existing zone import and `modules/cloudflare-zone` | production | `cloudflare` |

Each project owns one private `<project_id>-tfstate` bucket in `us-east1`. The bucket enforces uniform bucket-level access and public access prevention. Versioning retains superseded state for 90 days. Both the bucket and the existing Cloudflare zone have `prevent_destroy`.

### External inputs

Supply non-secret inputs through `TF_VAR_<name>`. There is no environment file. Isolate the two projects' inputs and verify each ID and project number belong together. Set backend inputs **before init** and keep them unchanged through plan and apply.

| Input | Source and use |
| --- | --- |
| `project_id` | Existing GCP project ID from #76 for the chosen bootstrap or runtime root. Each bootstrap root fixes `environment` to its own staging or production name. |
| `project_number` | Corresponding decimal project number for bootstrap and WIF principal sets. |
| `repository_id`, `owner_id` | Immutable numeric strings for the approved GitHub repository and owner. Both bootstrap roots need them. |
| `production_project_id` | Production GCP project ID for the Cloudflare backend, including during planning. |
| `account_id`, `zone_id` | Cloudflare account and existing `jointactus.com` zone IDs, each 32 lowercase hexadecimal characters. The root imports by `zone_id`. |

For example, in an isolated bootstrap session map the externally supplied values without defaults.

```sh
export TF_VAR_project_id="${GCP_PROJECT_ID:?required}"
export TF_VAR_project_number="${GCP_PROJECT_NUMBER:?required}"
export TF_VAR_repository_id="${GITHUB_REPOSITORY_ID:?required}"
export TF_VAR_owner_id="${GITHUB_REPOSITORY_OWNER_ID:?required}"
```

## Offline checks

Run from the repository root in Linux with the pinned CLI. These steps need no providers or cloud credentials.

```sh
node_modules/.bin/tofu fmt -recursive infra
node_modules/.bin/tofu fmt -check -recursive infra
pnpm verify
```

Formatting checks HCL syntax. Repository verification does not execute the module contracts. Each module has a plan-only `tests/contract.tftest.hcl` with a mock provider.

- Google tests check the six APIs, state bucket and GitHub trust. Each environment independently compares all project, bucket and impersonation grants against explicit member, role and target triples. Sorted lists retain duplicates. An extra project grant must fail each comparison.
- Source checks cover native and JSON configuration files in each module and root. In-memory controls add IAM and SQL declarations to a sibling file. These conservative text checks can also flag comments. They cannot establish the effective permissions of Google-managed roles.
- Cloudflare tests check the settings, DNSSEC and DNS records. The mock plan cannot expose the root import or lifecycle declaration. Source checks strip comments and test an inactive example for each protection. Review the actual import and destruction safeguards separately.

### Obtain provider locks after authorization

Use a clean, connected review workspace with the pinned CLI on `PATH`. Verify publisher signatures and provenance and select releases at least seven days old. For each of the five root directories and both standalone test modules, set `dir` to its path, for example `dir=infra/modules/gcp-bootstrap`. Initialize with the backend disabled and obtain checksums from the trusted registry.

```sh
tofu -chdir="$dir" init -backend=false
tofu -chdir="$dir" providers lock \
  -platform=linux_amd64 -platform=darwin_arm64 -platform=windows_amd64
```

Review resolved versions, release ages and coverage for all three platforms before including generated `.terraform.lock.hcl` files in a separate change. Stop if selection pulled a release inside the seven-day delay. Never guess hashes. Keep `.terraform/`, local state, backups and saved plans out of Git.

### Outstanding provider checks

With reviewed locks and a matching offline provider mirror, run these checks for each directory in a clean full checkout. Supply approved non-live inputs externally. The Google tests use `project_id`, `project_number`, `repository_id` and `owner_id` and select each environment themselves. The Cloudflare tests use `account_id`. Mock providers still require the real provider schemas.

```sh
tofu -chdir="$dir" init -backend=false -lockfile=readonly
tofu -chdir="$dir" validate
```

Then run both suites without credentials.

```sh
tofu -chdir=infra/modules/gcp-bootstrap test
tofu -chdir=infra/modules/cloudflare-zone test
```

Confirm plan-time values, Google storage lifecycle and WIF fields, IAM triples, Cloudflare setting types, DNSSEC status, structured CAA data, null MX and quoted TXT handling with the locked versions. Confirm backend configuration and import behavior during the separately approved operator review.

## Operator runbook for a future rollout

Wait for distinct projects and cost controls (#76), main-only GitHub Environments and reviewers (#98), scoped tokens (#151), reviewed locks, green checks and approved automation. Confirm Service Usage is available to enable the bootstrap APIs. Review inherited access and effective predefined-role permissions for both identities in both projects, including exclusion of Cloud SQL. Google can change predefined permissions independently of this code. Stop on a mismatch.

### One-time bootstrap

1. Start with staging. In a private working copy verify the external inputs, confirm no prior state exists and set `dir=infra/roots/bootstrap-staging`. Authenticate as project Owner with hardware-key MFA using `gcloud auth application-default login`. Never create a service-account key.
2. The bootstrap roots deliberately start with local state. For a new project only, run `tofu -chdir="$dir" init -lockfile=readonly` followed by `tofu -chdir="$dir" apply`. Review the interactive plan before confirmation. Expect only the six APIs, protected bucket, GitHub WIF pool and provider, two service accounts and reviewed additive IAM grants. Stop on unexpected grants, replacements or deletions.
3. Verify `state_bucket` against the chosen project. Securely back up local state. Supply this partial backend declaration in a private operator-only `backend.tf` in that bootstrap root before migration. A backend configuration flag alone cannot switch the backend type.

   ```hcl
   terraform {
     backend "gcs" {
       prefix = "bootstrap"
     }
   }
   ```

4. In the same working copy run `tofu -chdir="$dir" init -migrate-state -lockfile=readonly -backend-config="bucket=${TF_VAR_project_id}-tfstate"`. Verify the destination and copy only to the correct empty prefix. Compare remote inventory and outputs with local state before retiring local copies. Preserve the backend declaration outside the repository.
5. Record `wif_provider`, `tofu_service_account` and `tofu_plan_service_account` in approved external configuration. Verify the full provider name includes the correct project number and the emails belong to that project. Repeat in isolation for `bootstrap-production` with production inputs and approval.

Later bootstrap changes remain operator-only. Restore the partial backend declaration **before** initialization and select the existing bucket with the same backend configuration. Verify remote state before proceeding. Never repeat local first-time bootstrap on an existing project. CI must never plan or apply either bootstrap root.

### Approval boundaries and proposed delivery

GitHub Actions exchanges OIDC tokens through `github-actions/github`. The condition checks numeric repository and owner IDs and `refs/heads/main`. Mapping requires an environment claim, maps the subject and records the workflow reference. A missing environment must fail exchange. Each service account trusts only its designated environment. Use short-lived WIF credentials and never use a GCP key or the Cloudflare Global API Key.

| GitHub Environment | Intended access and secrets |
| --- | --- |
| `infra-plan` | Both projects' `tactus-tofu-plan` via WIF. Read-only `CLOUDFLARE_API_TOKEN` for this zone's metadata, settings, DNS and DNSSEC. |
| `infra-staging` | Staging `tactus-tofu` via WIF. No zone token or required reviewer. |
| `infra-production` | Operator approval required. Production `tactus-tofu` via WIF and `CLOUDFLARE_API_TOKEN` with zone read and required edit access for settings, DNS and DNSSEC. |
| `staging` | Application deployment only. This proposal assigns no secrets. |
| `production` | Application deployment with operator approval. This proposal assigns no secrets. |
| `preview` | Reserved for previews. This proposal assigns no secrets. |

Store the #151 tokens as environment secrets scoped to `jointactus.com` only. Neither token may mint tokens or access personal zones. #47 will introduce separate `CLOUDFLARE_R2_TOKEN` scopes for read in `infra-plan` and administration in the two infrastructure apply environments. This proposal needs no R2 or Workers token.

Restrict all six environments to `main`. Keep untrusted PR checks free of secrets and OIDC. After operator-reviewed merge, serialize infrastructure runs without cancellation and grant OIDC only to environment-bound jobs. Plan the three non-bootstrap roots in `infra-plan` with a five-minute lock timeout. Protect saved plans, review the summary and apply the saved staging plan first. Require operator approval before applying the reviewed production and Cloudflare plans.

The apply identity can escalate privileges through IAM. The plan identity can read logs, artifacts and secret metadata. Its bucket-wide `storage.objectUser` access supports locking and permits changing state across all prefixes. Protect both identities and restrict artifact access.

### Zone and mail review

Inventory the existing zone and records before approval. Require an import of `module.zone.cloudflare_zone.this` by the supplied ID. Stop if the plan would create, replace or delete the zone or if records conflict. Reconcile existing settings and records by reviewed import where needed.

The proposal enables strict origin TLS, HTTPS redirects and rewrites, TLS 1.2 minimum, TLS 1.3 and DNSSEC. #25 owns HSTS in SPA `_headers`. `includeSubDomains` commits every subdomain to HTTPS.

| Owner | Proposed DNS answers |
| --- | --- |
| `jointactus.com` | CAA `0 issue` for each of `pki.goog`, `letsencrypt.org` and `ssl.com` |
| `jointactus.com` | Null `MX 0 .` and TXT `v=spf1 -all` |
| `_dmarc.jointactus.com` | TXT `v=DMARC1; p=reject; adkim=s; aspf=s` |

#155 owns changes to the apex records and future SES DNS. A sending subdomain such as `mail.jointactus.com` needs its own SPF, DKIM and MAIL FROM records with strict alignment. After approval and rollout, verify parent DS publication, the `ad` flag with `dig +dnssec jointactus.com` against a validating resolver, and all CAA, MX and TXT answers. Require a second plan with no changes.

## Adding a module

Declare only required providers and pin their minor versions. Add plan-only `mock_provider` tests with one assertion per acceptance criterion. Review viewer access for plan and admin access for apply separately. Prefer narrow additive `_member` grants. Extend both independent golden IAM lists and the source inventory for each approved grant. Bootstrap remains operator-owned. Refresh reviewed locks and rerun all checks before requesting rollout.
