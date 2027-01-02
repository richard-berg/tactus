terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

resource "google_project_service" "bootstrap" {
  for_each = toset([
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "serviceusage.googleapis.com",
    "storage.googleapis.com",
  ])

  project            = var.project_id
  service            = each.key
  disable_on_destroy = false
}

resource "google_storage_bucket" "state" {
  depends_on = [google_project_service.bootstrap]

  project                     = var.project_id
  name                        = "${var.project_id}-tfstate"
  location                    = "us-east1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  versioning {
    enabled = true
  }

  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      with_state                 = "ARCHIVED"
      days_since_noncurrent_time = 90
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_iam_workload_identity_pool" "github" {
  depends_on = [google_project_service.bootstrap]

  project                   = var.project_id
  workload_identity_pool_id = "github-actions"

  lifecycle {
    postcondition {
      condition     = self.name == "projects/${var.project_number}/locations/global/workloadIdentityPools/github-actions"
      error_message = "The WIF pool must belong to the supplied project number."
    }
  }
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }

  attribute_condition = join(" && ", [
    "assertion.repository_id == '${var.repository_id}'",
    "assertion.repository_owner_id == '${var.owner_id}'",
    "assertion.ref == 'refs/heads/main'",
    "has(assertion.environment)",
    format("(%s)", join(" || ", [
      "((assertion.environment == 'infra-plan-${var.environment}' || assertion.environment == 'infra-${var.environment}') && assertion.workflow_ref == '${var.repository}/.github/workflows/infra-apply.yml@refs/heads/main' && assertion.event_name in ['push', 'workflow_dispatch'])",
      "(assertion.environment == '${var.environment}' && assertion.workflow_ref == '${var.repository}/.github/workflows/deploy.yml@refs/heads/main' && assertion.event_name == 'workflow_dispatch')",
    ])),
  ])
  attribute_mapping = {
    "google.subject"         = "assertion.sub"
    "attribute.environment"  = "assertion.environment"
    "attribute.workflow_ref" = "assertion.workflow_ref"
  }
}

locals {
  account_environments = {
    tactus-tofu      = "infra-${var.environment}"
    tactus-tofu-plan = "infra-plan-${var.environment}"
  }

  # Preserve the resource dependency and keep the IAM targets known at plan time.
  emails = {
    for key, account in google_service_account.tofu :
    key => "${account.account_id}@${account.project}.iam.gserviceaccount.com"
  }

  apply_roles = toset([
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
  ])

  plan_roles = toset([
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
  ])
}

resource "google_service_account" "tofu" {
  depends_on = [google_project_service.bootstrap]
  for_each   = local.account_environments

  project    = var.project_id
  account_id = each.key
}

resource "google_service_account_iam_member" "github" {
  for_each = local.account_environments

  service_account_id = "projects/${var.project_id}/serviceAccounts/${local.emails[each.key]}"
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/${google_iam_workload_identity_pool.github.workload_identity_pool_id}/attribute.environment/${each.value}"
}

resource "google_project_iam_member" "apply" {
  for_each = var.environment == "production" ? local.apply_roles : toset([])

  project = var.project_id
  role    = each.key
  member  = "serviceAccount:${local.emails["tactus-tofu"]}"
}

resource "google_project_iam_member" "plan" {
  for_each = var.environment == "production" ? local.plan_roles : toset([])

  project = var.project_id
  role    = each.key
  member  = "serviceAccount:${local.emails["tactus-tofu-plan"]}"
}

locals {
  # The pinned GCS backend lists workspaces at bucket scope. Keep that
  # permission separate from every permission that can touch object data.
  plan_permissions = merge({
    tactusStateList = ["storage.objects.list"]
    tactusStateRead = ["storage.objects.get"]
    tactusStateLock = ["storage.objects.get", "storage.objects.create", "storage.objects.delete"]
    }, var.environment == "staging" ? {
    tactusSavedPlanCreate = ["storage.objects.create"]
  } : {})
  prefixes = ["env", "cloudflare"]
  objects  = "projects/_/buckets/${google_storage_bucket.state.name}/objects"
  plan_conditions = {
    tactusStateRead = join(" || ", [for prefix in local.prefixes : "resource.name == '${local.objects}/${prefix}/default.tfstate'"])
    tactusStateLock = join(" || ", [for prefix in local.prefixes : "resource.name == '${local.objects}/${prefix}/default.tflock'"])
  }
}

resource "google_project_iam_custom_role" "plan" {
  depends_on = [google_project_service.bootstrap]
  for_each   = local.plan_permissions

  project     = var.project_id
  role_id     = each.key
  title       = each.key
  permissions = each.value
}

resource "google_storage_bucket_iam_member" "plan" {
  for_each = var.environment == "production" ? google_project_iam_custom_role.plan : {}

  bucket = google_storage_bucket.state.name
  role   = "projects/${each.value.project}/roles/${each.value.role_id}"
  member = "serviceAccount:${local.emails["tactus-tofu-plan"]}"

  dynamic "condition" {
    for_each = lookup(local.plan_conditions, each.key, null)[*]
    content {
      title      = each.key
      expression = condition.value
    }
  }
}
