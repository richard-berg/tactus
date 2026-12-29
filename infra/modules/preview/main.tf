terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

# No root calls this proposal. There is no environment or project selector.
locals {
  project = jsondecode(file("${path.module}/../../environments.json")).staging
}

variable "placeholder_digest" {
  description = "Reviewed digest of the credential-free placeholder in the staging preview repository."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^sha256:[0-9a-f]{64}$", var.placeholder_digest))
    error_message = "Supply a pinned placeholder digest."
  }
}

resource "google_artifact_registry_repository" "preview" {
  project       = local.project.projectId
  location      = local.project.region
  repository_id = "tactus-preview"
  format        = "DOCKER"

  docker_config {
    immutable_tags = true
  }

  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "delete-after-14-days"
    action = "DELETE"
    condition {
      tag_state  = "ANY"
      older_than = "1209600s"
    }
  }
}

resource "google_cloud_run_v2_service" "preview" {
  project  = local.project.projectId
  location = local.project.region
  name     = "tactus-preview"
  ingress  = "INGRESS_TRAFFIC_ALL"

  # Limit the whole service across tagged revisions.
  scaling {
    min_instance_count = 0
    max_instance_count = 3
  }

  template {
    revision        = "tactus-preview-placeholder"
    service_account = local.emails.runtime
    containers {
      image = "${local.project.region}-docker.pkg.dev/${local.project.projectId}/${google_artifact_registry_repository.preview.repository_id}/placeholder@${var.placeholder_digest}"

      resources {
        limits   = { cpu = "1", memory = "512Mi" }
        cpu_idle = true
      }
    }
  }

  # LATEST would direct untagged requests to newly deployed PR code.
  traffic {
    type     = "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION"
    revision = "tactus-preview-placeholder"
    percent  = 100
  }

  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version, traffic]
  }
}
