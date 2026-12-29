terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

resource "google_project_service" "env" {
  for_each = toset([
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "artifactregistry.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "cloudscheduler.googleapis.com",
    "workflows.googleapis.com",
  ])

  project            = var.project_id
  service            = each.key
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "app" {
  depends_on = [google_project_service.env["artifactregistry.googleapis.com"]]

  project       = var.project_id
  location      = var.region
  repository_id = "tactus"
  format        = "DOCKER"

  docker_config {
    immutable_tags = true
  }

  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "delete-untagged"
    action = "DELETE"
    condition {
      tag_state  = "UNTAGGED"
      older_than = "2592000s"
    }
  }
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 20
    }
  }
}

resource "google_service_account" "app" {
  for_each = toset(["api", "worker", "migrator", "db-admin", "media", "deployer"])

  project    = var.project_id
  account_id = "tactus-${each.key}"
}

locals {
  # Derive plan-time names from the configured resources to keep dependencies.
  emails = {
    for name, sa in google_service_account.app :
    name => "${sa.account_id}@${sa.project}.iam.gserviceaccount.com"
  }

  readers = {
    db-admin-url          = ["db-admin"]
    db-migrator-url       = ["migrator", "db-admin"]
    db-app-url            = ["api", "worker", "db-admin"]
    db-worker-url         = ["worker", "db-admin"]
    auth-secret           = ["api"]
    sentry-dsn            = ["api", "worker"]
    ses-access-key-id     = ["api", "worker"]
    ses-secret-access-key = ["api", "worker"]
  }

  # Empty containers only. R2 access requires a separate IAM review.
  secret_purposes = merge(
    { for id in keys(local.readers) : id => id },
    var.r2_secret_containers ? {
      r2-api-access-key-id        = "r2"
      r2-api-secret-access-key    = "r2"
      r2-worker-access-key-id     = "r2"
      r2-worker-secret-access-key = "r2"
    } : {}
  )
}

resource "google_secret_manager_secret" "app" {
  depends_on = [google_project_service.env["secretmanager.googleapis.com"]]
  for_each   = local.secret_purposes

  project   = var.project_id
  secret_id = each.key
  labels = {
    tactus-env     = var.env
    tactus-purpose = each.value
  }

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

resource "google_secret_manager_secret_iam_member" "reader" {
  for_each = merge([
    for id, accounts in local.readers : {
      for name in accounts : "${id}/${name}" => { secret = id, account = name }
    }
  ]...)

  project   = var.project_id
  secret_id = google_secret_manager_secret.app[each.value.secret].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.emails[each.value.account]}"
}

resource "google_artifact_registry_repository_iam_member" "writer" {
  project    = google_artifact_registry_repository.app.project
  location   = google_artifact_registry_repository.app.location
  repository = google_artifact_registry_repository.app.repository_id
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${local.emails.deployer}"
}

resource "google_service_account_iam_member" "deploy" {
  for_each = toset(["api", "worker", "migrator", "db-admin"])

  service_account_id = "projects/${var.project_id}/serviceAccounts/${local.emails[each.key]}"
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${local.emails.deployer}"
}

# Resolve the pool in the same project as the accounts, even if another
# project's number were accidentally entered in the deployment inventory.
data "google_project" "env" {
  project_id = var.project_id
}

resource "google_service_account_iam_member" "github" {
  service_account_id = "projects/${var.project_id}/serviceAccounts/${local.emails.deployer}"
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/projects/${data.google_project.env.number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/${var.env}"
}
