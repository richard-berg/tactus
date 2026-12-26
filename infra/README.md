# Tactus infrastructure proposal (#43)

This is an offline draft. No resources have been bootstrapped or imported. CI, policy scripts, provider locks, environment configuration and live changes require separate review. **Never `tofu apply` from a laptop except bootstrap.**

Start locally. Under #123, staging and production use Neon Postgres when hosting is needed. Keep total development costs across both environments within **$10/month**. Get operator approval before a paid upgrade or provider change. These roots provision no database. Keep Cloud SQL resources, SQL Admin API and Cloud SQL grants out of every root. Never pass a Neon owner URL, management token, password or other secret through OpenTofu variables, outputs, state or saved plans.

## Layout and state

OpenTofu is pinned to 1.13.13 in `.opentofu-version` and in each configuration. Google 8.9.x manages bootstrap, Cloudflare 5.28.x manages the zone and the runtime shells reserve Random 3.9.x alongside Google. Each project owns one private `<project_id>-tfstate` bucket in `us-east1`. Uniform bucket-level access and enforced public access prevention protect versioned state. Noncurrent versions expire after 90 days.

| Root under `infra/roots/` | Contents | GCS bucket owner | Prefix |
| --- | --- | --- | --- |
| `bootstrap-staging` | `modules/gcp-bootstrap` | staging | `bootstrap` after migration |
| `bootstrap-production` | `modules/gcp-bootstrap` | production | `bootstrap` after migration |
| `staging` | Empty runtime shell | staging | `env` |
| `production` | Empty runtime shell | production | `env` |
| `cloudflare` | Existing zone import and `modules/cloudflare-zone` | production | `cloudflare` |

### External inputs

Supply non-secret inputs to each invocation through `TF_VAR_<name>`. There is no checked-in environment file. Keep each project's inputs isolated and verify the project ID and number belong together before any operation. Backend variables must be available **before init**. Use the same values through plan and apply.

| Input | Source and use |
| --- | --- |
| `project_id` | Existing GCP project ID from #76 for the selected bootstrap or runtime root. The bootstrap root fixes `environment` to its own staging or production name. |
| `project_number` | Corresponding decimal project number for bootstrap and WIF principal sets. |
| `repository_id`, `owner_id` | Immutable numeric strings for the approved GitHub repository and owner. Both bootstrap roots require them. |
| `production_project_id` | Production project ID for the Cloudflare backend, even when planning. |
| `account_id`, `zone_id` | Cloudflare account and existing `jointactus.com` zone IDs, each 32 lowercase hex characters. The root uses `zone_id` for import. |

For example, a future operator can map externally supplied values into a single bootstrap session. No value here is a default.

```sh
export TF_VAR_project_id="${GCP_PROJECT_ID:?required}"
export TF_VAR_project_number="${GCP_PROJECT_NUMBER:?required}"
export TF_VAR_repository_id="${GITHUB_REPOSITORY_ID:?required}"
export TF_VAR_owner_id="${GITHUB_REPOSITORY_OWNER_ID:?required}"
```

## Checks and provider locks

Run these checks from the repository root in Linux. They need no provider credentials.

```sh
node_modules/.bin/tofu fmt -recursive infra
node_modules/.bin/tofu fmt -check -recursive infra
pnpm verify
```

Formatting checks HCL syntax. The repository checks do not validate provider schemas or execute these mock tests.

**Future connected lock generation requires separate authorization.** In a clean review workspace with the pinned CLI on PATH, select releases at least seven days old and verify publisher signatures and provenance. Set `dir` to each of the five root directories and then each of the two module directories, for example `dir=infra/modules/gcp-bootstrap`. With the backend disabled, initialize the local module tree and obtain provider checksums from the trusted registry.

```sh
tofu -chdir="$dir" init -backend=false
tofu -chdir="$dir" providers lock \
  -platform=linux_amd64 -platform=darwin_arm64 -platform=windows_amd64
```

Review the resolved versions and coverage for all three platforms. Record the generated `.terraform.lock.hcl` files in a separately authorized change. Do not guess hashes or accept a newly selected patch inside the seven-day delay. Keep `.terraform/`, state, backups and saved plans out of Git.

**Provider-dependent checks are outstanding.** Once reviewed locks and a matching offline provider mirror are available, run the following in a clean workspace for each directory. Supply externally approved non-live test inputs matching the formats above. The Google module tests need `project_id`, `project_number`, `repository_id` and `owner_id`. They set the environment themselves. The Cloudflare module tests need `account_id`. Run from the full tree so source checks can read the corresponding roots.

```sh
tofu -chdir="$dir" init -backend=false -lockfile=readonly
tofu -chdir="$dir" validate
```

Then run both plan-only suites. Each uses a mock provider, which still requires the real provider schema.

```sh
tofu -chdir=infra/modules/gcp-bootstrap test
tofu -chdir=infra/modules/cloudflare-zone test
```

Check Google lifecycle and WIF fields, exact IAM grants, Cloudflare settings, DNSSEC, structured CAA data, null MX and quoted TXT handling against the locked providers. The import address and `prevent_destroy` checks inspect source because a module mock cannot prove a real import or destruction refusal. Verify the live zone separately before approval.

## Future operator runbook

