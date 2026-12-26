mock_provider "google" {}

# Supply the four non-secret ID inputs externally. Exercise both trust boundaries.
variables {
  environment = "production"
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
      google_iam_workload_identity_pool_provider.github.attribute_condition == "assertion.repository_id == \"${var.repository_id}\" && assertion.repository_owner_id == \"${var.owner_id}\" && assertion.ref == \"refs/heads/main\""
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

  # Sort lists to catch duplicates as well as missing and unexpected grants.
  assert {
    condition = sort(concat(
      [for grant in google_project_iam_member.apply : "${grant.member} ${grant.role} projects/${grant.project}"],
      [for grant in google_project_iam_member.plan : "${grant.member} ${grant.role} projects/${grant.project}"],
      [for grant in google_service_account_iam_member.github : "${grant.member} ${grant.role} ${grant.service_account_id}"],
      ["${google_storage_bucket_iam_member.plan.member} ${google_storage_bucket_iam_member.plan.role} buckets/${google_storage_bucket_iam_member.plan.bucket}"],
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
        "serviceAccount:tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com roles/storage.objectUser buckets/${var.project_id}-tfstate",
        "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-production roles/iam.workloadIdentityUser projects/${var.project_id}/serviceAccounts/tactus-tofu@${var.project_id}.iam.gserviceaccount.com",
        "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-plan roles/iam.workloadIdentityUser projects/${var.project_id}/serviceAccounts/tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com",
      ],
    ))
    error_message = "Project, state bucket and impersonation grants must equal the reviewed IAM list."
  }

  assert {
    condition = (
      length(google_service_account.tofu) == 2 &&
      length(regexall("resource[[:space:]]+\"google_[^\"]+_iam_(member|binding|policy)\"", file("${path.module}/main.tf"))) == 4
    )
    error_message = "Include every IAM resource in the golden comparison and keep separate plan and apply identities."
  }
}

run "staging_only_accepts_infra_staging_and_infra_plan" {
  command = plan

  variables {
    environment = "staging"
  }

  assert {
    condition = (
      length(google_service_account_iam_member.github) == 2 &&
      google_service_account_iam_member.github["tactus-tofu"].service_account_id == "projects/${var.project_id}/serviceAccounts/tactus-tofu@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.github["tactus-tofu"].role == "roles/iam.workloadIdentityUser" &&
      google_service_account_iam_member.github["tactus-tofu"].member == "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-staging" &&
      google_service_account_iam_member.github["tactus-tofu-plan"].service_account_id == "projects/${var.project_id}/serviceAccounts/tactus-tofu-plan@${var.project_id}.iam.gserviceaccount.com" &&
      google_service_account_iam_member.github["tactus-tofu-plan"].role == "roles/iam.workloadIdentityUser" &&
      google_service_account_iam_member.github["tactus-tofu-plan"].member == "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-plan"
    )
    error_message = "Staging must isolate apply from plan and reject production impersonation."
  }
}

run "bootstrap_and_runtime_roots_exclude_cloud_sql" {
  command = plan

  assert {
    condition = (
      alltrue([for grant in concat(values(google_project_iam_member.apply), values(google_project_iam_member.plan)) : !startswith(grant.role, "roles/cloudsql.")]) &&
      alltrue([for source in [
        "main.tf",
        "../../roots/bootstrap-staging/main.tf",
        "../../roots/bootstrap-production/main.tf",
        "../../roots/staging/main.tf",
        "../../roots/production/main.tf",
      ] : length(regexall("(?i)google_sql_|sqladmin[.]googleapis[.]com|roles/cloudsql[.]", file("${path.module}/${source}"))) == 0])
    )
    error_message = "Keep Cloud SQL resources, API enablement and grants out of bootstrap and both environments."
  }
}
