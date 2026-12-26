terraform {
  required_version = "= 1.13.13"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28.0"
    }
  }

  backend "gcs" {
    bucket = "${var.production_project_id}-tfstate"
    prefix = "cloudflare"
  }
}

variable "production_project_id" {
  description = "Production GCP project ID, supplied at backend initialization."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.production_project_id))
    error_message = "Provide a valid production project ID."
  }
}

variable "account_id" {
  description = "Cloudflare account that owns jointactus.com."
  type        = string
  nullable    = false
}

variable "zone_id" {
  description = "Cloudflare ID of the existing jointactus.com zone to import."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.zone_id))
    error_message = "Provide the 32-character lowercase hexadecimal zone ID."
  }
}

provider "cloudflare" {}

module "zone" {
  source     = "../../modules/cloudflare-zone"
  account_id = var.account_id
}

import {
  to = module.zone.cloudflare_zone.this
  id = var.zone_id
}

output "zone_id" {
  value = module.zone.zone_id
}

output "zone_name" {
  value = module.zone.zone_name
}
