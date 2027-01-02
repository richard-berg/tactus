mock_provider "google" {
  mock_resource "google_iam_workload_identity_pool" {
    defaults = {
      name = "projects/123456789012/locations/global/workloadIdentityPools/github-actions"
    }
  }
}

# The mock project number is not a live inventory value.
variables {
  project_number = "123456789012"
  project_id     = "tactus-518404"
  repository     = "tactus-project/tactus"
  repository_id  = "1413816771"
  owner_id       = "374112408"
  environment    = "production"
}

run "bootstrap_only_enables_the_six_required_apis" {
  command = plan

  assert {
    condition = sort([for api in google_project_service.bootstrap : api.service]) == sort([
      "iam.googleapis.com",
      "iamcredentials.googleapis.com",
      "sts.googleapis.com",
      "cloudresourcemanager.googleapis.com",
      "serviceusage.googleapis.com",
      "storage.googleapis.com",
      ]) && alltrue([
      for api in google_project_service.bootstrap : api.project == var.project_id && !api.disable_on_destroy
    ])
    error_message = "Enable only the bootstrap APIs in the target project and preserve them on teardown."
  }
}

run "state_is_private_versioned_and_expires_only_archived_objects_after_90_days" {
  command = plan

  assert {
    condition = (
      google_storage_bucket.state.project == var.project_id &&
      google_storage_bucket.state.name == "${var.project_id}-tfstate" &&
      lower(google_storage_bucket.state.location) == "us-east1" &&
      google_storage_bucket.state.uniform_bucket_level_access &&
      google_storage_bucket.state.public_access_prevention == "enforced" &&
      !google_storage_bucket.state.force_destroy &&
      one(google_storage_bucket.state.versioning).enabled &&
      one(one(google_storage_bucket.state.lifecycle_rule).action).type == "Delete" &&
      one(one(google_storage_bucket.state.lifecycle_rule).condition).with_state == "ARCHIVED" &&
      one(one(google_storage_bucket.state.lifecycle_rule).condition).days_since_noncurrent_time == 90
    )
    error_message = "The private state bucket must retain current objects and expire noncurrent versions after 90 days."
  }
}

run "github_trust_requires_repository_owner_and_main" {
  command = plan

  assert {
    condition = (
      google_iam_workload_identity_pool.github.project == var.project_id &&
      google_iam_workload_identity_pool.github.workload_identity_pool_id == "github-actions" &&
      google_iam_workload_identity_pool_provider.github.project == var.project_id &&
      google_iam_workload_identity_pool_provider.github.workload_identity_pool_id == "github-actions" &&
      google_iam_workload_identity_pool_provider.github.workload_identity_pool_provider_id == "github" &&
      one(google_iam_workload_identity_pool_provider.github.oidc).issuer_uri == "https://token.actions.githubusercontent.com" &&
      google_iam_workload_identity_pool_provider.github.attribute_condition == join(" && ", [
        "assertion.repository_id == '${var.repository_id}'",
        "assertion.repository_owner_id == '${var.owner_id}'",
        "assertion.ref == 'refs/heads/main'",
        "has(assertion.environment)",
        "(((assertion.environment == 'infra-plan-production' || assertion.environment == 'infra-production') && assertion.workflow_ref == 'tactus-project/tactus/.github/workflows/infra-apply.yml@refs/heads/main' && assertion.event_name in ['push', 'workflow_dispatch']) || (assertion.environment == 'production' && assertion.workflow_ref == 'tactus-project/tactus/.github/workflows/deploy.yml@refs/heads/main' && assertion.event_name == 'workflow_dispatch'))",
      ])
    )
    error_message = "Trust only GitHub Actions on main in the expected repository under the expected owner."
  }
}

run "github_claims_include_the_environment" {
  command = plan

  assert {
    condition = google_iam_workload_identity_pool_provider.github.attribute_mapping == tomap({
      "google.subject"         = "assertion.sub"
      "attribute.environment"  = "assertion.environment"
      "attribute.workflow_ref" = "assertion.workflow_ref"
    })
    error_message = "Map the subject, required environment and workflow reference exactly."
  }
}