These steps require a separate go-ahead. Wait for the distinct projects and cost controls (#76), main-only GitHub Environments and reviewers (#98), scoped tokens (#151), reviewed locks, passing checks and approved automation. Confirm the Service Usage API is available for initial API enablement. Verify the effective predefined roles and inherited permissions exclude Cloud SQL. The golden list checks grant names and targets. Google can change the permissions behind those roles independently. Stop for operator review on any mismatch.

### One-time bootstrap

1. Start with staging. Use a private working copy, verify the external inputs, ensure there is no prior state and authenticate as project Owner with hardware-key MFA using `gcloud auth application-default login`. Never create a service-account key. Set `dir=infra/roots/bootstrap-staging`.
2. The bootstrap roots deliberately start without a backend block. Only for a new project, run `tofu -chdir="$dir" init -lockfile=readonly`, then `tofu -chdir="$dir" apply`. Check the interactive plan before confirming. It should enable only the six bootstrap APIs and create the protected bucket, GitHub WIF pool and provider, two service accounts and reviewed additive IAM grants. Stop on unexpected grants, replacements or deletions.
3. Verify the `state_bucket` output against the chosen project. Back up local state securely. Before migration, supply the following partial backend declaration in an operator-only `backend.tf` in that private root. A backend configuration flag alone cannot switch a local root to GCS.

   ```hcl
   terraform {
     backend "gcs" {
       prefix = "bootstrap"
     }
   }
   ```

4. In the same working copy run `tofu -chdir="$dir" init -migrate-state -lockfile=readonly -backend-config="bucket=${TF_VAR_project_id}-tfstate"`. Verify the destination and confirm copying only to the correct empty prefix. Check remote state contents and outputs against the local inventory before retiring local copies. Preserve the backend declaration externally for future operator sessions.
5. Record `wif_provider`, `tofu_service_account` and `tofu_plan_service_account` in the approved external configuration for that project. Verify the provider name contains its project number and the service account emails belong to it. Repeat in isolation for `bootstrap-production` with production inputs and approval.

Later bootstrap changes remain operator-only. Restore the partial backend declaration **before** initialization and select the existing bucket with the same backend configuration. Verify remote state before proceeding. Never rerun a local first apply on an existing project. CI must never plan or apply bootstrap.

### Approval boundaries and proposed delivery flow

GitHub Actions exchanges OIDC tokens through `github-actions/github`. The condition checks repository ID, owner ID and `refs/heads/main`. Mapping requires the environment claim, maps the subject and records the workflow reference. Each service account trusts only its designated environment. Use WIF with short-lived credentials. Never use a GCP key or Cloudflare Global API Key.

| GitHub Environment | Intended access and secrets |
| --- | --- |
| `infra-plan` | Both projects' `tactus-tofu-plan` via WIF. Read-only `CLOUDFLARE_API_TOKEN` limited to this zone's metadata, settings, DNS and DNSSEC. |
| `infra-staging` | Staging `tactus-tofu` via WIF. No zone token or required reviewer. |
| `infra-production` | Operator approval required. Production `tactus-tofu` via WIF and `CLOUDFLARE_API_TOKEN` with the required read and edit permissions for this zone's settings, DNS and DNSSEC. |
| `staging` | Application deployment only. No secrets assigned here by this proposal. |
| `production` | Application deployment with operator approval. No secrets assigned here by this proposal. |
| `preview` | Reserved for previews. No secrets assigned here by this proposal. |

Scope both zone tokens to `jointactus.com` only. Neither may manage tokens or access personal zones. #47 will introduce separate `CLOUDFLARE_R2_TOKEN` scopes for read in `infra-plan` and administration in the two infrastructure apply environments. No R2 or Workers token is needed here.

Restrict all six environments to `main`. Keep untrusted PR checks free of secrets and OIDC. After operator-reviewed merge, serialize infrastructure runs without cancellation. Grant OIDC only to environment-bound jobs. Plan the three non-bootstrap roots in `infra-plan` with a five-minute lock timeout. Protect saved plans and review the summary. Apply the saved staging plan first. Require operator approval before applying the reviewed production and Cloudflare plans. The apply identity can escalate privileges through IAM. The plan identity can read logs, artifacts and secret metadata. Its bucket-scoped object access supports locking and also permits state changes. Protect both identities and restrict artifact access.

### Zone and mail review

Inventory the existing zone and records before approval. Require an import of `module.zone.cloudflare_zone.this` by the supplied ID. Stop if the plan would create, replace or delete the zone, or if any records conflict. Reconcile existing managed settings and records by reviewed import where needed. The proposal enables strict origin TLS, HTTPS redirects and rewrites, TLS 1.2 minimum, TLS 1.3 and DNSSEC. #25 owns HSTS in SPA `_headers`. `includeSubDomains` commits every subdomain to HTTPS.

| Owner | Proposed DNS answers |
| --- | --- |
| `jointactus.com` | CAA `0 issue` for each of `pki.goog`, `letsencrypt.org` and `ssl.com` |
| `jointactus.com` | Null `MX 0 .` and TXT `v=spf1 -all` |
| `_dmarc.jointactus.com` | TXT `v=DMARC1; p=reject; adkim=s; aspf=s` |

#155 owns any change to the apex records and future SES DNS. A sending subdomain such as `mail.jointactus.com` needs its own SPF, DKIM and MAIL FROM records with strict alignment. After an approved rollout, verify parent DS publication, the `ad` flag via `dig +dnssec jointactus.com` against a validating resolver, and all CAA, MX and TXT answers. Require a second plan with no changes.

## Adding a module

Declare only required providers and constrain their minor versions. Add a plan-only `mock_provider` contract in `tests/contract.tftest.hcl` with an assertion for each acceptance criterion. Review plan viewer and apply admin permissions separately. Prefer narrow additive `_member` grants. Update the independent golden list of member, role and target triples for each approved IAM change. Bootstrap remains operator-owned. Refresh reviewed locks and rerun all checks before requesting rollout.
