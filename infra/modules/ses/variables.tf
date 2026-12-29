variable "env" {
  type     = string
  nullable = false
  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "Expected staging or production."
  }
}

variable "name_prefix" {
  type     = string
  nullable = false
  validation {
    condition     = var.name_prefix == "tactus-${var.env}"
    error_message = "Use the environment's application prefix."
  }
}

variable "mail_domain" {
  type     = string
  nullable = false
  validation {
    condition     = var.mail_domain == (var.env == "staging" ? "mail.staging.jointactus.com" : "mail.jointactus.com")
    error_message = "Use the environment's mail subdomain."
  }
}

variable "orgs" {
  description = "Directory IDs and slugs from the validated SES inventory."
  type        = list(object({ id = string, slug = string }))
  nullable    = false
  validation {
    condition     = length(distinct(var.orgs[*].slug)) == length(var.orgs) && !contains(var.orgs[*].slug, "bounce")
    error_message = "Each org needs a distinct identity separate from the platform MAIL FROM domain."
  }
}

variable "testbed_domains" {
  type     = set(string)
  default  = []
  nullable = false
  validation {
    condition     = alltrue([for d in var.testbed_domains : !endswith(".${lower(trimsuffix(d, "."))}", ".jointactus.com")])
    error_message = "Testbed domains must be outside the managed zone."
  }
}

variable "region" {
  type     = string
  nullable = false
  validation {
    condition     = var.region == "us-east-1"
    error_message = "Use the SES account region."
  }
}

variable "zone_id" {
  type     = string
  nullable = false
}