run "golden_iam_matches_every_member_role_and_target" {
  command = plan

  variables {
    environment = "production"
  }

  assert {
    condition = (
      length(google_storage_bucket.staging_ci) == 0 &&
      length(google_storage_bucket_iam_member.staging_ci) == 0 &&
      var.project_id == jsondecode(file("${path.module}/../../environments.json")).production.projectId &&
      var.repository_id == jsondecode(file("${path.module}/../../environments.json")).github.repositoryId &&
      var.owner_id == jsondecode(file("${path.module}/../../environments.json")).github.ownerId &&
      alltrue([for grant in google_project_iam_member.plan : length(grant.condition) == 0]) &&
      alltrue([for grant in google_project_iam_member.apply : length(grant.condition) == 0]) &&
      alltrue([for grant in google_service_account_iam_member.github : length(grant.condition) == 0]) &&
      sort(keys(google_project_iam_custom_role.plan)) == sort(["tactusStateList", "tactusStateRead", "tactusStateLock"]) &&
      alltrue([for name, role in google_project_iam_custom_role.plan : role.project == var.project_id && role.role_id == name]) &&
      sort(tolist(google_project_iam_custom_role.plan["tactusStateList"].permissions)) == sort(["storage.objects.list"]) &&
      sort(tolist(google_project_iam_custom_role.plan["tactusStateRead"].permissions)) == sort(["storage.objects.get"]) &&
      sort(tolist(google_project_iam_custom_role.plan["tactusStateLock"].permissions)) == sort(["storage.objects.get", "storage.objects.create", "storage.objects.delete"]) &&
      length(google_storage_bucket_iam_member.plan["tactusStateList"].condition) == 0 &&
      one(google_storage_bucket_iam_member.plan["tactusStateRead"].condition).expression == "resource.name == 'projects/_/buckets/${var.project_id}-tfstate/objects/env/default.tfstate' || resource.name == 'projects/_/buckets/${var.project_id}-tfstate/objects/cloudflare/default.tfstate'" &&
      one(google_storage_bucket_iam_member.plan["tactusStateLock"].condition).expression == "resource.name == 'projects/_/buckets/${var.project_id}-tfstate/objects/env/default.tflock' || resource.name == 'projects/_/buckets/${var.project_id}-tfstate/objects/cloudflare/default.tflock'" &&
      alltrue([for key, grant in google_storage_bucket_iam_member.plan : grant.role == "projects/${var.project_id}/roles/${key}"])
    )
    error_message = "Restrict production Plan to metadata listing, exact default deployment state reads, and their matching locks."
  }

  assert {
    condition     = length(google_service_account.tofu) == 2
    error_message = "Keep separate production plan and apply identities."
  }

  # Sorted lists preserve duplicate grants. The second case must reject an extra project grant.
  assert {
    condition = alltrue([
      for extra in [
        [],
        ["serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com roles/storage.admin projects/${var.project_id}"],
        ] : (sort(concat(
          [for grant in google_project_iam_member.apply : "${grant.member} ${grant.role} projects/${grant.project}"],
          [for grant in google_project_iam_member.plan : "${grant.member} ${grant.role} projects/${grant.project}"],
          [for grant in google_service_account_iam_member.github : "${grant.member} ${grant.role} ${grant.service_account_id}"],
          [for grant in google_storage_bucket_iam_member.plan : "${grant.member} ${grant.role} buckets/${grant.bucket}"],
          extra,
          )) == sort(concat(
          [for role in [
            "roles/serviceusage.serviceUsageAdmin",
            "roles/iam.serviceAccountAdmin",
            "roles/iam.serviceAccountUser",
            "roles/resourcemanager.projectIamAdmin",
            "roles/iam.roleAdmin",
            "roles/iam.workloadIdentityPoolAdmin",
            "roles/storage.admin",
            "roles/logging.configWriter",
            "roles/monitoring.alertPolicyEditor",
            "roles/monitoring.notificationChannelEditor",
            "roles/run.admin",
            "roles/secretmanager.admin",
            "roles/artifactregistry.admin",
            "roles/workflows.admin",
            "roles/cloudscheduler.admin",
          ] : "serviceAccount:tactus-tofu@${var.project_id}.iam.gserviceaccount.com ${role} projects/${var.project_id}"],
          [for role in [
            "roles/browser",
            "roles/iam.securityReviewer",
            "roles/serviceusage.serviceUsageViewer",
            "roles/iam.workloadIdentityPoolViewer",
            "roles/logging.viewer",
            "roles/monitoring.viewer",
            "roles/run.viewer",
            "roles/secretmanager.viewer",
            "roles/artifactregistry.reader",
            "roles/workflows.viewer",
            "roles/cloudscheduler.viewer",
          ] : "serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com ${role} projects/${var.project_id}"],
          [
            "serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com projects/${var.project_id}/roles/tactusStateRead buckets/${var.project_id}-tfstate",
            "serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com projects/${var.project_id}/roles/tactusStateList buckets/${var.project_id}-tfstate",
            "serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com projects/${var.project_id}/roles/tactusStateLock buckets/${var.project_id}-tfstate",
            "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-production roles/iam.workloadIdentityUser projects/${var.project_id}/serviceAccounts/tactus-tofu@${var.project_id}.iam.gserviceaccount.com",
            "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-plan-${var.environment} roles/iam.workloadIdentityUser projects/${var.project_id}/serviceAccounts/tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com",
          ],
      ))) == (length(extra) == 0)
    ])
    error_message = "The production project, state bucket and impersonation grants must equal the reviewed IAM list."
  }
}

