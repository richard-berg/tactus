terraform {
  required_version = "= 1.13.13"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28.0"
    }
  }

  backend "gcs" {
    bucket = "tactus-518404-tfstate"
    prefix = "cloudflare"
  }
}

variable "inventory_path" {
  description = "Path from this root to the operator's non-secret inventory."
  type        = string
  nullable    = false
  default     = "../../environments.json"
}

locals {
  inventory = jsondecode(file("${path.root}/${var.inventory_path}"))
}

provider "cloudflare" {}

module "zone" {
  source     = "../../modules/cloudflare-zone"
  account_id = local.inventory.cloudflare.accountId
}

import {
  to = module.zone.cloudflare_zone.this
  id = local.inventory.cloudflare.zoneId
}

output "zone_id" {
  value = module.zone.zone_id
}

output "zone_name" {
  value = module.zone.zone_name
}
