terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

# Offline proposal only. No root calls this module.
resource "google_storage_bucket" "dumps" {
  project                     = var.project_id
  name                        = "${var.project_id}-db-dumps"
  location                    = "us-east1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  default_event_based_hold    = false

  versioning {
    enabled = false
  }

  soft_delete_policy {
    retention_duration_seconds = 0
  }

  retention_policy {
    retention_period = 3024000 # 35 days
    is_locked        = var.lock_dump_retention
  }

  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      age        = 36
      with_state = "ANY"
    }
  }
}
