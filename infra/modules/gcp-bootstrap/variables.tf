variable "environment" {
  description = "Environment allowed to impersonate the apply service account."
  type        = string
  nullable    = false

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Choose staging or production."
  }
}

variable "project_id" {
  description = "ID of the existing GCP project."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "Provide a valid GCP project ID."
  }
}

variable "project_number" {
  description = "Numeric project number for the WIF principal set."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.project_number))
    error_message = "Provide the project number as a positive decimal string."
  }
}

variable "repository_id" {
  description = "Immutable numeric GitHub repository ID."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.repository_id))
    error_message = "Provide the repository ID as a positive decimal string."
  }
}

variable "owner_id" {
  description = "Immutable numeric GitHub repository owner ID."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.owner_id))
    error_message = "Provide the repository owner ID as a positive decimal string."
  }
}

variable "repository" {
  description = "Canonical GitHub repository containing the reviewed workflows."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.repository))
    error_message = "Provide the GitHub owner and repository name."
  }
}

variable "staging_plan_reviewer" {
  description = "Existing Google identity reviewed for staging report and receipt access."
  type        = string
  default     = null

  validation {
    condition = var.environment == "staging" ? (
      var.staging_plan_reviewer != null && can(regex("^(user|group):[A-Za-z0-9_.+%-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$", var.staging_plan_reviewer))
    ) : var.staging_plan_reviewer == null
    error_message = "Supply a staging reviewer user or group only for the staging bootstrap."
  }
}
