terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

variable "env" {
  type     = string
  nullable = false

  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "Choose staging or production."
  }
}

variable "notification_channel" {
  description = "Full resource name of this project's #48 email channel."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^projects/[a-z][a-z0-9-]{4,28}[a-z0-9]/notificationChannels/[1-9][0-9]*$", var.notification_channel))
    error_message = "Supply a full project notification channel name."
  }
}

locals {
  project = jsondecode(file("${path.module}/../../environments.json"))[var.env]
}

# Resolve the number in the target project, never from another environment.
data "google_project" "env" {
  project_id = local.project.projectId

  lifecycle {
    postcondition {
      condition     = can(regex("^[1-9][0-9]*$", self.number))
      error_message = "Require the exact numeric project identifier for secret resource names."
    }
  }
}

# No root calls this proposal. Enabling delivery needs a reviewed change after
# verifying audit coverage, channel ownership, redaction and costs.
resource "google_monitoring_alert_policy" "security" {
  for_each = local.filters

  project               = local.project.projectId
  display_name          = each.key
  enabled               = false
  combiner              = "OR"
  notification_channels = [var.notification_channel]

  conditions {
    display_name = each.key

    condition_matched_log {
      filter = each.value
    }
  }

  alert_strategy {
    notification_rate_limit {
      period = "300s"
    }
    auto_close = "1800s"
  }

  lifecycle {
    precondition {
      condition     = startswith(var.notification_channel, "projects/${local.project.projectId}/")
      error_message = "Use only the selected environment's channel."
    }
  }
}