run "staging_grants_are_limited_to_isolated_state_and_immutable_plans" {
  command = plan

  variables {
    project_id            = "tactus-staging-518404"
    environment           = "staging"
    staging_plan_reviewer = "group:staging-review@example.invalid"
  }

  assert {
    condition = (
      length(google_project_iam_member.plan) == 0 &&
      length(google_project_iam_member.apply) == 0 &&
      length(google_storage_bucket_iam_member.plan) == 0 &&
      sort(keys(google_service_account_iam_member.github)) == sort(["tactus-tofu", "tactus-tofu-plan"]) &&
      sort(keys(google_storage_bucket.staging_ci)) == sort(["plans", "state"]) &&
      alltrue([for key, bucket in google_storage_bucket.staging_ci :
        bucket.name == "${var.project_id}${key == "state" ? "-tfstate-ci" : "-tfplans"}" &&
        bucket.project == var.project_id &&
        lower(bucket.location) == "us-east1" &&
        bucket.uniform_bucket_level_access &&
        bucket.public_access_prevention == "enforced" &&
        !bucket.force_destroy &&
        one(bucket.versioning).enabled == (key == "state") &&
        one(one(bucket.lifecycle_rule).action).type == "Delete"
      ]) &&
      one(one(google_storage_bucket.staging_ci["state"].lifecycle_rule).condition).days_since_noncurrent_time == 90 &&
      one(one(google_storage_bucket.staging_ci["state"].lifecycle_rule).condition).with_state == "ARCHIVED" &&
      one(one(google_storage_bucket.staging_ci["plans"].lifecycle_rule).condition).age == 1 &&
      one(google_storage_bucket.staging_ci["plans"].soft_delete_policy).retention_duration_seconds == 0
    )
    error_message = "Staging automation has no project-wide roles and its buckets are private, separate and bounded."
  }

  assert {
    condition = alltrue([
      length(google_project_iam_custom_role.plan) == 4,
      sort(tolist(google_project_iam_custom_role.plan["tactusStateList"].permissions)) == sort(["storage.objects.list"]),
      sort(tolist(google_project_iam_custom_role.plan["tactusStateRead"].permissions)) == sort(["storage.objects.get"]),
      sort(tolist(google_project_iam_custom_role.plan["tactusStateLock"].permissions)) == sort(["storage.objects.create", "storage.objects.delete", "storage.objects.get"]),
      sort(tolist(google_project_iam_custom_role.plan["tactusSavedPlanCreate"].permissions)) == sort(["storage.objects.create"]),
    ])
    error_message = "Use only explicit list, get, state-write and plan-create operations."
  }

  assert {
    condition = (
      sort(keys(output.staging_ci_access)) == sort(["plan_list", "plan_state", "plan_lock", "apply_list", "apply_state", "plan_save", "plan_read", "apply_read", "review_read"]) &&
      alltrue([for key, grant in output.staging_ci_access :
        grant.principal == (
          key == "review_read" ? "group:staging-review@example.invalid" :
          startswith(key, "plan_") ? "serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com" :
          "serviceAccount:tactus-tofu@${var.project_id}.iam.gserviceaccount.com"
        ) && grant.bucket == "${var.project_id}${contains(["plan_save", "plan_read", "apply_read", "review_read"], key) ? "-tfplans" : "-tfstate-ci"}"
      ]) &&
      output.staging_ci_access.plan_list.condition == null &&
      output.staging_ci_access.apply_list.condition == null &&
      sort(tolist(output.staging_ci_access.plan_list.permissions)) == sort(["storage.objects.list"]) &&
      sort(tolist(output.staging_ci_access.apply_list.permissions)) == sort(["storage.objects.list"]) &&
      output.staging_ci_access.plan_state.condition == "resource.name == 'projects/_/buckets/${var.project_id}-tfstate-ci/objects/ci/default.tfstate'" &&
      sort(tolist(output.staging_ci_access.plan_state.permissions)) == sort(["storage.objects.get"]) &&
      output.staging_ci_access.plan_lock.condition == "resource.name == 'projects/_/buckets/${var.project_id}-tfstate-ci/objects/ci/default.tflock'" &&
      output.staging_ci_access.apply_state.condition == "resource.name == 'projects/_/buckets/${var.project_id}-tfstate-ci/objects/ci/default.tfstate' || resource.name == 'projects/_/buckets/${var.project_id}-tfstate-ci/objects/ci/default.tflock'" &&
      sort(tolist(output.staging_ci_access.apply_state.permissions)) == sort(["storage.objects.create", "storage.objects.delete", "storage.objects.get"]) &&
      sort(tolist(output.staging_ci_access.plan_lock.permissions)) == sort(["storage.objects.create", "storage.objects.delete", "storage.objects.get"]) &&
      output.staging_ci_access.plan_save.condition == "resource.name.startsWith('projects/_/buckets/${var.project_id}-tfplans/objects/staging-') && ((resource.name.endsWith('.txt') || resource.name.endsWith('.receipt')) || resource.name.endsWith('.tfplan'))" &&
      sort(tolist(output.staging_ci_access.plan_save.permissions)) == sort(["storage.objects.create"]) &&
      alltrue([for key in ["plan_read", "apply_read"] :
        output.staging_ci_access[key].condition == output.staging_ci_access.plan_save.condition &&
        sort(tolist(output.staging_ci_access[key].permissions)) == sort(["storage.objects.get"])
      ]) &&
      output.staging_ci_access.review_read.condition == "resource.name.startsWith('projects/_/buckets/${var.project_id}-tfplans/objects/staging-') && (resource.name.endsWith('.txt') || resource.name.endsWith('.receipt'))" &&
      sort(tolist(output.staging_ci_access.review_read.permissions)) == sort(["storage.objects.get"])
    )
    error_message = "Only Plan can create saved objects, and a reviewer can read only staging reports and receipts."
  }
}

