variable "env" {
  type     = string
  nullable = false

  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "Choose staging or production."
  }
}

variable "project_id" {
  type     = string
  nullable = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "Provide a valid GCP project ID."
  }
}

variable "region" {
  type     = string
  nullable = false

  validation {
    condition     = var.region == "us-east1"
    error_message = "Use the approved us-east1 region."
  }
}

variable "r2_secret_containers" {
  description = "Plan empty R2 credential containers separately from IAM and runtime activation."
  type        = bool
  nullable    = false
  default     = false
}
