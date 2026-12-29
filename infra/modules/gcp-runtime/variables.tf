variable "env" {
  type     = string
  nullable = false
  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "Choose staging or production."
  }
}

# A credential-bearing revision can only use the environment's own app image.
variable "image_digest" {
  type = string
  validation {
    condition     = var.image_digest == null || can(regex("^sha256:[0-9a-f]{64}$", var.image_digest))
    error_message = "Supply a reviewed app image digest."
  }
}

variable "api_args" {
  type     = list(string)
  nullable = false
  default  = ["--import", "./apps/api/dist/instrument.js", "apps/api/dist/main.js"]

  validation {
    condition = contains([
      tolist(["apps/api/dist/main.js"]),
      tolist(["--import", "./apps/api/dist/instrument.js", "apps/api/dist/main.js"])
    ], var.api_args)
    error_message = "Use only the API entrypoint, optionally with instrumentation."
  }
}

variable "worker_instances" {
  type     = number
  nullable = false
  default  = 0
  validation {
    condition     = var.worker_instances == 0
    error_message = "Standing worker capacity requires an operator decision."
  }
}

variable "bootstrap_emails" {
  type      = string
  nullable  = false
  sensitive = true
  validation {
    condition     = var.bootstrap_emails == ""
    error_message = "Keep provisioning disabled until there is a reviewed path outside plans and state."
  }
}

variable "monday_import_orgs" {
  type     = string
  nullable = false
  default  = ""
  validation {
    condition = var.monday_import_orgs == "" || alltrue([
      for id in split(",", var.monday_import_orgs) :
      can(regex("^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$", id))
    ])
    error_message = "Use an empty list or comma-separated organization UUIDs."
  }
}

variable "mail_enabled" {
  type     = bool
  nullable = false
  default  = false
}

# Only mocks supply this until #155 records aws.region.
variable "ses_region" {
  type    = string
  default = null
  validation {
    condition     = !var.mail_enabled || can(regex("^[a-z]{2}-[a-z]+-[0-9]+$", var.ses_region))
    error_message = "Mail requires the reviewed SES region."
  }
}

variable "sentry_enabled" {
  type     = bool
  nullable = false
  default  = false
}

variable "r2_enabled" {
  type     = bool
  nullable = false
  default  = false
}

variable "r2_account_id" {
  description = "Cloudflare account ID from inventory. Only mock plans supply it before rollout."
  type        = string
  default     = null
  validation {
    condition     = !var.r2_enabled || can(regex("^[0-9a-f]{32}$", var.r2_account_id))
    error_message = "R2 requires a 32-character lowercase hexadecimal account ID."
  }
}