run "staging_refuses_a_missing_or_unscoped_reviewer" {
  command = plan

  variables {
    project_id            = "tactus-staging-518404"
    environment           = "staging"
    staging_plan_reviewer = "allAuthenticatedUsers"
  }

  expect_failures = [var.staging_plan_reviewer]
}

run "staging_only_accepts_infra_staging_and_infra_plan" {
  command = plan

  variables {
    project_id            = "tactus-staging-518404"
    environment           = "staging"
    staging_plan_reviewer = "group:staging-review@example.invalid"
  }

  assert {
    condition = (
      length(google_service_account_iam_member.github) == 2 &&
      google_service_account_iam_member.github["tactus-tofu"].service_account_id == "projects/${var.project_id}/serviceAccounts/tactus-tofu@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.github["tactus-tofu"].role == "roles/iam.workloadIdentityUser" &&
      google_service_account_iam_member.github["tactus-tofu"].member == "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-staging" &&
      google_service_account_iam_member.github["tactus-tofu-plan"].service_account_id == "projects/${var.project_id}/serviceAccounts/tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.github["tactus-tofu-plan"].role == "roles/iam.workloadIdentityUser" &&
      google_service_account_iam_member.github["tactus-tofu-plan"].member == "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-plan-${var.environment}"
    )
    error_message = "Staging must isolate apply from plan and reject production impersonation."
  }
}

