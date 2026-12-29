variable "project_id" {
  description = "ID of the existing GCP project for this environment."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "Provide a valid GCP project ID."
  }
}

variable "lock_dump_retention" {
  description = "Locking is irreversible. Enable only after a passing restore drill and separate operator approval."
  type        = bool
  nullable    = false
  default     = false
}