run "only_reviewed_iam_and_api_resources_are_declared" {
  command = plan

  # A plan assertion on known resource addresses would miss a new resource.
  # Check native and JSON files in every root and module. Ignore dotted references.
  # Inject each negative control into a sibling in memory to test discovery too.
  assert {
    condition = length(google_project_service.bootstrap) == 6 && alltrue([
      for addition in [
        "",
        "resource \"google_cloud_run_v2_service_iam_member\" \"unreviewed\" { role = \"roles/run.invoker\" }",
        "resource \"google_project_iam_member\" \"unreviewed\" { role = \"roles/storage.admin\" }",
        "resource \"google_project_iam_audit_config\" \"unreviewed\" { service = \"allServices\" }",
        "resource \"google_project_iam_custom_role\" \"unreviewed\" { permissions = [\"secretmanager.versions.access\"] }",
        "resource \"google_project_service\" \"unreviewed\" { service = \"sqladmin.googleapis.com\" }",
        ] : (sort(flatten([
          for name in fileset("${path.module}/../..", "{modules,roots}/*/*.{tf,tofu,tf.json,tofu.json}") : [
            for match in regexall(
              "\\b(google_[a-z0-9_]+_iam_(?:member|binding|policy|audit_config)|google_project_iam_custom_role|google_service_account_key|google_project_services?)\\b(?:[^.]|$)",
              join("\n", [file("${path.module}/../../${name}"), name == "modules/gcp-bootstrap/outputs.tf" ? addition : ""])
            ) : "${name} ${match[0]}"
          ]
          ])) == sort([
          "modules/alerts/audit.tf google_project_iam_audit_config",
          "modules/gcp-bootstrap/main.tf google_project_service",
          "modules/gcp-bootstrap/main.tf google_project_iam_custom_role",
          "modules/gcp-bootstrap/main.tf google_project_iam_member",
          "modules/gcp-bootstrap/main.tf google_project_iam_member",
          "modules/gcp-bootstrap/main.tf google_service_account_iam_member",
          "modules/gcp-bootstrap/main.tf google_storage_bucket_iam_member",
          "modules/gcp-bootstrap/staging-ci.tf google_storage_bucket_iam_member",
          "modules/gcp-runtime/iam.tf google_cloud_run_v2_service_iam_member",
          "modules/gcp-runtime/iam.tf google_cloud_run_v2_service_iam_member",
          "modules/gcp-runtime/iam.tf google_cloud_run_v2_worker_pool_iam_member",
          "modules/gcp-runtime/iam.tf google_cloud_run_v2_job_iam_member",
          "modules/preview/iam.tf google_service_account_iam_member",
          "modules/preview/iam.tf google_service_account_iam_member",
          "modules/preview/iam.tf google_artifact_registry_repository_iam_member",
          "modules/preview/iam.tf google_project_iam_member",
          "modules/gcp-env/main.tf google_project_service",
          "modules/gcp-env/main.tf google_secret_manager_secret_iam_member",
          "modules/gcp-env/main.tf google_artifact_registry_repository_iam_member",
          "modules/gcp-env/main.tf google_service_account_iam_member",
          "modules/gcp-env/main.tf google_service_account_iam_member",
          "modules/import-iam/iam.tf google_project_iam_custom_role",
          "modules/import-iam/iam.tf google_project_iam_member",
      ])) == (addition == "")
    ])
    error_message = "Keep the single reviewed audit config, every grant in both golden comparisons and every API in the corresponding allowlist."
  }
}

run "bootstrap_and_runtime_roots_exclude_cloud_sql" {
  command = plan

  assert {
    condition = (
      alltrue([for grant in concat(values(google_project_iam_member.apply), values(google_project_iam_member.plan)) : !startswith(grant.role, "roles/cloudsql.")]) &&
      alltrue([
        for addition in [
          "",
          "resource \"google_project_service\" \"unreviewed\" { service = \"sqladmin.googleapis.com\" }",
          "resource \"google_sql_database_instance\" \"unreviewed\" {}",
          "resource \"google_project_iam_member\" \"unreviewed\" { role = \"roles/cloudsql.admin\" }",
          ] : alltrue([
            for name in fileset("${path.module}/../..", "{modules,roots}/*/*.{tf,tofu,tf.json,tofu.json}") :
            length(regexall(
              "(?i)google_sql_|sqladmin[.]googleapis[.]com|roles/cloudsql[.]",
              join("\n", [file("${path.module}/../../${name}"), name == "modules/gcp-bootstrap/outputs.tf" ? addition : ""])
            )) == 0
        ]) == (addition == "")
      ])
    )
    error_message = "Keep Cloud SQL resources, API enablement and grants out of every root and module."
  }
}
